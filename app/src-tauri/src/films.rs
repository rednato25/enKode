//! Film folders: listing, the files the UI reads, and change stamps.

use base64::Engine as _;
use serde::Serialize;
use std::collections::hash_map::DefaultHasher;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::fsutil::{
    list_files, list_files_recursive, modified_ms, modified_ns, read_existing, read_optional,
    read_tail, write_atomic, write_atomic_with_backup,
};
use crate::process::blocking;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilmFolder {
    folder: String,
    path: String,
    modified: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilmBundle {
    film_json: Option<String>,
    plan_txt: Option<String>,
    encode_json: Option<String>,
    tests_result_txt: Option<String>,
    tests_variants_json: Option<String>,
    tests_crf_points_json: Option<String>,
    tests_checks_json: Option<String>,
    tests_progress_json: Option<String>,
    /// How far the index of the source is, while an encode gets ready.
    prepare_json: Option<String>,
    description_txt: Option<String>,
    description_prev_txt: Option<String>,
    final_verify_json: Option<String>,
    final_vmaf_json: Option<String>,
    x264_log_tail: Option<String>,
    x265_log_tail: Option<String>,
    progress_log: Option<String>,
    progress_log_tail: Option<String>,
    vspipe_log_tail: Option<String>,
    root_files: Vec<String>,
    test_files: Vec<String>,
    audio_files: Vec<String>,
    subtitle_files: Vec<String>,
    modified: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackerFiles {
    tracker: Option<String>,
    releases: Option<String>,
}

fn newest_log(dir: &Path, candidates: &[&str]) -> Option<(String, String)> {
    let mut files: Vec<(u128, &str, PathBuf)> = candidates
        .iter()
        .filter_map(|name| {
            let path = dir.join(name);
            let meta = fs::metadata(&path).ok()?;
            if !meta.is_file() {
                return None;
            }
            let stamp = meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|duration| duration.as_nanos())
                .unwrap_or(0);
            Some((stamp, *name, path))
        })
        .collect();
    files.sort_by_key(|(stamp, _, _)| *stamp);
    let (_, name, path) = files.pop()?;
    Some((name.to_string(), read_tail(&path, 120)?))
}

fn newest_progress_log(dir: &Path) -> Option<(String, String)> {
    // The encoder logs carry the useful progress line (frames, fps, bitrate, size).
    // The vspipe logs update in parallel but contain only "Frame: N/M". Prefer the
    // encoder log for the inline tail and for parsed stats; fall back to vspipe only
    // when no encoder log exists.
    const ENCODER_LOGS: [&str; 4] = ["x264.log", "x264.pass1.log", "x265.log", "x265.pass1.log"];
    const VSPIPE_LOGS: [&str; 4] = [
        "x264.vspipe.log",
        "x264.pass1.vspipe.log",
        "x265.vspipe.log",
        "x265.pass1.vspipe.log",
    ];
    newest_log(dir, &ENCODER_LOGS).or_else(|| newest_log(dir, &VSPIPE_LOGS))
}

#[tauri::command]
pub async fn list_films(work_dir: String) -> Result<Vec<FilmFolder>, String> {
    blocking(move || {
        let work = PathBuf::from(work_dir);
        if !work.is_dir() {
            return Err(format!(
                "The _work folder does not exist: {}",
                work.display()
            ));
        }

        let mut films = Vec::new();
        for entry in fs::read_dir(&work).map_err(|error| error.to_string())? {
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => continue,
            };
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let folder = entry.file_name().to_string_lossy().into_owned();
            if folder.starts_with('_') || !path.join("film.json").is_file() {
                continue;
            }
            films.push(FilmFolder {
                folder,
                path: path.to_string_lossy().into_owned(),
                modified: modified_ms(&path.join("film.json")),
            });
        }
        films.sort_by(|a, b| a.folder.to_lowercase().cmp(&b.folder.to_lowercase()));
        Ok(films)
    })
    .await
}

