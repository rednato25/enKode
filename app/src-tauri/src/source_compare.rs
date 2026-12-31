//! Film-free video comparison: picks are handed to the `compare_tool.py`
//! shipped with the engine, which writes a VSView script into an app-local run
//! folder.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceCompareFile {
    path: String,
    label: String,
    #[serde(default)]
    offset: i32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceCompareRequest {
    tools_dir: String,
    python: String,
    files: Vec<SourceCompareFile>,
    crop: String,
    burn_labels: bool,
    tonemap: bool,
    interleave: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceCompareStart {
    pid: u32,
    log_path: String,
    exit_path: String,
    script_path: String,
    /// Unix seconds.
    started_at: u64,
}

#[derive(Debug, Deserialize)]
struct OffsetFinderPayload {
    offset: Option<i32>,
    #[serde(default)]
    confidence: f64,
    #[serde(default)]
    error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceOffsetResult {
    offset: Option<i32>,
    confidence: f64,
    message: String,
}

const OFFSET_FINDER: &str = r##"
import json
import sys

import numpy as np
import vapoursynth as vs

plugin, src, other = sys.argv[1:4]
try:
    core = vs.core
    if not hasattr(core, "ffms2"):
        core.std.LoadPlugin(plugin, altsearchpath=True)

    def open_clip(path):
        return core.ffms2.Source(path, threads=4, cachefile=path + ".ffindex")

    def series(clip, start, count):
        start = max(0, min(start, clip.num_frames - 1))
        count = max(1, min(count, clip.num_frames - start))
        small = core.resize.Bilinear(clip[start:start + count], 64, 36, format=vs.GRAYS)
        stats = core.std.PlaneStats(small)
        return np.array([frame.props["PlaneStatsAverage"] for frame in stats.frames()], dtype=np.float64)

    def best_lag(longer, shorter):
        shorter = (shorter - shorter.mean()) / (shorter.std() + 1e-9)
        size = len(shorter)
        scores = np.full(len(longer) - size + 1, -1.0)
        for position in range(len(scores)):
            window = longer[position:position + size]
            deviation = window.std()
            if deviation > 1e-6:
                scores[position] = float(np.dot((window - window.mean()) / deviation, shorter) / size)
        best = int(np.argmax(scores))
        rest = np.concatenate([scores[:max(0, best - 5)], scores[best + 6:]])
        return best, float(scores[best]), float(rest.max()) if len(rest) else -1.0

    reference = open_clip(src)
    compared = open_clip(other)
    count = 480
    search = 1500
    results = []
    for fraction, radius in ((0.30, search), (0.70, None)):
        other_start = int(compared.num_frames * fraction)
        fingerprint = series(compared, other_start, count)
        if radius is None:
            radius = 48
            source_start = other_start - results[0][0] - radius
        else:
            source_start = other_start - radius
        clamped = max(0, source_start)
        window = series(reference, clamped, count + 2 * radius - (clamped - source_start))
        index, correlation, second = best_lag(window, fingerprint)
        offset = other_start - (clamped + index)
        results.append((offset, correlation, second))
    (first_offset, first_corr, first_second), (second_offset, second_corr, second_second) = results
    confidence = min(first_corr, second_corr) if first_offset == second_offset else 0.0
    if confidence and (first_corr - first_second) < 0.05:
        confidence *= 0.5
    print("OFFSET_RESULT " + json.dumps({"offset": first_offset, "confidence": confidence}))
except Exception as exc:
    print("OFFSET_RESULT " + json.dumps({"offset": None, "confidence": 0.0, "error": str(exc)}))
"##;

/// Accepts the dialog's comma-separated order (top,bottom,left,right) and returns
/// the canonical form compare_tool.py expects.
fn normalize_crop(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok("0,0,0,0".to_string());
    }
    let parts: Vec<&str> = trimmed.split(',').map(str::trim).collect();
    if parts.len() != 4
        || parts.iter().any(|part| {
            part.is_empty() || !part.chars().all(|character| character.is_ascii_digit())
        })
    {
        return Err("Crop needs four numbers: left, right, top, bottom.".to_string());
    }
    let mut numbers = Vec::with_capacity(4);
    for part in parts {
        let number: u32 = part
            .parse()
            .map_err(|_| "Crop numbers are too large.".to_string())?;
        if number > 100_000 {
            return Err("Crop numbers are too large.".to_string());
        }
        numbers.push(number);
    }
    // The app writes left, right, top, bottom everywhere; compare_tool.py wants top, bottom, left, right.
    numbers.rotate_left(2);
    Ok(numbers
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(","))
}

/// compare_tool.py parses `path|Name|+N`; +N skips N frames at the start,
/// -N prepends black frames. A zero offset is omitted, except after a name that
/// is a number, which would be read as the offset.
fn compare_argument(file: &SourceCompareFile) -> Result<String, String> {
    let label = file.label.trim();
    if label.is_empty() {
        return Err("Give every video a label.".to_string());
    }
    if label.contains('|') || label.contains('\n') || label.contains('\r') {
        return Err("Labels cannot contain | or line breaks.".to_string());
    }
    let digits = label.strip_prefix(['+', '-']).unwrap_or(label);
    let numeric = !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit());
    if file.offset == 0 && !numeric {
        Ok(format!("{}|{label}", file.path))
    } else {
        Ok(format!("{}|{label}|{:+}", file.path, file.offset))
    }
}

