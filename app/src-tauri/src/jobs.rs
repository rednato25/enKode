//! Encode-related processes on this machine, and the job control commands.

use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use sysinfo::{ProcessRefreshKind, System, UpdateKind};

use crate::fsutil::{is_inside, path_key};
use crate::process::{self, JobControlResult, blocking};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeJob {
    pid: u32,
    name: String,
    kind: String,
    action: String,
    dir: String,
    folder: String,
    cmd: String,
    /// Unix seconds.
    started_at: u64,
    /// Every thread of the process is suspended (Windows only).
    suspended: bool,
    /// The process belongs to the configured tools or work folder.
    owned: bool,
}

/// What ownership needs to know about any process, listed as a job or not.
struct Lineage {
    parent: Option<u32>,
    start: u64,
    is_engine: bool,
}

fn split_command_line(line: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    for character in line.chars() {
        if character == '"' {
            quoted = !quoted;
        } else if character.is_whitespace() && !quoted {
            if !current.is_empty() {
                args.push(std::mem::take(&mut current));
            }
        } else {
            current.push(character);
        }
    }
    if !current.is_empty() {
        args.push(current);
    }
    args
}

/// Unix Python executables are commonly named python3 or python3.x; Windows
/// installs use python.exe / pythonw.exe.
fn is_python(base: &str) -> bool {
    matches!(base, "python" | "pythonw") || base.starts_with("python3")
}

fn python_job_action(tokens: &[String]) -> Option<String> {
    let index = tokens
        .iter()
        .position(|token| token.to_lowercase().ends_with("film.py"))?;
    let action = tokens.get(index + 1)?.to_lowercase();
    if ["encode", "queue", "audio", "mux", "cll", "test"].contains(&action.as_str()) {
        Some(action)
    } else {
        None
    }
}

/// Whether a Python command line runs the configured film.py as its script.
fn runs_engine(tokens: &[String], film_py_key: &str) -> bool {
    if film_py_key.is_empty() {
        return false;
    }
    tokens
        .iter()
        .skip(1)
        .take_while(|token| *token != "-c" && *token != "-m")
        .find(|token| token.to_lowercase().ends_with(".py"))
        .is_some_and(|script| path_key(script) == film_py_key)
}

fn explicit_job_dir(tokens: &[String]) -> Option<&str> {
    for (index, token) in tokens.iter().enumerate() {
        if token == "--dir" {
            if let Some(value) = tokens.get(index + 1) {
                return Some(value.trim_matches('"'));
            }
        }
        if let Some(value) = token.strip_prefix("--dir=") {
            return Some(value.trim_matches('"'));
        }
    }
    None
}

/// Byte position of an ASCII `needle` in `text`, ignoring ASCII case. Works on
/// the original text: lowercasing can change the length of characters such as
/// `İ`, so positions found in a lowercased copy do not fit the original.
fn find_ascii_ignore_case(text: &str, needle: &str) -> Option<usize> {
    debug_assert!(needle.is_ascii() && !needle.is_empty());
    text.as_bytes()
        .windows(needle.len())
        .position(|window| window.eq_ignore_ascii_case(needle.as_bytes()))
}

fn job_dir_from_tokens(tokens: &[String], cmd: &str, work_dir: &str) -> String {
    if let Some(dir) = explicit_job_dir(tokens) {
        return dir.to_string();
    }
    for prefix in ["_work\\", "_work/"] {
        if let Some(position) = find_ascii_ignore_case(cmd, prefix) {
            let rest = &cmd[position + prefix.len()..];
            let folder = rest
                .split(['\\', '/', '"', '\''])
                .next()
                .unwrap_or("")
                .trim();
            if !folder.is_empty() {
                return Path::new(work_dir)
                    .join(folder)
                    .to_string_lossy()
                    .into_owned();
            }
        }
    }
    String::new()
}

/// Whether the command line works inside the configured work folder.
/// `job_dir_from_tokens` cannot tell: it maps any `_work` folder to that one.
fn works_in(tokens: &[String], cmd: &str, work_dir: &str) -> bool {
    if let Some(dir) = explicit_job_dir(tokens) {
        return is_inside(dir, work_dir);
    }
    let work = path_key(work_dir);
    if work.is_empty() || work == "/" {
        return false;
    }
    let cmd = if cfg!(windows) {
        cmd.replace('\\', "/").to_lowercase()
    } else {
        cmd.to_string()
    };
    let work = format!("{work}/");
    cmd.match_indices(&work).any(|(position, _)| {
        // Not the tail of a longer path such as /mnt/data/_work for /data/_work.
        !cmd[..position].ends_with(|before: char| {
            before.is_alphanumeric() || matches!(before, '/' | '.' | '_' | '-')
        })
    })
}

