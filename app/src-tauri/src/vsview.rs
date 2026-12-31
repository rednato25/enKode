//! Opening VSView and finding slow.pics uploads in its logs.

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use tauri::Manager;

use crate::fsutil::modified_ns;
use crate::platform;
use crate::process::blocking;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VsviewUpload {
    url: String,
    film_dirs: Vec<String>,
    /// "reupscaled" or "deinterlace" when the active script was one of those proof scripts.
    proof: Option<String>,
}

#[derive(Default)]
pub struct VsviewCache {
    files: HashMap<String, VsviewCachedLog>,
}

struct VsviewCachedLog {
    /// Number of raw bytes already read from the log.
    len: u64,
    modified: u128,
    /// Raw log text. Upload URLs keep their original casing here.
    raw: String,
    /// Lowercased text with `/` separators, used for film path matching.
    normalized: String,
}

fn refresh_vsview_log(
    path: &Path,
    len: u64,
    modified: u128,
    previous: Option<VsviewCachedLog>,
) -> Option<VsviewCachedLog> {
    if let Some(mut cached) = previous {
        if len > cached.len && modified >= cached.modified {
            if let Ok(mut file) = File::open(path) {
                if file.seek(SeekFrom::Start(cached.len)).is_ok() {
                    let mut bytes = Vec::new();
                    if file.read_to_end(&mut bytes).is_ok()
                        && cached.len + bytes.len() as u64 == len
                    {
                        let chunk = String::from_utf8_lossy(&bytes);
                        cached.raw.push_str(&chunk);
                        cached
                            .normalized
                            .push_str(&chunk.replace('\\', "/").to_lowercase());
                        cached.len = len;
                        cached.modified = modified;
                        return Some(cached);
                    }
                }
            }
        }
    }
    let bytes = fs::read(path).ok()?;
    let raw = String::from_utf8_lossy(&bytes).into_owned();
    let normalized = raw.replace('\\', "/").to_lowercase();
    Some(VsviewCachedLog {
        len: bytes.len() as u64,
        modified,
        raw,
        normalized,
    })
}

fn uploads_from_cached_log(
    cached: &VsviewCachedLog,
    known: &[(String, String)],
    seen_urls: &mut HashSet<String>,
) -> Vec<VsviewUpload> {
    let mut uploads = Vec::new();
    if !cached.raw.contains("Upload complete:") {
        return uploads;
    }
    let normalized_text = &cached.normalized;
    let mut matched: Vec<(u8, String)> = Vec::new();
    for (original, film) in known {
        let script = [
            "compare.vpy",
            "video.vpy",
            "bake.vpy",
            "edges_cmp.vpy",
            "crop_cmp.vpy",
            "source_view.vpy",
            "tests/compare_files.vpy",
            "reupscaled/compare.vpy",
            "deinterlace/compare.vpy",
        ]
        .iter()
        .any(|name| normalized_text.contains(&format!("{film}/{name}")));
        let mentioned = normalized_text.contains(&format!("{film}/"))
            || normalized_text.contains(&format!("{film}'"))
            || normalized_text.contains(&format!("{film}\""));
        if script || mentioned {
            matched.push((if script { 0 } else { 1 }, original.clone()));
        }
    }
    matched.sort_by_key(|(score, _)| *score);
    matched.dedup_by(|left, right| left.1 == right.1);
    let mut loaded = String::new();
    for line in cached.raw.lines() {
        if let Some(start) = line.find("load_content called: path=") {
            loaded = line[start..]
                .replace("\\\\", "/")
                .replace('\\', "/")
                .to_lowercase();
        }
        let Some(position) = line.find("Upload complete: ") else {
            continue;
        };
        let rest = line[position + "Upload complete: ".len()..].trim();
        let Some(candidate) = rest.split_whitespace().next() else {
            continue;
        };
        let url = candidate
            .trim_matches(|character: char| {
                !character.is_ascii_alphanumeric()
                    && character != '/'
                    && character != ':'
                    && character != '.'
                    && character != '-'
                    && character != '_'
            })
            .trim_end_matches('/');
        if !url.starts_with("https://slow.pics/c/") || !seen_urls.insert(url.to_string()) {
            continue;
        }
        uploads.push(VsviewUpload {
            url: url.to_string(),
            // One window can show several films, one after the other: the upload
            // is from the script it has loaded now. Older logs do not name it.
            film_dirs: if loaded.is_empty() {
                matched.iter().map(|(_, film)| film.clone()).collect()
            } else {
                known
                    .iter()
                    .filter(|(_, film)| loaded.contains(&format!("{film}/")))
                    .map(|(original, _)| original.clone())
                    .collect()
            },
            proof: if loaded.contains("/deinterlace/compare.vpy") {
                Some("deinterlace".to_string())
            } else if loaded.contains("/reupscaled/compare.vpy") {
                Some("reupscaled".to_string())
            } else {
                None
            },
        });
    }
    uploads
}

