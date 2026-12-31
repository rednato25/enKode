use serde::Deserialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

/// The checksums the setups use, for files older than the digests of GitHub.
const PINNED: &str = include_str!("../../../downloads.sha256");

/// What the download must be: a pinned line wins, else the digest GitHub gives for
/// the file. With neither there is nothing to check it against, so it is refused.
fn expected_sha256(asset: &str, digest: Option<&str>) -> Result<String, String> {
    let pinned = PINNED
        .lines()
        .filter(|line| !line.starts_with('#'))
        .filter_map(|line| line.split_once("  "))
        .find(|(_, name)| name.trim() == asset)
        .map(|(hash, _)| hash.trim());
    pinned
        .or(digest.map(str::trim))
        .filter(|hash| hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit()))
        .map(str::to_string)
        .ok_or_else(|| {
            format!("There is no checksum for {asset}, so it was not installed. Download it by hand if you trust it.")
        })
}

/// Held while tools are replaced and tested. The engine looks at the same file before
/// a job (engine/toolcheck.py), and the OS drops the lock when the app ends.
#[derive(Default)]
pub struct ToolUpdateLock(std::sync::Mutex<Option<fs::File>>);

pub const UPDATE_LOCK: &str = ".tool-update.lock";

fn lock_tools(film_py: &str, running: impl FnOnce() -> Option<String>) -> Result<fs::File, String> {
    let folder = Path::new(film_py.trim())
        .parent()
        .filter(|path| path.is_dir())
        .ok_or_else(|| "The film.py path is invalid.".to_string())?;
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .read(true)
        .open(folder.join(UPDATE_LOCK))
        .map_err(|error| format!("Could not lock the tools: {error}"))?;
    file.try_lock()
        .map_err(|_| "Another update of the tools is running.".to_string())?;
    // In this order: a job that starts now sees the lock, one that started before is seen here.
    match running() {
        Some(job) => Err(format!(
            "Wait until {job} is finished: it uses these tools."
        )),
        None => Ok(file),
    }
}

#[tauri::command]
pub async fn begin_tool_update(
    lock: tauri::State<'_, ToolUpdateLock>,
    film_py: String,
    work_dir: String,
) -> Result<(), String> {
    let file = crate::process::blocking(move || {
        lock_tools(&film_py, || crate::jobs::running_job(&work_dir, &film_py))
    })
    .await?;
    *lock
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(file);
    Ok(())
}

#[tauri::command]
pub fn end_tool_update(lock: tauri::State<'_, ToolUpdateLock>) {
    lock.0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take();
}

/// The Python that enKode's own setup installs is marked as managed by uv, and pip
/// refuses to change such a one unless it is told to.
fn pip_args(python: &Path, wanted: &str) -> Vec<String> {
    let mut args: Vec<String> = [
        "-m",
        "pip",
        "install",
        "--upgrade",
        "--disable-pip-version-check",
        "--no-input",
    ]
    .map(str::to_string)
    .to_vec();
    if python
        .parent()
        .is_some_and(|home| home.join("Lib").join("EXTERNALLY-MANAGED").is_file())
    {
        args.push("--break-system-packages".to_string());
    }
    args.push(wanted.to_string());
    args
}

fn safe_token(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
                character
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "tool".to_string()
    } else {
        cleaned
    }
}