/// Follows the parents up. A recorded parent younger than its child is another
/// process that reused the PID.
fn descends_from_engine(pid: u32, processes: &HashMap<u32, Lineage>) -> bool {
    let mut current = processes.get(&pid);
    for _ in 0..64 {
        let Some(process) = current else {
            return false;
        };
        if process.is_engine {
            return true;
        }
        current = process
            .parent
            .and_then(|parent| processes.get(&parent))
            .filter(|parent| parent.start > 0 && parent.start <= process.start);
    }
    false
}

fn base_name(name: &str) -> String {
    let lower = name.to_lowercase();
    lower.strip_suffix(".exe").unwrap_or(&lower).to_string()
}

/// Prefers the OS-provided argument vector: it preserves spaces in Linux paths.
/// Falls back to parsing the joined string if it is unavailable.
fn process_tokens(raw: &[String], joined: &str) -> Vec<String> {
    if raw.is_empty() {
        split_command_line(joined)
    } else {
        raw.to_vec()
    }
}

fn native_jobs_sync(work_dir: &str, film_py: &str) -> Vec<NativeJob> {
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessRefreshKind::new()
            .with_cmd(UpdateKind::Always)
            .with_exe(UpdateKind::OnlyIfNotSet),
    );
    let film_py_key = path_key(film_py);
    let lineage: HashMap<u32, Lineage> = system
        .processes()
        .iter()
        .map(|(pid, process)| {
            let entry = Lineage {
                parent: process.parent().map(|parent| parent.as_u32()),
                start: process.start_time(),
                is_engine: is_python(&base_name(process.name()))
                    && runs_engine(process.cmd(), &film_py_key),
            };
            (pid.as_u32(), entry)
        })
        .collect();

    let mut jobs = Vec::new();
    for (pid, process) in system.processes() {
        let pid = pid.as_u32();
        let name = process.name().to_string();
        let base = base_name(&name);
        let cmd = process.cmd().join(" ");
        let tokens = process_tokens(process.cmd(), &cmd);
        if cmd.contains("selftest") || cmd.contains("deploy") || cmd.contains("film_notify") {
            continue;
        }
        let lower_cmd = cmd.to_lowercase();
        if lower_cmd.contains("_tests") && lower_cmd.contains("filmdev") {
            continue;
        }
        let kind_action = match base.as_str() {
            "x265" | "x264" => Some(("encoder", String::new())),
            "vspipe" => Some(("vapoursynth", String::new())),
            _ if is_python(&base) => python_job_action(&tokens).map(|action| ("film", action)),
            _ => None,
        };
        let Some((kind, action)) = kind_action else {
            continue;
        };
        let dir = job_dir_from_tokens(&tokens, &cmd, work_dir);
        let folder = Path::new(&dir)
            .file_name()
            .map(|value| value.to_string_lossy().into_owned())
            .unwrap_or_default();
        jobs.push(NativeJob {
            pid,
            name,
            kind: kind.to_string(),
            action,
            folder,
            owned: works_in(&tokens, &cmd, work_dir) || descends_from_engine(pid, &lineage),
            suspended: process::is_suspended(pid, process.start_time()),
            started_at: process.start_time(),
            dir,
            cmd: cmd.chars().take(300).collect(),
        });
    }
    jobs.sort_by_key(|job| job.pid);
    jobs
}

/// What runs with the tools now, in words; an encoder counts whoever started it.
pub fn running_job(work_dir: &str, film_py: &str) -> Option<String> {
    let job = native_jobs_sync(work_dir, film_py).into_iter().next()?;
    let what = if job.action.is_empty() {
        job.name
    } else {
        job.action
    };
    Some(if job.folder.is_empty() {
        what
    } else {
        format!("{what} of {}", job.folder)
    })
}

#[tauri::command]
pub async fn native_jobs(
    work_dir: String,
    film_py: Option<String>,
) -> Result<Vec<NativeJob>, String> {
    blocking(move || {
        Ok(native_jobs_sync(
            &work_dir,
            film_py.as_deref().unwrap_or(""),
        ))
    })
    .await
}

#[tauri::command]
pub async fn stop_job(pid: u32, started_at: Option<f64>) -> Result<JobControlResult, String> {
    blocking(move || process::stop_tree(pid, started_at)).await
}

#[tauri::command]
pub async fn pause_job(pid: u32, started_at: Option<f64>) -> Result<JobControlResult, String> {
    blocking(move || process::pause_tree(pid, started_at)).await
}

