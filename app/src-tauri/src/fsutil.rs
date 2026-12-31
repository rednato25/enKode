//! Small file helpers shared by the commands: reads, atomic writes, path keys.

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// One writer at a time, so a backup always holds the version it replaced.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

/// New content on disk next to its destination, not visible under the final
/// name yet. Dropping it without `commit` removes the temporary file.
struct StagedFile {
    temporary: PathBuf,
    destination: PathBuf,
    committed: bool,
}

impl StagedFile {
    fn prepare(path: &Path, bytes: &[u8]) -> std::io::Result<Self> {
        // Replace the file a link points to, not the link itself.
        let destination = match fs::symlink_metadata(path) {
            Ok(meta) if meta.file_type().is_symlink() => fs::canonicalize(path)?,
            _ => path.to_path_buf(),
        };
        let name = destination
            .file_name()
            .ok_or_else(|| std::io::Error::other("the path has no file name"))?
            .to_string_lossy()
            .into_owned();
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let temporary =
            destination.with_file_name(format!(".{name}.{}-{stamp}.tmp", std::process::id()));
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        let staged = Self {
            temporary,
            destination,
            committed: false,
        };
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        #[cfg(unix)]
        if let Ok(meta) = fs::metadata(&staged.destination) {
            fs::set_permissions(&staged.temporary, meta.permissions())?;
        }
        Ok(staged)
    }

    fn commit(mut self) -> std::io::Result<()> {
        replace_file(&self.temporary, &self.destination)?;
        self.committed = true;
        sync_parent(&self.destination);
        Ok(())
    }
}

impl Drop for StagedFile {
    fn drop(&mut self) {
        if !self.committed {
            let _ = fs::remove_file(&self.temporary);
        }
    }
}

/// `rename` replaces the destination on every platform. Windows refuses while
/// another program (antivirus, an editor) holds the file, usually only briefly.
fn replace_file(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut attempt = 0;
    loop {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(error)
                if cfg!(windows)
                    && attempt < 10
                    && error.kind() == std::io::ErrorKind::PermissionDenied
                    || cfg!(windows) && attempt < 10 && error.raw_os_error() == Some(32) =>
            {
                attempt += 1;
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(error) => return Err(error),
        }
    }
}

/// Makes the rename itself durable on Unix. Windows has no equivalent.
fn sync_parent(path: &Path) {
    #[cfg(unix)]
    if let Some(parent) = path.parent() {
        if let Ok(directory) = File::open(parent) {
            let _ = directory.sync_all();
        }
    }
    #[cfg(not(unix))]
    let _ = path;
}

/// Readers see either the previous content or the new one, never a partial file.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let _guard = WRITE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    StagedFile::prepare(path, bytes)?.commit()
}

/// Like `write_atomic`, and keeps the previous version as `<name>.bak`. An empty
/// or identical previous version does not replace a useful backup.
pub fn write_atomic_with_backup(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let _guard = WRITE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let staged = StagedFile::prepare(path, bytes)?;
    match fs::read(path) {
        Ok(previous) if !previous.is_empty() && previous != bytes => {
            let mut backup = path.as_os_str().to_owned();
            backup.push(".bak");
            StagedFile::prepare(Path::new(&backup), &previous)?.commit()?;
        }
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    staged.commit()
}

/// Replaces two files that belong together. Both are on disk before the first
/// one changes; if the second replace fails, the first is put back.
pub fn write_atomic_pair(first: (&Path, &[u8]), second: (&Path, &[u8])) -> std::io::Result<()> {
    let _guard = WRITE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let previous = match fs::read(first.0) {
        Ok(bytes) => Some(bytes),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(error),
    };
    let staged_first = StagedFile::prepare(first.0, first.1)?;
    let staged_second = StagedFile::prepare(second.0, second.1)?;
    staged_first.commit()?;
    if let Err(error) = staged_second.commit() {
        let _ = match previous {
            Some(bytes) => StagedFile::prepare(first.0, &bytes).and_then(StagedFile::commit),
            None => fs::remove_file(first.0),
        };
        return Err(error);
    }
    Ok(())
}

pub fn read_optional(path: &Path) -> Option<String> {
    if !path.is_file() {
        return None;
    }
    fs::read_to_string(path).ok()
}

/// A file that will be written back: missing is `None`, but one that is there and
/// cannot be read is an error. Taken for missing, it would be replaced by an empty one.
pub fn read_existing(path: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Could not read {}: {error}", path.display())),
    }
}

pub fn read_tail(path: &Path, lines: usize) -> Option<String> {
    if !path.is_file() {
        return None;
    }
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let max_bytes = 256 * 1024;
    if len > max_bytes {
        file.seek(SeekFrom::End(-(max_bytes as i64))).ok()?;
    }
    let mut bytes = Vec::with_capacity(len.min(max_bytes) as usize);
    file.read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let mut tail: Vec<&str> = text.lines().collect();
    if tail.len() > lines {
        tail = tail.split_off(tail.len() - lines);
    }
    Some(tail.join("\n"))
}