fn run_command(mut command: Command, label: &str) -> Result<std::process::Output, String> {
    crate::platform::configure_hidden(&mut command);
    command
        .output()
        .map_err(|error| format!("Could not start {label}: {error}"))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolInstallExtra {
    file_name: String,
    path_suffix: Option<String>,
    relative_destination: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolInstallRequest {
    id: String,
    url: String,
    asset_name: String,
    destination: String,
    file_name: String,
    archive: bool,
    path_suffix: Option<String>,
    extra_files: Option<Vec<ToolInstallExtra>>,
    /// SHA-256 of the download as GitHub reports it.
    sha256: Option<String>,
    /// Arguments that must make the installed program end without an error.
    test_args: Option<Vec<String>>,
}

/// Where the version before the last update is kept, next to the tool.
fn previous_path(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(".previous");
    PathBuf::from(name)
}

/// Undoes the replacements that were already made, newest first.
fn put_back(done: &[(PathBuf, bool)]) {
    for (destination, had_previous) in done.iter().rev() {
        let _ = fs::remove_file(destination);
        if *had_previous {
            let _ = fs::rename(previous_path(destination), destination);
        }
    }
}

/// Replaces every file and keeps the old ones as `.previous`. All or nothing.
fn replace_files(files: &[(PathBuf, PathBuf)]) -> Result<Vec<(PathBuf, bool)>, String> {
    let mut done: Vec<(PathBuf, bool)> = Vec::new();
    for (source, destination) in files {
        let step = (|| -> std::io::Result<()> {
            if let Some(parent) = destination.parent() {
                fs::create_dir_all(parent)?;
            }
            let had_previous = destination.is_file();
            if had_previous {
                let kept = previous_path(destination);
                if kept.exists() {
                    fs::remove_file(&kept)?;
                }
                fs::rename(destination, &kept)?;
            }
            done.push((destination.clone(), had_previous));
            fs::copy(source, destination).map(|_| ())
        })();
        if let Err(error) = step {
            put_back(&done);
            return Err(format!(
                "Could not install {} (is the tool running?): {error}",
                destination.display()
            ));
        }
    }
    Ok(done)
}

fn runs(path: &Path, args: &[String]) -> Result<(), String> {
    let mut command = Command::new(path);
    command.args(args).stdin(Stdio::null());
    let output = run_command(command, &path.to_string_lossy())?;
    if output.status.success() {
        return Ok(());
    }
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stderr),
        String::from_utf8_lossy(&output.stdout)
    );
    Err(text.trim().chars().take(300).collect())
}

/// Swaps each tool with its `.previous` file, so calling it twice changes nothing.
fn restore_files(paths: &[PathBuf]) -> Result<(), String> {
    for path in paths {
        let kind = path
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or("");
        if !path.is_absolute() || !["exe", "dll"].contains(&kind.to_ascii_lowercase().as_str()) {
            return Err(format!("Not a tool: {}", path.display()));
        }
        if !previous_path(path).is_file() {
            return Err(format!(
                "There is no earlier version of {}.",
                path.display()
            ));
        }
    }
    for path in paths {
        let kept = previous_path(path);
        let aside = path.with_extension("swap");
        let swap = (|| -> std::io::Result<()> {
            if path.is_file() {
                fs::rename(path, &aside)?;
            }
            if let Err(error) = fs::rename(&kept, path) {
                let _ = fs::rename(&aside, path);
                return Err(error);
            }
            if aside.is_file() {
                fs::rename(&aside, &kept)?;
            }
            Ok(())
        })();
        swap.map_err(|error| {
            format!(
                "Could not put {} back (is the tool running?): {error}",
                path.display()
            )
        })?;
    }
    Ok(())
}

#[tauri::command]
pub async fn restore_tool_files(paths: Vec<String>) -> Result<(), String> {
    crate::process::blocking(move || {
        restore_files(&paths.iter().map(PathBuf::from).collect::<Vec<_>>())
    })
    .await
}

fn find_file(root: &Path, directory: &Path, wanted: &str, suffix: Option<&str>) -> Option<PathBuf> {
    let wanted_suffix =
        suffix.map(|value| value.replace('\\', "/").trim_matches('/').to_lowercase());
    let entries = fs::read_dir(directory).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_file(root, &path, wanted, suffix) {
                return Some(found);
            }
            continue;
        }
        let matches_name = path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case(wanted));
        if !matches_name {
            continue;
        }
        if let Some(wanted_suffix) = wanted_suffix.as_ref() {
            let relative = path
                .strip_prefix(root)
                .ok()
                .map(|value| value.to_string_lossy().replace('\\', "/").to_lowercase())
                .unwrap_or_default();
            if !relative.ends_with(wanted_suffix) {
                continue;
            }
        }
        return Some(path);
    }
    None
}

fn relative_destination_ok(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.contains("..") {
        return false;
    }
    let path = Path::new(trimmed);
    !path.is_absolute()
        && path
            .components()
            .all(|component| matches!(component, std::path::Component::Normal(_)))
}