fn tool_arguments(
    tool: &Path,
    out_dir: &Path,
    crop: &str,
    inputs: &[String],
    request: &SourceCompareRequest,
) -> Vec<OsString> {
    let mut arguments: Vec<OsString> = vec![
        tool.into(),
        "--out-dir".into(),
        out_dir.into(),
        "--crop".into(),
        crop.into(),
        "--no-open".into(),
    ];
    for input in inputs {
        arguments.extend(["--input".into(), input.into()]);
    }
    for (wanted, option) in [
        (!request.burn_labels, "--no-labels"),
        (!request.tonemap, "--no-tonemap"),
        (request.interleave, "--interleave"),
    ] {
        if wanted {
            arguments.push(option.into());
        }
    }
    arguments
}

fn create_run_dir(base: &Path, stamp: u128) -> Result<PathBuf, String> {
    fs::create_dir_all(base).map_err(|error| {
        format!(
            "Could not create the compare folder {}: {error}",
            base.display()
        )
    })?;
    for suffix in 0..1000u16 {
        let name = if suffix == 0 {
            format!("compare-{stamp}")
        } else {
            format!("compare-{stamp}-{suffix}")
        };
        let candidate = base.join(name);
        match fs::create_dir(&candidate) {
            Ok(()) => return Ok(candidate),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(format!(
                    "Could not create the compare folder {}: {error}",
                    candidate.display()
                ));
            }
        }
    }
    Err("Could not allocate a compare folder.".to_string())
}

/// Validates the request and starts compare_tool.py in the background.
/// stdout/stderr go to a live log beside the generated script, and a tiny exit
/// marker tells the frontend when to open VSView or report a failure.
#[tauri::command]
pub async fn start_source_compare(
    app: tauri::AppHandle,
    request: SourceCompareRequest,
) -> Result<SourceCompareStart, String> {
    crate::process::blocking(move || start_compare(&app, &request)).await
}