/// Action logs use bare carriage returns for live progress (mkvmerge, deew and
/// run_prog helpers). `str::lines()` only splits on LF, so a whole progress
/// block would count as one line and could be dropped by a tail read. Split on
/// both separators for action logs, keeping the newest lines.
pub fn read_action_tail(path: &Path, lines: usize) -> Option<String> {
    if !path.is_file() {
        return None;
    }
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let max_bytes = 256 * 1024;
    if len > max_bytes {
        file.seek(SeekFrom::End(-(max_bytes as i64))).ok()?;
    }
    let mut bytes = Vec::with_capacity(len.min(max_bytes) as usize);
    file.read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let mut tail: Vec<&str> = text
        .split(|character| character == '\r' || character == '\n')
        .filter(|line| !line.is_empty())
        .collect();
    if tail.len() > lines {
        tail = tail.split_off(tail.len() - lines);
    }
    Some(tail.join("\n"))
}

pub fn list_files(dir: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<String> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let file_type = entry.file_type().ok()?;
            if !file_type.is_file() {
                return None;
            }
            Some(entry.file_name().to_string_lossy().into_owned())
        })
        .collect();
    files.sort_by_key(|name| name.to_lowercase());
    files
}

pub fn list_files_recursive(dir: &Path) -> Vec<String> {
    fn visit(root: &Path, dir: &Path, files: &mut Vec<String>) {
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.filter_map(Result::ok) {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            let path = entry.path();
            if file_type.is_dir() {
                visit(root, &path, files);
            } else if file_type.is_file() {
                if let Ok(relative) = path.strip_prefix(root) {
                    files.push(relative.to_string_lossy().replace('\\', "/"));
                }
            }
        }
    }

    let mut files = Vec::new();
    visit(dir, dir, &mut files);
    files.sort_by_key(|name| name.to_lowercase());
    files
}

pub fn modified_ms(path: &Path) -> u64 {
    path.metadata()
        .ok()
        .and_then(|meta| meta.modified().ok())
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

pub fn modified_ns(meta: &fs::Metadata) -> u128 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos())
        .unwrap_or(0)
}

/// Comparable form of a path: `/` separators, no `.`/`..`, no trailing
/// separator, and lowercase on Windows. Purely lexical, for matching command
/// lines of other processes; not usable to open files.
pub fn path_key(path: &str) -> String {
    let text = path.trim().trim_matches('"');
    let text = if cfg!(windows) {
        let text = text.replace('\\', "/").to_lowercase();
        text.strip_prefix("//?/")
            .map(str::to_string)
            .unwrap_or(text)
    } else {
        text.to_string()
    };
    let absolute = text.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for part in text.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                if parts.pop().is_none() && !absolute {
                    return String::new();
                }
            }
            _ => parts.push(part),
        }
    }
    let joined = parts.join("/");
    if absolute {
        format!("/{joined}")
    } else {
        joined
    }
}

/// Whether `path` is `folder` or something inside it, compared lexically.
pub fn is_inside(path: &str, folder: &str) -> bool {
    let (path, folder) = (path_key(path), path_key(folder));
    if path.is_empty() || folder.is_empty() || folder == "/" {
        return false;
    }
    path.strip_prefix(&folder)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// Whether another process still has the file open for writing. Decides if a log
/// without an exit marker belongs to a job that outlived the previous session.
pub fn is_open_for_writing(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ: u32 = 1;
        const ERROR_SHARING_VIOLATION: i32 = 32;
        matches!(
            OpenOptions::new()
                .read(true)
                .share_mode(FILE_SHARE_READ)
                .open(path),
            Err(error) if error.raw_os_error() == Some(ERROR_SHARING_VIOLATION)
        )
    }
    #[cfg(target_os = "linux")]
    {
        let Ok(target) = fs::canonicalize(path) else {
            return false;
        };
        let Ok(processes) = fs::read_dir("/proc") else {
            return true;
        };
        processes.filter_map(Result::ok).any(|process| {
            let is_pid = process
                .file_name()
                .to_str()
                .is_some_and(|name| name.bytes().all(|byte| byte.is_ascii_digit()));
            is_pid
                && fs::read_dir(process.path().join("fd")).is_ok_and(|descriptors| {
                    descriptors
                        .filter_map(Result::ok)
                        .any(|fd| fs::read_link(fd.path()).is_ok_and(|link| link == target))
                })
        })
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        // No cheap check here: keep the file.
        let _ = path;
        true
    }
}

