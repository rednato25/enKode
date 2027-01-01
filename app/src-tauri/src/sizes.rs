//! Disk use of film folders by kind of file.

use serde::Serialize;
use std::fs;
use std::path::Path;

use crate::process::blocking;

#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderSizes {
    film_dir: String,
    total_bytes: u64,
    final_bytes: u64,
    video_bytes: u64,
    test_bytes: u64,
    audio_bytes: u64,
    old_bytes: u64,
    other_bytes: u64,
    error: Option<String>,
}

const VIDEO_INTERMEDIATES: [&str; 8] = [
    "video.264",
    "video.hevc",
    "video_dv.hevc",
    "bl.hevc",
    "el.hevc",
    "el.mks",
    "full.hevc",
    "out.hevc",
];

const TEST_MEDIA: [&str; 4] = [".mkv", ".264", ".hevc", ".y4m"];

#[derive(Clone, Copy)]
enum SizeClass {
    Final,
    Video,
    Test,
    Audio,
    Old,
    Other,
}

/// Class of a file from its path parts below the film folder. `finals` holds
/// the possible names of the finished film, in lowercase like `parts`.
fn size_class(parts: &[String], finals: &[String]) -> SizeClass {
    match parts {
        [name] if finals.contains(name) => SizeClass::Final,
        [name] if VIDEO_INTERMEDIATES.contains(&name.as_str()) => SizeClass::Video,
        [dir, name] if dir == "tests" && TEST_MEDIA.iter().any(|end| name.ends_with(end)) => {
            SizeClass::Test
        }
        [dir, quick, name]
            if dir == "tests"
                && quick == "quick"
                && TEST_MEDIA.iter().any(|end| name.ends_with(end)) =>
        {
            SizeClass::Test
        }
        [dir, _, ..] if dir == "audio" => SizeClass::Audio,
        [dir, _, ..] if dir.starts_with("old_") => SizeClass::Old,
        _ => SizeClass::Other,
    }
}

/// Adds up a folder. Links are not followed, so nothing outside it counts.
fn add_folder(
    dir: &Path,
    parts: &mut Vec<String>,
    finals: &[String],
    sizes: &mut FolderSizes,
) -> std::io::Result<()> {
    for entry in fs::read_dir(dir)?.filter_map(Result::ok) {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        parts.push(entry.file_name().to_string_lossy().to_lowercase());
        if kind.is_dir() {
            // A subfolder that cannot be read only makes the sum smaller.
            let _ = add_folder(&entry.path(), parts, finals, sizes);
        } else if kind.is_file() {
            // The folder entry of a file that is still being written can lag
            // behind, so ask for the file itself.
            let bytes = fs::metadata(entry.path())
                .map(|meta| meta.len())
                .unwrap_or(0);
            let class = match size_class(parts, finals) {
                SizeClass::Final => &mut sizes.final_bytes,
                SizeClass::Video => &mut sizes.video_bytes,
                SizeClass::Test => &mut sizes.test_bytes,
                SizeClass::Audio => &mut sizes.audio_bytes,
                SizeClass::Old => &mut sizes.old_bytes,
                SizeClass::Other => &mut sizes.other_bytes,
            };
            *class += bytes;
            sizes.total_bytes += bytes;
        }
        parts.pop();
    }
    Ok(())
}

/// The final file is named after `name` in film.json, normally the folder name.
fn final_names(dir: &Path) -> Vec<String> {
    let folder = dir
        .file_name()
        .map(|name| name.to_string_lossy().into_owned());
    let configured = fs::read_to_string(dir.join("film.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|config| Some(config.get("name")?.as_str()?.to_string()));
    folder
        .into_iter()
        .chain(configured)
        .filter(|name| !name.is_empty())
        .map(|name| format!("{name}.mkv").to_lowercase())
        .collect()
}

fn film_sizes(film_dir: String) -> FolderSizes {
    let mut sizes = FolderSizes::default();
    let dir = Path::new(&film_dir);
    if let Err(error) = add_folder(dir, &mut Vec::new(), &final_names(dir), &mut sizes) {
        sizes.error = Some(format!("Could not read {film_dir}: {error}"));
    }
    sizes.film_dir = film_dir;
    sizes
}

#[tauri::command]
pub async fn folder_sizes(film_dirs: Vec<String>) -> Result<Vec<FolderSizes>, String> {
    blocking(move || Ok(film_dirs.into_iter().map(film_sizes).collect())).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fsutil::test_dir;

    #[test]
    fn folder_sizes_sort_every_file_into_one_class() {
        let dir = test_dir("sizes");
        for folder in ["tests/deep", "audio/raw", "old_crf18/tests", "subs"] {
            fs::create_dir_all(dir.join(folder)).unwrap();
        }
        let folder = dir.file_name().unwrap().to_string_lossy().into_owned();
        fs::write(dir.join("film.json"), r#"{"name":"Other Name"}"#).unwrap();
        let film_json = fs::metadata(dir.join("film.json")).unwrap().len();
        for (path, bytes) in [
            (format!("{folder}.mkv"), 1),
            ("Other Name.mkv".to_string(), 2),
            ("video.264".to_string(), 10),
            ("BL.hevc".to_string(), 20),
            ("tests/crf_18.mkv".to_string(), 100),
            ("tests/raw.Y4M".to_string(), 200),
            ("audio/raw/a.dts".to_string(), 1000),
            ("old_crf18/tests/x.mkv".to_string(), 10_000),
            ("tests/rezultate.txt".to_string(), 100_000),
            ("tests/deep/x.mkv".to_string(), 200_000),
            ("extras.mkv".to_string(), 400_000),
        ] {
            fs::write(dir.join(path), vec![0u8; bytes]).unwrap();
        }
        let sizes = film_sizes(dir.to_string_lossy().into_owned());
        assert_eq!(sizes.error, None);
        assert_eq!(sizes.final_bytes, 3);
        assert_eq!(sizes.video_bytes, 30);
        assert_eq!(sizes.test_bytes, 300);
        assert_eq!(sizes.audio_bytes, 1000);
        assert_eq!(sizes.old_bytes, 10_000);
        assert_eq!(sizes.other_bytes, 700_000 + film_json);
        assert_eq!(sizes.total_bytes, 711_333 + film_json);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn missing_folder_reports_an_error_in_its_own_row() {
        let sizes = film_sizes("/does/not/exist".to_string());
        assert!(sizes.error.is_some());
        assert_eq!(sizes.total_bytes, 0);
    }
}
