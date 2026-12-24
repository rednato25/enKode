use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::fsutil::write_atomic_pair;
use crate::process::blocking;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterFiles {
    xml: Option<String>,
    qpfile: Option<String>,
}

fn read_optional_text(path: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Could not read {}: {error}", path.display())),
    }
}

#[tauri::command]
pub async fn read_chapter_files(film_dir: String) -> Result<ChapterFiles, String> {
    blocking(move || read_files(&film_dir)).await
}

fn read_files(film_dir: &str) -> Result<ChapterFiles, String> {
    let dir = PathBuf::from(film_dir);
    if !dir.is_dir() {
        return Err(format!("The film folder does not exist: {film_dir}"));
    }
    Ok(ChapterFiles {
        xml: read_optional_text(&dir.join("chapters.xml"))?,
        qpfile: read_optional_text(&dir.join("qpfile.txt"))?,
    })
}

fn valid_qpfile(text: &str) -> bool {
    text.lines().all(|line| {
        let line = line.trim();
        if line.is_empty() {
            return true;
        }
        let mut parts = line.split_whitespace();
        let Some(frame) = parts.next() else {
            return true;
        };
        parts.next() == Some("I")
            && parts.next().is_none()
            && !frame.is_empty()
            && frame.bytes().all(|byte| byte.is_ascii_digit())
    })
}

#[tauri::command]
pub async fn write_chapter_files(
    film_dir: String,
    chapters_xml: String,
    qpfile: String,
) -> Result<(), String> {
    blocking(move || write_files(&film_dir, &chapters_xml, &qpfile)).await
}

/// Both files are prepared and the previous versions are copied into `.backup`
/// before either destination is replaced.
fn write_files(film_dir: &str, chapters_xml: &str, qpfile: &str) -> Result<(), String> {
    let dir = PathBuf::from(film_dir);
    if !dir.is_dir() {
        return Err(format!("The film folder does not exist: {film_dir}"));
    }
    if chapters_xml.len() > 8 * 1024 * 1024 || !chapters_xml.contains("<Chapters") {
        return Err("The chapter document is invalid or too large.".to_string());
    }
    if qpfile.len() > 1024 * 1024 || !valid_qpfile(qpfile) {
        return Err("The generated QP file has an invalid format.".to_string());
    }

    let chapters_path = dir.join("chapters.xml");
    let qpfile_path = dir.join("qpfile.txt");
    let backup = dir.join(".backup");
    fs::create_dir_all(&backup)
        .map_err(|error| format!("Could not create the backup folder: {error}"))?;
    for (path, name) in [
        (&chapters_path, "chapters.xml"),
        (&qpfile_path, "qpfile.txt"),
    ] {
        if path.is_file() {
            fs::copy(path, backup.join(name))
                .map_err(|error| format!("Could not back up {name}: {error}"))?;
        }
    }
    write_atomic_pair(
        (&chapters_path, chapters_xml.as_bytes()),
        (&qpfile_path, qpfile.as_bytes()),
    )
    .map_err(|error| format!("Could not write chapters.xml and qpfile.txt: {error}"))
}

fn mkvextract_path(tools_dir: &str) -> Option<PathBuf> {
    let config = Path::new(tools_dir).join("tool_paths.json");
    if let Ok(raw) = fs::read_to_string(config) {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) {
            if let Some(folder) = value.get("mkvtoolnix_bin").and_then(|item| item.as_str()) {
                let candidate =
                    PathBuf::from(folder.trim()).join(crate::platform::executable("mkvextract"));
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    #[cfg(windows)]
    {
        let default = PathBuf::from(r"C:\Program Files\MKVToolNix\mkvextract.exe");
        default.is_file().then_some(default)
    }
    #[cfg(not(windows))]
    {
        crate::platform::find_in_path("mkvextract")
    }
}

#[tauri::command]
pub async fn extract_chapters_xml(tools_dir: String, source: String) -> Result<String, String> {
    blocking(move || extract_xml(&tools_dir, &source)).await
}

fn extract_xml(tools_dir: &str, source: &str) -> Result<String, String> {
    let source_path = PathBuf::from(source);
    if !source_path.is_file() {
        return Err(format!("The remux does not exist: {source}"));
    }
    let extractor = mkvextract_path(tools_dir).ok_or_else(|| {
        "mkvextract was not found. Install MKVToolNix or set mkvtoolnix_bin in tool_paths.json."
            .to_string()
    })?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let temporary = std::env::temp_dir().join(format!(
        "enkode-chapters-{}-{stamp}.xml",
        std::process::id()
    ));
    let mut command = Command::new(&extractor);
    command.arg(&source_path).arg("chapters").arg(&temporary);
    crate::platform::configure_hidden(&mut command);
    let output = command
        .output()
        .map_err(|error| format!("Could not start mkvextract: {error}"))?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let _ = fs::remove_file(&temporary);
        return Err(if detail.is_empty() {
            "mkvextract could not read chapters from this remux.".to_string()
        } else {
            detail
        });
    }
    let result = fs::read_to_string(&temporary)
        .map_err(|error| format!("Could not read the extracted chapters: {error}"));
    let _ = fs::remove_file(&temporary);
    let xml = result?;
    if !xml.contains("<Chapters") || !xml.contains("<ChapterAtom") {
        return Err("This remux has no chapters.".to_string());
    }
    Ok(xml)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("enkode-chapters-{label}-{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn chapter_files_roundtrip_and_keep_previous_versions() {
        let dir = temp_dir("roundtrip");
        let folder = dir.to_string_lossy().into_owned();
        let initial = read_files(&folder).unwrap();
        assert!(initial.xml.is_none() && initial.qpfile.is_none());
        let xml1 = "<Chapters><EditionEntry></EditionEntry></Chapters>\n";
        let qp1 = "0 I\n120 I\n";
        write_files(&folder, xml1, qp1).unwrap();
        let first = read_files(&folder).unwrap();
        assert_eq!(first.xml.as_deref(), Some(xml1));
        assert_eq!(first.qpfile.as_deref(), Some(qp1));
        let xml2 = "<Chapters><EditionEntry><EditionUID>7</EditionUID></EditionEntry></Chapters>\n";
        let qp2 = "0 I\n240 I\n";
        write_files(&folder, xml2, qp2).unwrap();
        assert_eq!(
            fs::read_to_string(dir.join(".backup").join("chapters.xml")).unwrap(),
            xml1
        );
        assert_eq!(
            fs::read_to_string(dir.join(".backup").join("qpfile.txt")).unwrap(),
            qp1
        );
        let second = read_files(&folder).unwrap();
        assert_eq!(second.xml.as_deref(), Some(xml2));
        assert_eq!(second.qpfile.as_deref(), Some(qp2));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn invalid_chapter_or_qp_payloads_do_not_change_files() {
        let dir = temp_dir("invalid");
        let folder = dir.to_string_lossy().into_owned();
        let xml = "<Chapters><EditionEntry></EditionEntry></Chapters>\n";
        let qp = "0 I\n";
        write_files(&folder, xml, qp).unwrap();
        assert!(write_files(&folder, "not xml", qp).is_err());
        assert!(write_files(&folder, xml, "0 B\n").is_err());
        let unchanged = read_files(&folder).unwrap();
        assert_eq!(unchanged.xml.as_deref(), Some(xml));
        assert_eq!(unchanged.qpfile.as_deref(), Some(qp));
        let _ = fs::remove_dir_all(dir);
    }
}