fn install_blocking(request: ToolInstallRequest, temp_root: &Path) -> Result<String, String> {
    if !request.url.starts_with("https://github.com/") {
        return Err("Only GitHub release assets can be downloaded automatically.".to_string());
    }
    let destination = PathBuf::from(request.destination.trim());
    if !destination.is_absolute() {
        return Err("The install destination must be an absolute path.".to_string());
    }
    let file_name = request.file_name.trim();
    if file_name.is_empty() || file_name.contains(['/', '\\']) {
        return Err("The asset file name is invalid.".to_string());
    }
    let expected = expected_sha256(&request.asset_name, request.sha256.as_deref())?;
    let parent = destination
        .parent()
        .ok_or_else(|| "The install destination has no parent folder.".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|error| format!("Could not create {}: {error}", parent.display()))?;

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let work = temp_root.join(format!("enkode-tool-{}-{}", safe_token(&request.id), stamp));
    fs::create_dir_all(&work)
        .map_err(|error| format!("Could not create a temporary folder: {error}"))?;

    let result = (|| -> Result<String, String> {
        let download = work.join("download.bin");
        let mut command = Command::new(crate::platform::curl_program());
        command
            .args([
                "-fL",
                "--retry",
                "2",
                "--connect-timeout",
                "20",
                "--max-time",
                "900",
                "-o",
            ])
            .arg(&download)
            .arg(&request.url);
        let output = run_command(command, crate::platform::curl_program())?;
        if !output.status.success() {
            let detail: String = String::from_utf8_lossy(&output.stderr)
                .trim()
                .chars()
                .take(500)
                .collect();
            return Err(format!(
                "Could not download {}: {}",
                request.asset_name,
                if detail.is_empty() {
                    "curl failed".to_string()
                } else {
                    detail
                }
            ));
        }

        let found = crate::updater::sha256_of(&download)?;
        if !found.eq_ignore_ascii_case(&expected) {
            return Err(format!(
                "The download of {} is damaged: its checksum does not match.",
                request.asset_name
            ));
        }

        let extract = if request.archive {
            let dir = work.join("extract");
            fs::create_dir_all(&dir)
                .map_err(|error| format!("Could not create the extract folder: {error}"))?;
            let mut command = Command::new(crate::platform::tar_program());
            command.arg("-xf").arg(&download).arg("-C").arg(&dir);
            let output = run_command(command, crate::platform::tar_program())?;
            if !output.status.success() {
                let detail: String = String::from_utf8_lossy(&output.stderr)
                    .trim()
                    .chars()
                    .take(500)
                    .collect();
                return Err(format!(
                    "Could not extract {}: {}",
                    request.asset_name,
                    if detail.is_empty() {
                        "tar failed".to_string()
                    } else {
                        detail
                    }
                ));
            }
            Some(dir)
        } else {
            None
        };
        let source = if let Some(extract_dir) = extract.as_deref() {
            let suffix = request
                .path_suffix
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty());
            find_file(extract_dir, extract_dir, file_name, suffix).ok_or_else(|| {
                format!(
                    "{} does not contain the expected file ({}).",
                    request.asset_name, file_name
                )
            })?
        } else {
            download
        };

        let metadata = fs::metadata(&source)
            .map_err(|error| format!("Could not read the downloaded file: {error}"))?;
        if metadata.len() == 0 {
            return Err("The downloaded file is empty.".to_string());
        }
        let mut files = vec![(source, destination.clone())];
        if let Some(extras) = request.extra_files.as_ref() {
            let Some(extract_dir) = extract.as_deref() else {
                return Err("Extra files can only be installed from an archive.".to_string());
            };
            for extra in extras {
                let extra_name = extra.file_name.trim();
                if extra_name.is_empty() || extra_name.contains(['/', '\\']) {
                    return Err(format!("Invalid extra file name: {}", extra.file_name));
                }
                if !relative_destination_ok(&extra.relative_destination) {
                    return Err(format!(
                        "Invalid extra file destination: {}",
                        extra.relative_destination
                    ));
                }
                let suffix = extra
                    .path_suffix
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty());
                let extra_source = find_file(extract_dir, extract_dir, extra_name, suffix)
                    .ok_or_else(|| {
                        format!("{} does not contain {}.", request.asset_name, extra_name)
                    })?;
                let extra_destination = parent.join(extra.relative_destination.trim());
                files.push((extra_source, extra_destination));
            }
        }

        let done = replace_files(&files)?;
        if let Some(args) = request.test_args.as_deref() {
            if let Err(error) = runs(&destination, args) {
                put_back(&done);
                return Err(format!(
                    "{} does not start, so the version before it was put back: {error}",
                    request.asset_name
                ));
            }
        }

        Ok(format!(
            "Installed {} ({}) to {}",
            request.asset_name,
            request.file_name,
            destination.display()
        ))
    })();

    let _ = fs::remove_dir_all(&work);
    result
}