#[tauri::command]
pub async fn scan_vsview_uploads(
    app: tauri::AppHandle,
    films: Vec<String>,
) -> Result<Vec<VsviewUpload>, String> {
    blocking(move || Ok(scan_uploads(films, &app.state::<Mutex<VsviewCache>>()))).await
}

fn scan_uploads(films: Vec<String>, cache: &Mutex<VsviewCache>) -> Vec<VsviewUpload> {
    let mut files: Vec<(String, PathBuf, u64, u128)> = Vec::new();
    for logs in platform::vsview_log_dirs() {
        let Ok(entries) = fs::read_dir(&logs) else {
            continue;
        };
        for entry in entries.filter_map(Result::ok) {
            let path = entry.path();
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if !name.starts_with("vsview_") || !name.ends_with(".log") {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            files.push((
                path.to_string_lossy().into_owned(),
                path,
                meta.len(),
                modified_ns(&meta),
            ));
        }
    }
    files.sort_by(|left, right| right.3.cmp(&left.3).then_with(|| left.0.cmp(&right.0)));
    files.truncate(12);

    let Ok(mut cache) = cache.lock() else {
        return Vec::new();
    };
    let keep: HashSet<&str> = files.iter().map(|(key, ..)| key.as_str()).collect();
    cache.files.retain(|key, _| keep.contains(key.as_str()));

    // Read only logs whose length or modification time changed. While VSView
    // keeps appending to the active log, only the new bytes are read.
    for (key, path, len, modified) in &files {
        let unchanged = cache
            .files
            .get(key)
            .is_some_and(|cached| cached.len == *len && cached.modified == *modified);
        if unchanged {
            continue;
        }
        let previous = cache.files.remove(key);
        if let Some(refreshed) = refresh_vsview_log(path, *len, *modified, previous) {
            cache.files.insert(key.clone(), refreshed);
        }
    }

    let known: Vec<(String, String)> = films
        .into_iter()
        .filter_map(|film| {
            let normalized = film.replace('\\', "/").trim_end_matches('/').to_lowercase();
            if normalized.is_empty() {
                None
            } else {
                Some((film, normalized))
            }
        })
        .collect();
    let mut seen_urls = HashSet::new();
    let mut uploads = Vec::new();
    for (key, ..) in &files {
        let Some(cached) = cache.files.get(key) else {
            continue;
        };
        uploads.extend(uploads_from_cached_log(cached, &known, &mut seen_urls));
    }
    uploads
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VsviewLoad {
    /// The script or file VSView opens, with `/` separators.
    path: String,
    /// "loading", "ready" or "failed".
    status: &'static str,
    /// Which video is being indexed, from 1; 0 before the first.
    file: u32,
    percent: Option<u8>,
}

/// Where the newest load in a VSView log stands.
fn load_from_log(raw: &str) -> Option<VsviewLoad> {
    const START: &str = "load_content called: path=";
    const INDEX: &str = "index progress ";
    let begin = raw.rfind(START)?;
    let rest = &raw[begin + START.len()..];
    let first = rest.lines().next()?;
    let quote = first.find(['\'', '"'])?;
    let mark = first[quote..].chars().next()?;
    let path = first[quote + 1..].split(mark).next()?;
    let mut load = VsviewLoad {
        path: path.replace("\\\\", "/").replace('\\', "/"),
        status: "loading",
        file: 0,
        percent: None,
    };
    let mut last = u8::MAX;
    for line in rest.lines().skip(1) {
        if line.contains("Content loaded successfully") {
            load.status = "ready";
        } else if line.contains("Failed to load content")
            || line.contains("because the workspace is closing")
        {
            load.status = "failed";
        } else if let Some(at) = line.find(INDEX) {
            let digits: String = line[at + INDEX.len()..]
                .chars()
                .take_while(char::is_ascii_digit)
                .collect();
            if let Ok(percent) = digits.parse::<u8>() {
                // Every video starts again from the beginning.
                if load.file == 0 || percent < last {
                    load.file += 1;
                }
                last = percent;
                load.percent = Some(percent);
            }
        } else if line.contains("execution completed successfully") {
            load.percent = None;
        }
    }
    Some(load)
}

/// The newest load of a VSView that was started at `since` (milliseconds) or
/// later, whoever started it. None until it has written its log.
#[tauri::command]
pub async fn vsview_load(since: u64) -> Result<Option<VsviewLoad>, String> {
    blocking(move || {
        let mut newest: Option<(u128, PathBuf)> = None;
        for logs in platform::vsview_log_dirs() {
            let Ok(entries) = fs::read_dir(&logs) else {
                continue;
            };
            for entry in entries.filter_map(Result::ok) {
                let name = entry.file_name().to_string_lossy().into_owned();
                if !name.starts_with("vsview_") || !name.ends_with(".log") {
                    continue;
                }
                let Ok(meta) = entry.metadata() else {
                    continue;
                };
                let created = meta
                    .created()
                    .ok()
                    .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                    .map_or_else(|| modified_ns(&meta), |age| age.as_nanos());
                if created / 1_000_000 >= u128::from(since)
                    && newest.as_ref().is_none_or(|(time, _)| created > *time)
                {
                    newest = Some((created, entry.path()));
                }
            }
        }
        let Some((_, path)) = newest else {
            return Ok(None);
        };
        let bytes = fs::read(&path).map_err(|error| error.to_string())?;
        Ok(load_from_log(&String::from_utf8_lossy(&bytes)))
    })
    .await
}

#[tauri::command]
pub async fn open_vsview(vsview: String, script: String) -> Result<(), String> {
    blocking(move || {
        let executable = PathBuf::from(&vsview);
        let target = PathBuf::from(&script);
        if !executable.is_file() {
            return Err(format!("VSView does not exist: {vsview}"));
        }
        if !target.is_file() {
            return Err(format!("Script does not exist: {script}"));
        }

        let mut command = Command::new(&executable);
        command
            .arg("--file-log")
            .arg(&target)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        platform::configure_detached_gui(&mut command);
        let mut child = command
            .spawn()
            .map_err(|error| format!("Could not start VSView: {error}"))?;
        // Reap the child on Unix so a closed VSView does not leave a zombie for
        // the lifetime of enKode.
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fsutil::test_dir;

    #[test]
    fn load_progress_counts_the_videos_and_ends() {
        assert_eq!(load_from_log("[DEBUG] ShortcutManager initialized\n"), None);
        let mut log = String::from(
            "a load_content called: path=WindowsPath('D:/films/_work/Film/tests/compare_files.vpy'), frame=None\n\
             b [LoadContent] Running Script...\n",
        );
        let load = load_from_log(&log).unwrap();
        assert_eq!(load.path, "D:/films/_work/Film/tests/compare_files.vpy");
        assert_eq!((load.status, load.file, load.percent), ("loading", 0, None));
        for percent in ["0%", "41%", "99%", "0%", "37%"] {
            log.push_str(&format!(
                "c vapoursynth: [LoadContent] VideoSource track #0 index progress {percent}\n"
            ));
        }
        let load = load_from_log(&log).unwrap();
        assert_eq!(
            (load.status, load.file, load.percent),
            ("loading", 2, Some(37))
        );
        log.push_str("d Script execution completed successfully\n");
        assert_eq!(load_from_log(&log).unwrap().percent, None);
        let ready = format!("{log}e Content loaded successfully: WindowsPath('x')\n");
        assert_eq!(load_from_log(&ready).unwrap().status, "ready");
        let failed = format!("{log}e Failed to load content: WindowsPath('x')\n");
        assert_eq!(load_from_log(&failed).unwrap().status, "failed");
        // A second script in the same window starts over.
        let again =
            format!("{ready}f load_content called: path=PosixPath('/w/video.vpy'), frame=0\n");
        assert_eq!(load_from_log(&again).unwrap().path, "/w/video.vpy");
        assert_eq!(load_from_log(&again).unwrap().status, "loading");
    }

    #[test]
    fn vsview_log_cache_reads_appended_bytes_and_matches_films() {
        let dir = test_dir("vsview");
        let path = dir.join("vsview_test.log");
        fs::write(
            &path,
            "start\nUpload complete: https://slow.pics/c/AbC123\n",
        )
        .unwrap();
        let meta = fs::metadata(&path).unwrap();
        let first = refresh_vsview_log(&path, meta.len(), modified_ns(&meta), None).unwrap();
        assert_eq!(first.len, meta.len());
        assert!(
            first
                .normalized
                .contains("upload complete: https://slow.pics/c/abc123")
        );

        fs::write(
            &path,
            "start\nUpload complete: https://slow.pics/c/AbC123\nD:\\films\\_work\\Film\\video.vpy\n",
        )
        .unwrap();
        let meta = fs::metadata(&path).unwrap();
        let second =
            refresh_vsview_log(&path, meta.len(), modified_ns(&meta), Some(first)).unwrap();
        assert_eq!(second.len, meta.len());
        assert!(second.raw.ends_with("video.vpy\n"));
        assert!(second.normalized.contains("d:/films/_work/film/video.vpy"));

        let known = vec![(
            "D:\\films\\_work\\Film".to_string(),
            "d:/films/_work/film".to_string(),
        )];
        let mut seen = HashSet::new();
        let uploads = uploads_from_cached_log(&second, &known, &mut seen);
        assert_eq!(uploads.len(), 1);
        assert_eq!(uploads[0].url, "https://slow.pics/c/AbC123");
        assert_eq!(
            uploads[0].film_dirs,
            vec!["D:\\films\\_work\\Film".to_string()]
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn vsview_upload_matches_crop_and_source_preview_scripts() {
        let known = vec![(
            "D:\\films\\_work\\Film".to_string(),
            "d:/films/_work/film".to_string(),
        )];
        for script in ["crop_cmp.vpy", "source_view.vpy"] {
            let raw = format!(
                "Upload complete: https://slow.pics/c/Crop123\nD:\\films\\_work\\Film\\{script}\n"
            );
            let cached = VsviewCachedLog {
                len: raw.len() as u64,
                modified: 0,
                normalized: raw.replace('\\', "/").to_lowercase(),
                raw,
            };
            let mut seen = HashSet::new();
            let uploads = uploads_from_cached_log(&cached, &known, &mut seen);
            assert_eq!(uploads.len(), 1);
            assert_eq!(uploads[0].film_dirs, vec!["D:\\films\\_work\\Film"]);
        }
    }

    #[test]
    fn vsview_upload_marks_only_the_reupscaled_proof_script() {
        let known = vec![(
            "D:\\films\\_work\\Film".to_string(),
            "d:/films/_work/film".to_string(),
        )];
        let proof = concat!(
            "load_content called: path=WindowsPath('D:/films/_work/Film/reupscaled/compare.vpy'), frame=None\n",
            "Upload complete: https://slow.pics/c/Reup123\n",
        );
        let compare = concat!(
            "load_content called: path=WindowsPath('D:/films/_work/Film/compare.vpy'), frame=None\n",
            "Upload complete: https://slow.pics/c/Compare123\n",
        );
        let deinterlace = concat!(
            "load_content called: path=WindowsPath('D:/films/_work/Film/deinterlace/compare.vpy'), frame=None\n",
            "Upload complete: https://slow.pics/c/Deint123\n",
        );
        for (raw, url, kind) in [
            (proof, "https://slow.pics/c/Reup123", Some("reupscaled")),
            (
                deinterlace,
                "https://slow.pics/c/Deint123",
                Some("deinterlace"),
            ),
            (compare, "https://slow.pics/c/Compare123", None),
        ] {
            let cached = VsviewCachedLog {
                len: raw.len() as u64,
                modified: 0,
                normalized: raw.replace('\\', "/").to_lowercase(),
                raw: raw.to_string(),
            };
            let mut seen = HashSet::new();
            let uploads = uploads_from_cached_log(&cached, &known, &mut seen);
            assert_eq!(uploads.len(), 1);
            assert_eq!(uploads[0].url, url);
            assert_eq!(uploads[0].proof.as_deref(), kind);
            assert_eq!(uploads[0].film_dirs, vec!["D:\\films\\_work\\Film"]);
        }
    }

    #[test]
    fn an_upload_belongs_to_the_film_of_the_loaded_script() {
        let known: Vec<(String, String)> = ["A", "B"]
            .iter()
            .map(|film| {
                (
                    format!("D:\\w\\{film}"),
                    format!("d:/w/{}", film.to_lowercase()),
                )
            })
            .collect();
        let raw = concat!(
            "load_content called: path=WindowsPath('D:/w/A/compare.vpy'), frame=None\n",
            "Upload complete: https://slow.pics/c/First\n",
            "load_content called: path=WindowsPath('D:/w/B/compare.vpy'), frame=None\n",
            "Upload complete: https://slow.pics/c/Second\n",
            "load_content called: path=WindowsPath('D:/w/B/deinterlace/compare.vpy'), frame=None\n",
            "Upload complete: https://slow.pics/c/Third\n",
            "load_content called: path='D:\\\\w\\\\A\\\\video.vpy', frame=None\n",
            "Upload complete: https://slow.pics/c/Fourth\n",
            // Compare sources, or a film that is not in the list: nobody's comparison
            "load_content called: path=WindowsPath('D:/local/source-compare/compare.vpy'), frame=None\n",
            "Upload complete: https://slow.pics/c/Fifth\n",
        );
        let cached = VsviewCachedLog {
            len: raw.len() as u64,
            modified: 0,
            normalized: raw.replace('\\', "/").to_lowercase(),
            raw: raw.to_string(),
        };
        let uploads = uploads_from_cached_log(&cached, &known, &mut HashSet::new());
        let found: Vec<(Vec<String>, Option<&str>)> = uploads
            .iter()
            .map(|upload| (upload.film_dirs.clone(), upload.proof.as_deref()))
            .collect();
        let film = |name: &str| vec![format!("D:\\w\\{name}")];
        assert_eq!(
            found,
            vec![
                (film("A"), None),
                (film("B"), None),
                (film("B"), Some("deinterlace")),
                (film("A"), None),
                (Vec::new(), None),
            ]
        );
    }

    #[test]
    fn vsview_upload_extraction_trims_punctuation_and_dedupes() {
        let cached = VsviewCachedLog {
            len: 0,
            modified: 0,
            raw: concat!(
                "Upload complete: https://slow.pics/c/One),\n",
                "Upload complete: https://slow.pics/c/One\n",
                "Upload complete: https://example.com/nope\n",
            )
            .to_string(),
            normalized: String::new(),
        };
        let known: Vec<(String, String)> = Vec::new();
        let mut seen = HashSet::new();
        let uploads = uploads_from_cached_log(&cached, &known, &mut seen);
        assert_eq!(uploads.len(), 1);
        assert_eq!(uploads[0].url, "https://slow.pics/c/One");
    }

    #[test]
    fn vsview_uploads_match_posix_film_paths() {
        let known = vec![(
            "/home/me/work/Film".to_string(),
            "/home/me/work/film".to_string(),
        )];
        let raw = "Upload complete: https://slow.pics/c/Linux123\n/home/me/work/Film/video.vpy\n";
        let cached = VsviewCachedLog {
            len: raw.len() as u64,
            modified: 0,
            normalized: raw.replace('\\', "/").to_lowercase(),
            raw: raw.to_string(),
        };
        let mut seen = HashSet::new();
        let uploads = uploads_from_cached_log(&cached, &known, &mut seen);
        assert_eq!(uploads.len(), 1);
        assert_eq!(uploads[0].film_dirs, vec!["/home/me/work/Film"]);
    }
}
