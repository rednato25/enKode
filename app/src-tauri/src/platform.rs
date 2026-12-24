//! OS-specific runtime details for enKode.
//!
//! Keep path defaults, process flags, directory locations and desktop
//! integrations here instead of spreading `cfg` branches across commands.
//! Platform-neutral code should call this module.

#[cfg(any(not(windows), test))]
use std::ffi::OsStr;
#[cfg(any(not(windows), test))]
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

pub fn name() -> &'static str {
    std::env::consts::OS
}

fn home_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

pub fn local_data_dir() -> Option<PathBuf> {
    dirs::data_local_dir()
}

/// A non-empty path from an environment variable such as `ENKODE_TOOLS_DIR`.
pub fn environment_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

/// `ENKODE_TOOLS_DIR`, or the current folder when it is an engine checkout.
/// Windows stays empty otherwise so the first run asks for Settings.
pub fn default_tools_dir() -> PathBuf {
    let checkout = std::env::current_dir()
        .ok()
        .filter(|path| path.join("film.py").is_file());
    environment_path("ENKODE_TOOLS_DIR")
        .or(checkout)
        .unwrap_or_else(|| {
            if cfg!(windows) {
                PathBuf::new()
            } else {
                home_dir().join("enKode").join("tools")
            }
        })
}

/// `ENKODE_WORK_DIR`, or a `_work` folder next to the tools folder.
pub fn default_work_dir(tools_dir: &Path) -> PathBuf {
    environment_path("ENKODE_WORK_DIR")
        .or_else(|| {
            tools_dir
                .parent()
                .map(|parent| parent.join("_work"))
                .filter(|candidate| candidate.is_dir())
        })
        .unwrap_or_else(|| {
            if cfg!(windows) {
                PathBuf::new()
            } else {
                home_dir().join("enKode").join("work")
            }
        })
}

/// The newest 64-bit Python 3 of the Python install manager (`pythoncore-3.14-64`).
#[cfg(any(windows, test))]
fn newest_python(folder: &Path) -> Option<PathBuf> {
    let mut found: Vec<(u32, PathBuf)> = std::fs::read_dir(folder)
        .ok()?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let minor = name.strip_prefix("pythoncore-3.")?.strip_suffix("-64")?;
            Some((minor.parse().ok()?, entry.path().join("python.exe")))
        })
        .filter(|(_, path)| path.is_file())
        .collect();
    found.sort();
    found.pop().map(|(_, path)| path)
}

pub fn default_python() -> PathBuf {
    if let Some(path) = environment_path("ENKODE_PYTHON") {
        return path;
    }
    #[cfg(windows)]
    {
        let local = local_data_dir().unwrap_or_else(|| home_dir().join("AppData").join("Local"));
        newest_python(&local.join("Python")).unwrap_or_else(|| PathBuf::from("python"))
    }
    #[cfg(not(windows))]
    {
        // install.sh makes a Python of its own, with VapourSynth in it.
        let own = default_tools_dir().join("venv").join("bin").join("python");
        Some(own)
            .filter(|path| is_executable_file(path))
            .or_else(|| find_in_path("python3"))
            .or_else(|| find_in_path("python"))
            .unwrap_or_else(|| PathBuf::from("python3"))
    }
}

pub fn default_vsview() -> PathBuf {
    if let Some(path) = environment_path("ENKODE_VSVIEW") {
        return path;
    }
    #[cfg(windows)]
    {
        // pip puts it next to the Python it belongs to.
        default_python()
            .parent()
            .map(|directory| directory.join("Scripts").join("vsview.exe"))
            .unwrap_or_else(|| PathBuf::from("vsview.exe"))
    }
    #[cfg(not(windows))]
    {
        // The Python package installs `vsview`; the standalone Linux archive
        // installs `~/.local/bin/VSView` (capitalised) via its install script.
        let own = default_tools_dir().join("venv").join("bin").join("vsview");
        if is_executable_file(&own) {
            return own;
        }
        if let Some(found) = find_in_path("vsview") {
            return found;
        }
        let home = home_dir();
        for candidate in [
            home.join(".local").join("bin").join("VSView"),
            home.join(".local").join("bin").join("vsview"),
        ] {
            if candidate.is_file() {
                return candidate;
            }
        }
        PathBuf::from("vsview")
    }
}

#[cfg(any(not(windows), test))]
fn is_executable_file(path: &Path) -> bool {
    let Ok(metadata) = fs::metadata(path) else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

#[cfg(any(not(windows), test))]
fn find_in_path_in(name: &str, path_var: &OsStr) -> Option<PathBuf> {
    std::env::split_paths(path_var)
        .map(|directory| directory.join(name))
        .find(|candidate| is_executable_file(candidate))
}

#[cfg(not(windows))]
pub fn find_in_path(name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    find_in_path_in(name, &path_var)
}

/// Native executable file name (`mkvextract` or `mkvextract.exe`).
pub fn executable(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

pub fn curl_program() -> &'static str {
    if cfg!(windows) { "curl.exe" } else { "curl" }
}

pub fn tar_program() -> &'static str {
    if cfg!(windows) { "tar.exe" } else { "tar" }
}