#[tauri::command]
pub async fn read_film_bundle(film_dir: String) -> Result<FilmBundle, String> {
    blocking(move || {
        let dir = PathBuf::from(&film_dir);
        if !dir.is_dir() {
            return Err(format!("The film folder does not exist: {film_dir}"));
        }

        let tests_dir = dir.join("tests");
        let audio_dir = dir.join("audio");
        let subs_dir = dir.join("subs");
        let progress = newest_progress_log(&dir);

        Ok(FilmBundle {
            film_json: read_optional(&dir.join("film.json")),
            plan_txt: read_optional(&dir.join("plan.txt")),
            encode_json: read_optional(&dir.join("encode.json")),
            tests_result_txt: read_optional(&tests_dir.join("rezultate.txt")),
            tests_variants_json: read_optional(&tests_dir.join("variants.json")),
            tests_crf_points_json: read_optional(&tests_dir.join("crf_points.json")),
            tests_checks_json: read_optional(&tests_dir.join("checks.json")),
            tests_progress_json: read_optional(&tests_dir.join("progress.json")),
            prepare_json: read_optional(&dir.join("prepare.json")),
            description_txt: read_optional(&dir.join("descriere.txt")),
            description_prev_txt: read_optional(&dir.join("descriere.prev.txt")),
            final_verify_json: read_optional(&dir.join("final_verify.json")),
            final_vmaf_json: read_optional(&dir.join("final.vmaf.json")),
            x264_log_tail: read_tail(&dir.join("x264.log"), 120),
            x265_log_tail: read_tail(&dir.join("x265.log"), 120),
            progress_log: progress.as_ref().map(|(name, _)| name.clone()),
            progress_log_tail: progress.map(|(_, tail)| tail),
            vspipe_log_tail: read_tail(&dir.join("x264.vspipe.log"), 30)
                .or_else(|| read_tail(&dir.join("x265.vspipe.log"), 30)),
            root_files: list_files(&dir),
            test_files: list_files(&tests_dir),
            audio_files: list_files(&audio_dir),
            subtitle_files: list_files_recursive(&subs_dir),
            modified: modified_ms(&dir.join("film.json")),
        })
    })
    .await
}