#[tauri::command]
pub async fn resume_job(pid: u32, started_at: Option<f64>) -> Result<JobControlResult, String> {
    blocking(move || process::resume_tree(pid, started_at)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tokens(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn native_job_parsing_accepts_posix_python_and_paths() {
        let tokens = tokens(&[
            "/home/me/tools/.venv/bin/python3.14",
            "/home/me/tools/film.py",
            "encode",
            "--dir",
            "/home/me/work/Film",
        ]);
        assert_eq!(python_job_action(&tokens).as_deref(), Some("encode"));
        assert_eq!(
            job_dir_from_tokens(&tokens, "", "/home/me/work"),
            "/home/me/work/Film"
        );
    }

    #[test]
    fn job_dir_survives_characters_that_change_length_in_lowercase() {
        // `İ` takes 2 bytes and its lowercase form 3; `ẞ` goes from 3 to 2.
        for name in ["İİİ", "ẞẞẞ", "Țară"] {
            let cmd = format!(r"x265 --csv E:\{name}\_WORK\Fîlm İ\x265.csv");
            let dir = job_dir_from_tokens(&[], &cmd, "work");
            assert_eq!(Path::new(&dir), Path::new("work").join("Fîlm İ"));
        }
    }

    #[test]
    fn engine_script_must_be_the_configured_film_py() {
        let key = path_key("/tools/film.py");
        assert!(runs_engine(
            &tokens(&["python", "/tools/film.py", "encode"]),
            &key
        ));
        assert!(runs_engine(
            &tokens(&["python", "-X", "utf8", "/tools/./film.py", "state"]),
            &key
        ));
        assert!(!runs_engine(
            &tokens(&["python", "/other/film.py", "encode"]),
            &key
        ));
        assert!(!runs_engine(
            &tokens(&["python", "/other/run.py", "/tools/film.py"]),
            &key
        ));
        assert!(!runs_engine(
            &tokens(&["python", "-m", "black", "/tools/film.py"]),
            &key
        ));
        assert!(!runs_engine(&tokens(&["python", "/tools/film.py"]), ""));
        #[cfg(windows)]
        assert!(runs_engine(
            &tokens(&["python.exe", r"E:\Tools\film.py", "queue"]),
            &path_key("e:/tools/film.py")
        ));
    }

    #[test]
    fn work_folder_match_needs_the_configured_folder() {
        let work = "/data/_work";
        assert!(works_in(
            &tokens(&["film.py", "--dir", "/data/_work/Film"]),
            "",
            work
        ));
        assert!(!works_in(
            &tokens(&["film.py", "--dir", "/other/_work/Film"]),
            "",
            work
        ));
        assert!(works_in(
            &[],
            "x265 --output /data/_work/Film/video.hevc",
            work
        ));
        assert!(works_in(
            &[],
            "x265 --output=\"/data/_work/Film/video.hevc\"",
            work
        ));
        assert!(!works_in(
            &[],
            "x265 --output /mnt/data/_work/Film/video.hevc",
            work
        ));
        assert!(!works_in(
            &[],
            "x265 --output /data/_work2/Film/video.hevc",
            work
        ));
        assert!(!works_in(
            &[],
            "x265 --output /data/_work/Film/video.hevc",
            ""
        ));
    }

    #[test]
    fn ancestry_stops_at_reused_parent_pids() {
        let process = |parent, start, is_engine| Lineage {
            parent,
            start,
            is_engine,
        };
        let processes = HashMap::from([
            (10, process(None, 100, true)),
            (11, process(Some(10), 100, false)),
            (12, process(Some(11), 110, false)),
            // Started before the engine that now has its parent's PID.
            (13, process(Some(10), 90, false)),
            (14, process(Some(99), 120, false)),
        ]);
        assert!(descends_from_engine(10, &processes));
        assert!(descends_from_engine(12, &processes));
        assert!(!descends_from_engine(13, &processes));
        assert!(!descends_from_engine(14, &processes));
        assert!(!descends_from_engine(99, &processes));
    }

    /// Read-only look at the encodes running now:
    /// `ENKODE_WORK_DIR=... ENKODE_FILM_PY=... cargo test --lib live_jobs -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn prints_live_jobs() {
        let work_dir = std::env::var("ENKODE_WORK_DIR").unwrap_or_default();
        let film_py = std::env::var("ENKODE_FILM_PY").unwrap_or_default();
        for job in native_jobs_sync(&work_dir, &film_py) {
            println!(
                "{} {} {} {} owned={} suspended={} started={}",
                job.pid, job.name, job.action, job.folder, job.owned, job.suspended, job.started_at
            );
        }
    }
}