/// VSView uses `platformdirs.user_log_path("vsview", appauthor=False)`.
/// Keep this aligned with VSView's documented locations.
pub fn vsview_log_dirs() -> Vec<PathBuf> {
    #[cfg(windows)]
    {
        local_data_dir()
            .map(|directory| vec![directory.join("vsview").join("Logs")])
            .unwrap_or_default()
    }
    #[cfg(target_os = "macos")]
    {
        vec![home_dir().join("Library").join("Logs").join("vsview")]
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        // Linux: user_log_path => $XDG_STATE_HOME/vsview/log, normally
        // ~/.local/state/vsview/log.
        let state = dirs::state_dir().unwrap_or_else(|| home_dir().join(".local").join("state"));
        vec![state.join("vsview").join("log")]
    }
    #[cfg(not(any(windows, unix)))]
    {
        Vec::new()
    }
}

/// Possible locations of the itsubdl config. Windows keeps its legacy layout;
/// Linux uses the freedesktop config directory first and falls back to the
/// legacy path for shared/copied profiles.
pub fn itsubdl_config_candidates() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    #[cfg(not(windows))]
    if let Some(config) = dirs::config_dir() {
        candidates.push(config.join("itsubdl").join("config.toml"));
    }
    if let Some(local) = local_data_dir() {
        candidates.push(local.join(".itsubdl").join(".itsubdl").join("config.toml"));
    }
    candidates
}

/// Hides the console window on Windows; a no-op elsewhere.
pub fn configure_hidden(command: &mut Command) {
    #[cfg(windows)]
    {
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        let _ = command;
    }
}

/// Film actions need their own process group so the whole job can be stopped.
pub fn configure_background_child(command: &mut Command) {
    #[cfg(windows)]
    {
        command.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = command;
    }
}

/// GUI helpers (VSView) must outlive the command call and stay independent
/// from enKode's controlling terminal/process group on Unix. On Windows
/// vsview.exe is a console program: a detached one opens a black window for its
/// Python, so it gets a console that is not shown.
pub fn configure_detached_gui(command: &mut Command) {
    #[cfg(windows)]
    {
        command.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = command;
    }
}

#[cfg(windows)]
pub fn disk_free_bytes(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut available = 0u64;
    let mut total = 0u64;
    let mut total_free = 0u64;
    let ok =
        unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut available, &mut total, &mut total_free) };
    if ok != 0 { Some(available) } else { None }
}

#[cfg(unix)]
pub fn disk_free_bytes(path: &Path) -> Option<u64> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let path = CString::new(path.as_os_str().as_bytes()).ok()?;
    // SAFETY: `path` is a valid NUL-terminated string and `stats` is writable.
    let mut stats: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(path.as_ptr(), &mut stats) } != 0 {
        return None;
    }
    // statvfs queries the filesystem containing the path directly, including
    // tmpfs and network mounts that sysinfo's disk enumeration may omit.
    let block_size = if stats.f_frsize > 0 {
        stats.f_frsize as u64
    } else {
        stats.f_bsize as u64
    };
    Some((stats.f_bavail as u64).saturating_mul(block_size))
}

#[cfg(not(any(windows, unix)))]
pub fn disk_free_bytes(_path: &Path) -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("unit-test-tmp")
            .join(format!("platform-{label}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_executable(path: &Path) {
        fs::write(path, b"#!/bin/sh\nexit 0\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    #[test]
    fn find_in_path_in_returns_the_first_executable_match() {
        let first = temp_dir("path-first");
        let second = temp_dir("path-second");
        let name = if cfg!(windows) {
            "python.exe"
        } else {
            "python3"
        };
        make_executable(&first.join(name));
        make_executable(&second.join(name));
        let path_var = std::env::join_paths([&first, &second]).unwrap();
        assert_eq!(find_in_path_in(name, &path_var), Some(first.join(name)));
        fs::remove_file(first.join(name)).unwrap();
        assert_eq!(find_in_path_in(name, &path_var), Some(second.join(name)));
        let _ = fs::remove_dir_all(&first);
        let _ = fs::remove_dir_all(&second);
    }

    #[test]
    fn platform_defaults_use_the_native_layout() {
        #[cfg(windows)]
        {
            // No author-local drive: an unrelated parent folder has no `_work`.
            assert_eq!(default_work_dir(Path::new("")), PathBuf::new());
            assert_eq!(name(), "windows");
        }
        #[cfg(target_os = "linux")]
        {
            let tools = default_tools_dir();
            let work = default_work_dir(&tools);
            assert!(work.ends_with("enKode/work"));
            assert!(tools.ends_with("enKode/tools"));
            assert_eq!(name(), "linux");
            assert!(
                vsview_log_dirs()
                    .iter()
                    .any(|dir| dir.ends_with("vsview/log"))
            );
        }
    }

    #[test]
    fn existing_directory_reports_free_space() {
        let directory = temp_dir("disk");
        assert!(disk_free_bytes(&directory).is_some());
        let _ = fs::remove_dir_all(&directory);
    }
}