/// Unique folder for tests that touch the disk.
#[cfg(test)]
pub fn test_dir(label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir()
        .join("enkode-unit-tests")
        .join(format!("{label}-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn atomic_write_replaces_content_and_leaves_no_temporary_file() {
        let dir = test_dir("atomic");
        let path = dir.join("descriere.txt");
        write_atomic(&path, b"one").unwrap();
        write_atomic(&path, b"two").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"two");
        assert_eq!(names(&dir), ["descriere.txt"]);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn failed_replace_keeps_the_previous_content() {
        let dir = test_dir("atomic-fail");
        // A folder under the destination name makes the rename fail.
        let path = dir.join("target");
        fs::create_dir_all(path.join("inside")).unwrap();
        assert!(write_atomic(&path, b"new").is_err());
        assert_eq!(names(&dir), ["target"]);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_file_that_cannot_be_read_is_not_a_missing_one() {
        let dir = test_dir("read-existing");
        let path = dir.join("_tracker.json");
        assert_eq!(read_existing(&path), Ok(None));
        fs::write(&path, b"{}").unwrap();
        assert_eq!(read_existing(&path), Ok(Some("{}".to_string())));
        fs::write(&path, b"\xff\xfe broken").unwrap();
        assert!(read_existing(&path).unwrap_err().contains("_tracker.json"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn backup_holds_the_previous_different_version() {
        let dir = test_dir("backup");
        let path = dir.join("_tracker.json");
        let backup = dir.join("_tracker.json.bak");
        write_atomic_with_backup(&path, b"v1").unwrap();
        assert!(!backup.exists());
        write_atomic_with_backup(&path, b"v2").unwrap();
        assert_eq!(fs::read(&backup).unwrap(), b"v1");
        // Saving the same text again must not lose v1.
        write_atomic_with_backup(&path, b"v2").unwrap();
        assert_eq!(fs::read(&backup).unwrap(), b"v1");
        // Neither must a file truncated by a crash.
        fs::write(&path, b"").unwrap();
        write_atomic_with_backup(&path, b"v3").unwrap();
        assert_eq!(fs::read(&backup).unwrap(), b"v1");
        assert_eq!(names(&dir), ["_tracker.json", "_tracker.json.bak"]);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn pair_write_restores_the_first_file_when_the_second_fails() {
        let dir = test_dir("pair");
        let first = dir.join("chapters.xml");
        let second = dir.join("qpfile.txt");
        fs::write(&first, b"old").unwrap();
        fs::create_dir_all(second.join("inside")).unwrap();
        assert!(write_atomic_pair((&first, b"new"), (&second, b"qp")).is_err());
        assert_eq!(fs::read(&first).unwrap(), b"old");
        assert_eq!(names(&dir), ["chapters.xml", "qpfile.txt"]);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn open_log_is_detected_until_the_writer_closes_it() {
        let dir = test_dir("open-check");
        let path = dir.join("a.log");
        let writer = File::create(&path).unwrap();
        assert!(is_open_for_writing(&path));
        drop(writer);
        if cfg!(any(windows, target_os = "linux")) {
            assert!(!is_open_for_writing(&path));
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn inside_check_respects_folder_boundaries() {
        assert!(is_inside("/data/_work/Film", "/data/_work"));
        assert!(is_inside("/data/_work/", "/data/_work"));
        assert!(!is_inside("/data/_work2/Film", "/data/_work"));
        assert!(!is_inside("/data/_work/../other/Film", "/data/_work"));
        assert!(!is_inside("/data/_work/Film", ""));
        #[cfg(windows)]
        assert!(is_inside(r"d:\Films\_WORK\Film", r"D:\films\_work\"));
    }

    #[test]
    fn action_log_tail_treats_carriage_return_progress_as_separate_lines() {
        let dir = test_dir("action-tail");
        let path = dir.join("mux.log");
        fs::write(
            &path,
            "mkvmerge [##--------------] 10/100 10.0% | elapsed 0:01\rmkvmerge [###-------------] 20/100 20.0% | elapsed 0:02\rmkvmerge [####------------] 30/100 30.0% | elapsed 0:03\rdone\n",
        )
        .unwrap();
        let tail = read_action_tail(&path, 2).unwrap();
        assert_eq!(
            tail,
            "mkvmerge [####------------] 30/100 30.0% | elapsed 0:03\ndone"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn subtitle_listing_includes_nested_subfolders_as_relative_paths() {
        let dir = test_dir("subs-recursive");
        let subs = dir.join("subs");
        fs::create_dir_all(subs.join("synced")).unwrap();
        fs::write(subs.join("root.eng.srt"), "").unwrap();
        fs::write(subs.join("synced/film.es-ES.srt"), "").unwrap();
        fs::write(subs.join("synced/film.es-ES.txt"), "").unwrap();

        assert_eq!(
            list_files_recursive(&subs),
            vec![
                "root.eng.srt".to_string(),
                "synced/film.es-ES.srt".to_string(),
                "synced/film.es-ES.txt".to_string(),
            ]
        );
        let _ = fs::remove_dir_all(&dir);
    }
}