fn start_compare(
    app: &tauri::AppHandle,
    request: &SourceCompareRequest,
) -> Result<SourceCompareStart, String> {
    use tauri::Manager;

    let local = app
        .path()
        .app_local_data_dir()
        .map_err(|error| format!("Could not determine the application folder: {error}"))?;
    if request.files.len() < 2 {
        return Err("Choose at least two videos.".to_string());
    }

    let tools_dir = PathBuf::from(&request.tools_dir);
    let tool = tools_dir.join("compare_tool.py");
    if !tool.is_file() {
        return Err(format!(
            "compare_tool.py was not found in the tools folder: {}",
            tool.display()
        ));
    }
    if request.python.trim().is_empty() {
        return Err("The Python path is not configured for compare_tool.py.".to_string());
    }
    let crop = normalize_crop(&request.crop)?;

    let mut seen = HashSet::new();
    let mut arguments = Vec::with_capacity(request.files.len());
    for file in &request.files {
        if !Path::new(&file.path).is_file() {
            return Err(format!("Video does not exist: {}", file.path));
        }
        // Windows path identity is case-insensitive; POSIX paths are not.
        let duplicate_key = if cfg!(windows) {
            file.path.to_lowercase()
        } else {
            file.path.clone()
        };
        if !seen.insert(duplicate_key) {
            return Err(format!(
                "The same video is listed more than once: {}",
                file.path
            ));
        }
        arguments.push(compare_argument(file)?);
    }

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let out_dir = create_run_dir(&local.join("source-compare"), stamp)?;
    let script_path = out_dir.join("compare.vpy");
    let log_path = out_dir.join("compare.log");
    let exit_path = out_dir.join("compare.exit");

    let mut command = Command::new(&request.python);
    command.args(tool_arguments(&tool, &out_dir, &crop, &arguments, request));
    let stdout = fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&log_path)
        .map_err(|error| format!("Could not open the compare log: {error}"))?;
    let stderr = stdout
        .try_clone()
        .map_err(|error| format!("Could not redirect compare errors: {error}"))?;
    command
        .stdin(Stdio::null())
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::from(stderr));
    crate::platform::configure_background_child(&mut command);

    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not start compare_tool.py: {error}"))?;
    let pid = child.id();
    let started_at = crate::process::start_time_of(pid);
    let exit_path_for_thread = exit_path.clone();
    let script_path_for_thread = script_path.clone();
    std::thread::spawn(move || {
        let value = match child.wait() {
            Ok(status) => {
                if status.success() && !script_path_for_thread.is_file() {
                    "missing-script".to_string()
                } else {
                    status
                        .code()
                        .map(|code| code.to_string())
                        .unwrap_or_else(|| "signal".to_string())
                }
            }
            Err(error) => format!("error: {error}"),
        };
        let _ = crate::fsutil::write_atomic(&exit_path_for_thread, format!("{value}\n").as_bytes());
    });

    Ok(SourceCompareStart {
        pid,
        log_path: log_path.to_string_lossy().into_owned(),
        exit_path: exit_path.to_string_lossy().into_owned(),
        script_path: script_path.to_string_lossy().into_owned(),
        started_at,
    })
}