const LIVE_ENCODER_LOGS: [&str; 8] = [
    "x264.log",
    "x265.log",
    "x264.pass1.log",
    "x265.pass1.log",
    "x264.vspipe.log",
    "x265.vspipe.log",
    "x264.pass1.vspipe.log",
    "x265.pass1.vspipe.log",
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilmPollStamps {
    state_stamp: String,
    bundle_stamp: String,
}

fn hash_directory_entries(
    dir: &Path,
    label: &str,
    skip_live_logs: bool,
    hasher: &mut DefaultHasher,
) -> Result<(), String> {
    let entries =
        fs::read_dir(dir).map_err(|error| format!("Could not read {}: {error}", dir.display()))?;
    let mut rows: Vec<(String, u64, u128)> = Vec::new();
    for entry in entries.filter_map(Result::ok) {
        let name = entry.file_name().to_string_lossy().into_owned();
        if skip_live_logs
            && LIVE_ENCODER_LOGS
                .iter()
                .any(|log| log.eq_ignore_ascii_case(&name))
        {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let name = name.to_lowercase();
        // Written all the time while tests run; the state needs only to know that they exist.
        if skip_live_logs && (name == "prepare.json" || name == "prepare.log") {
            continue;
        }
        if skip_live_logs && label == "tests" && (name.ends_with(".log") || name == "progress.json")
        {
            if name != "progress.json" {
                rows.push((name, 0, 0));
            }
            continue;
        }
        rows.push((name, meta.len(), modified_ns(&meta)));
    }
    rows.sort();
    label.hash(hasher);
    for (name, len, modified) in rows {
        name.hash(hasher);
        len.hash(hasher);
        modified.hash(hasher);
    }
    Ok(())
}

fn film_stamp(film_dir: &str, skip_live_logs: bool) -> Result<String, String> {
    let root = PathBuf::from(film_dir);
    if !root.is_dir() {
        return Err(format!("The film folder does not exist: {film_dir}"));
    }
    let mut hasher = DefaultHasher::new();
    for (label, dir) in [
        ("root", root.clone()),
        ("tests", root.join("tests")),
        ("audio", root.join("audio")),
        ("subs", root.join("subs")),
    ] {
        if label != "root" && !dir.is_dir() {
            continue;
        }
        hash_directory_entries(
            &dir,
            label,
            skip_live_logs && matches!(label, "root" | "tests"),
            &mut hasher,
        )?;
    }
    Ok(format!("{:016x}", hasher.finish()))
}

/// Cheap metadata fingerprint of a film folder. `bundleStamp` changes when any
/// file the UI bundle reads changes, including live encoder logs.
/// `stateStamp` ignores live encoder logs so an active encode does not trigger
/// a Python `film state` spawn on every poll.
#[tauri::command]
pub async fn film_poll_stamps(film_dir: String) -> Result<FilmPollStamps, String> {
    blocking(move || film_stamps(&film_dir)).await
}

fn film_stamps(film_dir: &str) -> Result<FilmPollStamps, String> {
    Ok(FilmPollStamps {
        state_stamp: film_stamp(film_dir, true)?,
        bundle_stamp: film_stamp(film_dir, false)?,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilmPollStampsEntry {
    film_dir: String,
    state_stamp: Option<String>,
    bundle_stamp: Option<String>,
    error: Option<String>,
}

/// The same stamps for several films. A missing folder only marks its own row,
/// so one deleted film does not stop the others from updating.
#[tauri::command]
pub async fn film_poll_stamps_many(
    film_dirs: Vec<String>,
) -> Result<Vec<FilmPollStampsEntry>, String> {
    blocking(move || Ok(film_dirs.into_iter().map(stamps_entry).collect())).await
}

fn stamps_entry(film_dir: String) -> FilmPollStampsEntry {
    match film_stamps(&film_dir) {
        Ok(stamps) => FilmPollStampsEntry {
            film_dir,
            state_stamp: Some(stamps.state_stamp),
            bundle_stamp: Some(stamps.bundle_stamp),
            error: None,
        },
        Err(error) => FilmPollStampsEntry {
            film_dir,
            state_stamp: None,
            bundle_stamp: None,
            error: Some(error),
        },
    }
}

#[tauri::command]
pub async fn read_image_data(path: String) -> Result<String, String> {
    blocking(move || {
        let file = PathBuf::from(&path);
        let extension = file
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| value.to_ascii_lowercase())
            .unwrap_or_default();
        let mime = match extension.as_str() {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "webp" => "image/webp",
            _ => return Err("Only PNG/JPG/WebP images can be read.".to_string()),
        };
        let metadata = fs::metadata(&file).map_err(|error| error.to_string())?;
        if metadata.len() > 16 * 1024 * 1024 {
            return Err("The image is larger than 16 MB.".to_string());
        }
        let bytes = fs::read(&file).map_err(|error| error.to_string())?;
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        Ok(format!("data:{mime};base64,{encoded}"))
    })
    .await
}

#[tauri::command]
pub async fn read_tracker_files(work_dir: String) -> Result<TrackerFiles, String> {
    blocking(move || {
        let work = PathBuf::from(&work_dir);
        if !work.is_dir() {
            return Err(format!("The work folder does not exist: {work_dir}"));
        }
        Ok(TrackerFiles {
            tracker: read_existing(&work.join("_tracker.json"))?,
            releases: read_existing(&work.join("_releases.csv"))?,
        })
    })
    .await
}

#[tauri::command]
pub async fn write_tracker_file(work_dir: String, content: String) -> Result<(), String> {
    blocking(move || {
        let work = PathBuf::from(&work_dir);
        if !work.is_dir() {
            return Err(format!("The work folder does not exist: {work_dir}"));
        }
        write_atomic_with_backup(&work.join("_tracker.json"), content.as_bytes())
            .map_err(|error| format!("Could not save the tracker: {error}"))
    })
    .await
}

#[tauri::command]
pub async fn write_film_description(film_dir: String, content: String) -> Result<(), String> {
    blocking(move || {
        let dir = PathBuf::from(&film_dir);
        if !dir.is_dir() {
            return Err(format!("The film folder does not exist: {film_dir}"));
        }
        write_atomic(&dir.join("descriere.txt"), content.as_bytes())
            .map_err(|error| format!("Could not save the description: {error}"))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fsutil::test_dir;

    #[test]
    fn film_stamp_skips_live_encoder_logs_for_state_but_not_bundle() {
        let dir = test_dir("stamp");
        fs::write(dir.join("film.json"), "{}").unwrap();
        fs::create_dir_all(dir.join("tests")).unwrap();
        let path = dir.to_string_lossy().into_owned();
        let state_before = film_stamp(&path, true).unwrap();
        let bundle_before = film_stamp(&path, false).unwrap();

        fs::write(dir.join("x265.log"), "progress\n").unwrap();
        assert_eq!(film_stamp(&path, true).unwrap(), state_before);
        assert_ne!(film_stamp(&path, false).unwrap(), bundle_before);

        // A test that starts changes the state once; its growing log and progress do not.
        let tests = dir.join("tests");
        fs::write(tests.join("crf_18.log"), "1").unwrap();
        let state_testing = film_stamp(&path, true).unwrap();
        assert_ne!(state_testing, state_before);
        let bundle_testing = film_stamp(&path, false).unwrap();
        fs::write(tests.join("crf_18.log"), "1 2 3").unwrap();
        fs::write(tests.join("progress.json"), "{}").unwrap();
        assert_eq!(film_stamp(&path, true).unwrap(), state_testing);
        assert_ne!(film_stamp(&path, false).unwrap(), bundle_testing);

        fs::write(dir.join("film.json"), "{\"a\":1}").unwrap();
        assert_ne!(film_stamp(&path, true).unwrap(), state_testing);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn batch_stamps_match_single_ones_and_keep_the_request_order() {
        let dir = test_dir("stamps-many");
        fs::write(dir.join("film.json"), "{}").unwrap();
        let path = dir.to_string_lossy().into_owned();
        let missing = dir.join("missing").to_string_lossy().into_owned();
        let single = film_stamps(&path).unwrap();
        let rows: Vec<_> = [missing.clone(), path.clone()]
            .into_iter()
            .map(stamps_entry)
            .collect();
        assert_eq!(rows[0].film_dir, missing);
        assert!(rows[0].error.is_some() && rows[0].state_stamp.is_none());
        assert_eq!(rows[1].film_dir, path);
        assert_eq!(rows[1].state_stamp, Some(single.state_stamp));
        assert_eq!(rows[1].bundle_stamp, Some(single.bundle_stamp));
        let _ = fs::remove_dir_all(dir);
    }
}