#[tauri::command]
pub async fn install_tool_asset(request: ToolInstallRequest) -> Result<String, String> {
    if !cfg!(windows) {
        return Err(
            "Automatic tool installation is only available on Windows. Install tools with your package manager or Python environment and configure their paths."
                .to_string(),
        );
    }
    tauri::async_runtime::spawn_blocking(move || install_blocking(request, &std::env::temp_dir()))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn write_tool_paths(film_py: String, content: String) -> Result<String, String> {
    crate::process::blocking(move || write_paths(&film_py, &content)).await
}

fn write_paths(film_py: &str, content: &str) -> Result<String, String> {
    let film = PathBuf::from(film_py.trim());
    let parent = film
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .ok_or_else(|| "The film.py path is invalid.".to_string())?;
    if !parent.is_dir() {
        return Err(format!(
            "The engine folder does not exist: {}",
            parent.display()
        ));
    }
    let value: serde_json::Value =
        serde_json::from_str(content).map_err(|error| format!("Invalid path settings: {error}"))?;
    if !value.is_object() {
        return Err("Path settings must be a JSON object.".to_string());
    }
    let text = serde_json::to_string_pretty(&value)
        .map_err(|error| format!("Could not encode path settings: {error}"))?
        + "\n";
    let path = parent.join("tool_paths.json");
    crate::fsutil::write_atomic(&path, text.as_bytes())
        .map_err(|error| format!("Could not write {}: {error}", path.display()))?;
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_destination(name: &str, file: &str) -> PathBuf {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("dep-test-{name}"));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create test folder");
        dir.join(file)
    }

    #[test]
    fn a_download_needs_a_checksum() {
        let digest = "a".repeat(64);
        assert_eq!(
            expected_sha256("new-tool.zip", Some(&digest)),
            Ok(digest.clone())
        );
        assert!(
            expected_sha256("new-tool.zip", None)
                .unwrap_err()
                .contains("no checksum")
        );
        assert!(expected_sha256("new-tool.zip", Some("abc")).is_err());
        // a line of downloads.sha256 wins over what the download page says
        let pinned = expected_sha256("flac-1.5.0-win.zip", Some(&digest)).unwrap();
        assert!(pinned.starts_with("53f1500f"));
    }

    #[test]
    fn tools_are_not_replaced_while_a_job_runs_or_twice_at_once() {
        let film = temp_destination("update-lock", "film.py");
        let film = film.to_str().unwrap();
        assert!(
            lock_tools(film, || Some("encode".to_string()))
                .unwrap_err()
                .contains("encode")
        );
        let held = lock_tools(film, || None).unwrap();
        assert!(
            lock_tools(film, || None)
                .unwrap_err()
                .contains("Another update")
        );
        drop(held);
        assert!(lock_tools(film, || None).is_ok());
    }

    #[test]
    fn pip_is_told_when_the_python_is_managed() {
        let python = temp_destination("managed", "python.exe");
        assert!(!pip_args(&python, "vsview").contains(&"--break-system-packages".to_string()));
        let lib = python.parent().unwrap().join("Lib");
        fs::create_dir_all(&lib).unwrap();
        fs::write(lib.join("EXTERNALLY-MANAGED"), "").unwrap();
        let args = pip_args(&python, "vsview==1");
        assert_eq!(
            args[args.len() - 2..],
            ["--break-system-packages", "vsview==1"]
        );
    }

    fn assert_runs(path: &Path, arg: &str) {
        let output = Command::new(path)
            .arg(arg)
            .output()
            .expect("run installed tool");
        assert!(
            output.status.success(),
            "{} failed: {}",
            path.display(),
            String::from_utf8_lossy(&output.stderr)
        );
        println!(
            "{} {} -> {}",
            path.display(),
            arg,
            String::from_utf8_lossy(&output.stdout)
                .lines()
                .next()
                .unwrap_or("")
        );
    }

    fn test_temp_root(name: &str) -> PathBuf {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("dep-test-work-{name}"));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create test temp root");
        dir
    }

    fn text(path: &Path) -> String {
        fs::read_to_string(path).unwrap_or_default()
    }

    #[test]
    fn an_update_keeps_the_old_files_and_undo_swaps_them() {
        let tool = temp_destination("swap", "tool.exe");
        let library = tool.with_file_name("lib.dll");
        let work = test_temp_root("swap");
        let (new_tool, new_library) = (work.join("a"), work.join("b"));
        for (path, value) in [
            (&tool, "old"),
            (&library, "old lib"),
            (&new_tool, "new"),
            (&new_library, "new lib"),
        ] {
            fs::write(path, value).unwrap();
        }
        let files = [(new_tool, tool.clone()), (new_library, library.clone())];
        let done = replace_files(&files).unwrap();
        assert_eq!(
            (text(&tool), text(&library)),
            ("new".to_string(), "new lib".to_string())
        );
        assert_eq!(text(&previous_path(&tool)), "old");
        restore_files(&[tool.clone(), library.clone()]).unwrap();
        assert_eq!(
            (text(&tool), text(&library)),
            ("old".to_string(), "old lib".to_string())
        );
        restore_files(&[tool.clone(), library.clone()]).unwrap();
        assert_eq!(text(&tool), "new");
        put_back(&done);
        assert_eq!(
            (text(&tool), text(&library)),
            ("old".to_string(), "old lib".to_string())
        );
        assert!(!previous_path(&tool).exists());
    }

    #[test]
    fn a_failed_file_puts_the_others_back() {
        let tool = temp_destination("half", "tool.exe");
        let work = test_temp_root("half");
        fs::write(&tool, "old").unwrap();
        fs::write(work.join("a"), "new").unwrap();
        let files = [
            (work.join("a"), tool.clone()),
            (work.join("missing"), tool.with_file_name("lib.dll")),
        ];
        assert!(replace_files(&files).is_err());
        assert_eq!(text(&tool), "old");
        assert!(!tool.with_file_name("lib.dll").exists());
    }

    #[test]
    fn undo_needs_an_earlier_version_of_a_tool() {
        let tool = temp_destination("none", "tool.exe");
        fs::write(&tool, "only").unwrap();
        assert!(restore_files(&[tool.clone()]).is_err());
        assert!(restore_files(&[tool.with_extension("txt")]).is_err());
        assert_eq!(text(&tool), "only");
    }

    /// A real download over an existing tool: checksum, start test, undo.
    #[test]
    #[ignore]
    fn updates_a_tool_and_goes_back() {
        let destination = temp_destination("update", "dovi_tool.exe");
        fs::write(&destination, "old").unwrap();
        let request = |sha256: &str, argument: &str| {
            ToolInstallRequest {
            id: "dovi_tool".to_string(),
            url: "https://github.com/quietvoid/dovi_tool/releases/download/2.3.4/dovi_tool-2.3.4-x86_64-pc-windows-msvc.zip".to_string(),
            asset_name: "dovi_tool.zip".to_string(),
            destination: destination.to_string_lossy().into_owned(),
            file_name: "dovi_tool.exe".to_string(),
            archive: true,
            path_suffix: None,
            extra_files: None,
            sha256: (!sha256.is_empty()).then(|| sha256.to_string()),
            test_args: Some(vec![argument.to_string()]),
        }
        };
        let work = test_temp_root("update");
        let damaged = install_blocking(request(&"0".repeat(64), "--version"), &work).unwrap_err();
        assert!(damaged.contains("checksum"), "{damaged}");
        assert_eq!(text(&destination), "old");
        let refused = install_blocking(request("", "--no-such-option"), &work).unwrap_err();
        assert!(refused.contains("put back"), "{refused}");
        assert_eq!(text(&destination), "old");
        install_blocking(request("", "--version"), &work).unwrap();
        assert_runs(&destination, "--version");
        restore_files(&[destination.clone()]).unwrap();
        assert_eq!(text(&destination), "old");
        let _ = fs::remove_dir_all(destination.parent().unwrap());
    }
    #[test]
    #[ignore]
    fn installs_zip_with_extra_file() {
        let destination = temp_destination("flac", "flac.exe");
        let request = ToolInstallRequest {
            id: "flac".to_string(),
            url: "https://github.com/xiph/flac/releases/download/1.5.0/flac-1.5.0-win.zip"
                .to_string(),
            asset_name: "flac-1.5.0-win.zip".to_string(),
            destination: destination.to_string_lossy().into_owned(),
            file_name: "flac.exe".to_string(),
            archive: true,
            path_suffix: Some("Win64/flac.exe".to_string()),
            extra_files: Some(vec![ToolInstallExtra {
                file_name: "libFLAC.dll".to_string(),
                path_suffix: Some("Win64/libFLAC.dll".to_string()),
                relative_destination: "libFLAC.dll".to_string(),
            }]),
            sha256: None,
            test_args: Some(vec!["--version".to_string()]),
        };
        println!(
            "{}",
            install_blocking(request, &test_temp_root("flac")).expect("install flac")
        );
        assert_runs(&destination, "--version");
        let _ = fs::remove_dir_all(destination.parent().unwrap());
    }

    #[test]
    #[ignore]
    fn installs_zip_executable() {
        let destination = temp_destination("dovi", "dovi_tool.exe");
        let request = ToolInstallRequest {
            id: "dovi_tool".to_string(),
            url: "https://github.com/quietvoid/dovi_tool/releases/download/2.3.4/dovi_tool-2.3.4-x86_64-pc-windows-msvc.zip".to_string(),
            asset_name: "dovi_tool-2.3.4-x86_64-pc-windows-msvc.zip".to_string(),
            destination: destination.to_string_lossy().into_owned(),
            file_name: "dovi_tool.exe".to_string(),
            archive: true,
            path_suffix: None,
            extra_files: None,
            sha256: None,
            test_args: None,
        };
        println!(
            "{}",
            install_blocking(request, &test_temp_root("dovi")).expect("install dovi_tool")
        );
        assert_runs(&destination, "--version");
        let _ = fs::remove_dir_all(destination.parent().unwrap());
    }

    #[test]
    #[ignore]
    fn installs_7z_executable() {
        let destination = temp_destination("x265", "x265.exe");
        let request = ToolInstallRequest {
            id: "x265".to_string(),
            url: "https://github.com/Patman86/x265-Mod-by-Patman/releases/download/4.3%2B22%2B73/x265-4.3%2B22%2B73-1e85ca6eb-.Mod-by-Patman.-x64-avx2-msvc19.51.7z".to_string(),
            asset_name: "x265-4.3+22+73-1e85ca6eb-.Mod-by-Patman.-x64-avx2-msvc19.51.7z".to_string(),
            destination: destination.to_string_lossy().into_owned(),
            file_name: "x265.exe".to_string(),
            archive: true,
            path_suffix: None,
            extra_files: None,
            sha256: None,
            test_args: None,
        };
        println!(
            "{}",
            install_blocking(request, &test_temp_root("x265")).expect("install x265")
        );
        assert_runs(&destination, "--version");
        let _ = fs::remove_dir_all(destination.parent().unwrap());
    }
}