/// Finds the frame offset of `other` relative to `source` using the same FFMS2
/// indexes as compare_tool.py. Positive means `other` has extra frames at the start.
#[tauri::command]
pub async fn find_source_offset(
    python: String,
    plugin: String,
    source: String,
    other: String,
) -> Result<SourceOffsetResult, String> {
    if !Path::new(&python).is_file() {
        return Err(format!("Python does not exist: {python}"));
    }
    if !Path::new(&plugin).is_file() {
        return Err(format!("FFMS2 plugin does not exist: {plugin}"));
    }
    for path in [&source, &other] {
        if !Path::new(path).is_file() {
            return Err(format!("Video does not exist: {path}"));
        }
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut command = Command::new(&python);
        command
            .args(["-c", OFFSET_FINDER, &plugin, &source, &other])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        crate::platform::configure_hidden(&mut command);
        let output = command
            .output()
            .map_err(|error| format!("Could not start the offset finder: {error}"))?;
        let stdout = String::from_utf8_lossy(&output.stdout);
        let payload = stdout.lines().rev().find_map(|line| {
            line.strip_prefix("OFFSET_RESULT ")
                .and_then(|value| serde_json::from_str::<OffsetFinderPayload>(value).ok())
        });
        let Some(payload) = payload else {
            let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(if detail.is_empty() {
                "Could not measure the frame offset.".to_string()
            } else {
                format!("Could not measure the frame offset: {detail}")
            });
        };
        if let Some(error) = payload.error {
            return Ok(SourceOffsetResult {
                offset: None,
                confidence: 0.0,
                message: error,
            });
        }
        Ok(SourceOffsetResult {
            offset: payload.offset,
            confidence: payload.confidence,
            message: String::new(),
        })
    })
    .await
    .map_err(|error| format!("The offset finder failed: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(path: &str, label: &str, offset: i32) -> SourceCompareFile {
        SourceCompareFile {
            path: path.to_string(),
            label: label.to_string(),
            offset,
        }
    }

    #[test]
    fn compare_argument_adds_the_label_and_signed_offset() {
        assert_eq!(
            compare_argument(&file(r"F:\a.mkv", " Remux A ", 0)).unwrap(),
            r"F:\a.mkv|Remux A"
        );
        assert_eq!(
            compare_argument(&file(r"G:\b.mkv", "Remux B", 24)).unwrap(),
            r"G:\b.mkv|Remux B|+24"
        );
        assert_eq!(
            compare_argument(&file(r"G:\b.mkv", "Remux B", -8)).unwrap(),
            r"G:\b.mkv|Remux B|-8"
        );
    }

    #[test]
    fn a_number_as_a_label_keeps_an_explicit_offset() {
        for (label, expected) in [
            ("1080", r"F:\a.mkv|1080|+0"),
            ("+5", r"F:\a.mkv|+5|+0"),
            ("1080p", r"F:\a.mkv|1080p"),
        ] {
            assert_eq!(
                compare_argument(&file(r"F:\a.mkv", label, 0)).unwrap(),
                expected
            );
        }
        assert_eq!(
            compare_argument(&file(r"F:\a.mkv", "1080", -3)).unwrap(),
            r"F:\a.mkv|1080|-3"
        );
    }

    #[test]
    fn the_python_tool_gets_every_choice_of_the_dialog() {
        let mut request = SourceCompareRequest {
            tools_dir: String::new(),
            python: "python".to_string(),
            files: Vec::new(),
            crop: String::new(),
            burn_labels: true,
            tonemap: true,
            interleave: false,
        };
        let inputs = ["a.mkv|A".to_string(), "b.mkv|B|+2".to_string()];
        let arguments = |request: &SourceCompareRequest| {
            tool_arguments(
                Path::new("compare_tool.py"),
                Path::new("out"),
                "4,4,0,0",
                &inputs,
                request,
            )
            .iter()
            .map(|value| value.to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join(" ")
        };
        let plain = "compare_tool.py --out-dir out --crop 4,4,0,0 --no-open \
                     --input a.mkv|A --input b.mkv|B|+2";
        assert_eq!(arguments(&request), plain);
        request.burn_labels = false;
        request.tonemap = false;
        request.interleave = true;
        assert_eq!(
            arguments(&request),
            format!("{plain} --no-labels --no-tonemap --interleave")
        );
    }

    #[test]
    fn compare_argument_rejects_labels_that_change_the_pipe_format() {
        assert!(compare_argument(&file(r"F:\a.mkv", " ", 0)).is_err());
        assert!(compare_argument(&file(r"F:\a.mkv", "A|B", 0)).is_err());
        assert!(compare_argument(&file(r"F:\a.mkv", "A\nB", 0)).is_err());
    }

    #[test]
    fn crop_is_normalized_to_the_tool_order_and_validated() {
        assert_eq!(normalize_crop("").unwrap(), "0,0,0,0");
        assert_eq!(normalize_crop(" 0, 2, 42, 44 ").unwrap(), "42,44,0,2");
        assert!(normalize_crop("42,42,0").is_err());
        assert!(normalize_crop("42,-42,0,0").is_err());
        assert!(normalize_crop("top,bottom,left,right").is_err());
    }
}