#[tauri::command]
pub async fn update_pip_tool(
    python: String,
    package: String,
    config: Option<String>,
    version: Option<String>,
) -> Result<String, String> {
    if !cfg!(windows) {
        return Err(
            "Automatic tool updates are only available on Windows. Update tools with your package manager or Python environment."
                .to_string(),
        );
    }
    tauri::async_runtime::spawn_blocking(move || {
        let python = python.trim();
        if !Path::new(python).is_file() {
            return Err(format!("Python does not exist: {python}"));
        }
        let package = package.trim();
        if package != "vsview[recommended]" && package != "vapoursynth" {
            return Err("This package is not allowed for automatic pip updates.".to_string());
        }
        let wanted = match version
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            Some(value) if value.chars().all(|c| c.is_ascii_alphanumeric() || c == '.') => {
                format!("{package}=={value}")
            }
            Some(value) => return Err(format!("Not a version: {value}")),
            None => package.to_string(),
        };
        let mut command = Command::new(python);
        command
            .args(pip_args(Path::new(python), &wanted))
            .stdin(Stdio::null());
        let output = run_command(command, "pip")?;
        let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
        let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
        if !output.status.success() {
            let detail = if stderr.trim().is_empty() {
                stdout
            } else {
                stderr
            };
            let tail: String = detail
                .trim()
                .chars()
                .rev()
                .take(1500)
                .collect::<String>()
                .chars()
                .rev()
                .collect();
            return Err(format!("pip could not update {package}: {tail}"));
        }
        if config.as_deref() == Some("vapoursynth") {
            let mut command = Command::new(python);
            command
                .args(["-m", "vapoursynth", "config"])
                .stdin(Stdio::null());
            let config_output = run_command(command, "vapoursynth config")?;
            if !config_output.status.success() {
                let detail = String::from_utf8_lossy(&config_output.stderr).into_owned();
                return Err(format!(
                    "{package} was updated, but `vapoursynth config` failed: {}",
                    detail.trim()
                ));
            }
        }
        let combined = format!("{stdout}\n{stderr}");
        let lines: Vec<&str> = combined
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .collect();
        let start = lines.len().saturating_sub(12);
        let tail = lines[start..].join("\n");
        Ok(if tail.is_empty() {
            format!("{package} is up to date.")
        } else {
            tail
        })
    })
    .await
    .map_err(|error| error.to_string())?
}
