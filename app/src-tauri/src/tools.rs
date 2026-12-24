//! Default paths, tool probes and opening folders.

use serde::Serialize;
use std::fs;
use std::path::PathBuf;
use std::time::UNIX_EPOCH;
use tauri_plugin_opener::OpenerExt;

use crate::platform;
use crate::process::{blocking, spawn_command};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentInfo {
    work_dir: String,
    tools_dir: String,
    film_py: String,
    python: String,
    vsview: String,
    platform: String,
    work_exists: bool,
    film_py_exists: bool,
    python_exists: bool,
    vsview_exists: bool,
}

fn default_environment() -> EnvironmentInfo {
    // Portable first run: explicit ENKODE_* paths, or the current folder when
    // it is an unpacked engine checkout. Never bake an author's drive into the
    // installed application. Settings persists the user's chosen paths.
    let tools_dir = platform::default_tools_dir();
    let work_dir = platform::default_work_dir(&tools_dir);
    let film_py = platform::environment_path("ENKODE_FILM_PY").unwrap_or_else(|| {
        if tools_dir.as_os_str().is_empty() {
            PathBuf::new()
        } else {
            tools_dir.join("film.py")
        }
    });
    let python = platform::default_python();
    let vsview = platform::default_vsview();

    EnvironmentInfo {
        work_dir: work_dir.to_string_lossy().into_owned(),
        tools_dir: tools_dir.to_string_lossy().into_owned(),
        film_py: film_py.to_string_lossy().into_owned(),
        python: python.to_string_lossy().into_owned(),
        vsview: vsview.to_string_lossy().into_owned(),
        platform: platform::name().to_string(),
        work_exists: !work_dir.as_os_str().is_empty() && work_dir.is_dir(),
        film_py_exists: !film_py.as_os_str().is_empty() && film_py.is_file(),
        python_exists: python.is_file(),
        vsview_exists: vsview.is_file(),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemInfo {
    os: String,
    cpu: String,
    memory_gb: u64,
    /// The last three are only there so that a report can leave them out.
    home: String,
    user: String,
    host: String,
}

/// For a problem report.
#[tauri::command]
pub async fn system_info() -> Result<SystemInfo, String> {
    blocking(|| {
        use sysinfo::{CpuRefreshKind, MemoryRefreshKind, RefreshKind, System};
        let system = System::new_with_specifics(
            RefreshKind::new()
                .with_cpu(CpuRefreshKind::new())
                .with_memory(MemoryRefreshKind::everything()),
        );
        let home = dirs::home_dir().ok_or("The home folder is unknown.")?;
        let text = |value: Option<String>| value.unwrap_or_default().trim().to_string();
        Ok(SystemInfo {
            os: format!(
                "{} ({})",
                text(System::long_os_version()),
                text(System::kernel_version())
            ),
            cpu: system
                .cpus()
                .first()
                .map(|cpu| cpu.brand().trim().to_string())
                .unwrap_or_default(),
            memory_gb: (system.total_memory() as f64 / 1024f64.powi(3)).round() as u64,
            user: home
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default(),
            home: home.to_string_lossy().into_owned(),
            host: text(System::host_name()),
        })
    })
    .await
}

#[tauri::command]
pub async fn detect_environment() -> Result<EnvironmentInfo, String> {
    blocking(move || Ok(default_environment())).await
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeRequest {
    id: String,
    path: String,
    #[serde(default)]
    args: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    id: String,
    path: String,
    exists: bool,
    is_file: bool,
    is_dir: bool,
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

#[tauri::command]
pub async fn probe_tools(probes: Vec<ProbeRequest>) -> Result<Vec<ProbeResult>, String> {
    blocking(move || Ok(run_probes(probes))).await
}

fn run_probes(probes: Vec<ProbeRequest>) -> Vec<ProbeResult> {
    // Some tools drop files such as `log<PID>.txt` in their working folder,
    // which would otherwise be the one enKode was started from.
    let scratch = probe_scratch_dir();
    let mut results = Vec::with_capacity(probes.len());
    for probe in probes {
        let path = PathBuf::from(&probe.path);
        let exists = path.exists();
        let is_file = path.is_file();
        let is_dir = path.is_dir();
        let mut code = None;
        let mut stdout = String::new();
        let mut stderr = String::new();
        if is_file && !probe.args.is_empty() {
            // A relative path would be looked up in the scratch folder.
            let program = std::path::absolute(&path).unwrap_or(path);
            match spawn_command(&program.to_string_lossy(), &probe.args, Some(&scratch)) {
                Ok(result) => {
                    code = result.code;
                    stdout = result.stdout.chars().take(4000).collect();
                    stderr = result.stderr.chars().take(4000).collect();
                }
                Err(error) => stderr = error,
            }
        }
        results.push(ProbeResult {
            id: probe.id,
            path: probe.path,
            exists,
            is_file,
            is_dir,
            code,
            stdout,
            stderr,
        });
    }
    if scratch != std::env::temp_dir() {
        let _ = fs::remove_dir_all(&scratch);
    }
    results
}

/// A new folder inside the temp folder, or the temp folder itself.
fn probe_scratch_dir() -> PathBuf {
    let temp = std::env::temp_dir();
    let stamp = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let scratch = temp.join(format!("enkode-probe-{}-{stamp}", std::process::id()));
    match fs::create_dir(&scratch) {
        Ok(()) => scratch,
        Err(_) => temp,
    }
}

#[tauri::command]
pub async fn open_folder(app: tauri::AppHandle, path: String) -> Result<(), String> {
    blocking(move || {
        let dir = PathBuf::from(&path);
        if !dir.exists() {
            return Err(format!("Path does not exist: {path}"));
        }
        // Use the official opener plugin on every desktop: Explorer on Windows,
        // the desktop's default file manager (xdg-open) on Linux.
        app.opener()
            .open_path(dir.to_string_lossy().into_owned(), None::<&str>)
            .map_err(|error| format!("Could not open the folder: {error}"))
    })
    .await
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn probes_run_in_a_scratch_folder_that_is_removed() {
        let shell = PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join("System32")
            .join("cmd.exe");
        let results = run_probes(vec![ProbeRequest {
            id: "cmd".to_string(),
            path: shell.to_string_lossy().into_owned(),
            args: ["/c", "echo x> log1.txt & cd"].map(str::to_string).to_vec(),
        }]);
        assert_eq!(results[0].code, Some(0));
        let folder = PathBuf::from(results[0].stdout.trim());
        assert!(
            folder
                .file_name()
                .is_some_and(|name| name.to_string_lossy().starts_with("enkode-probe-")),
            "{folder:?}"
        );
        assert!(!folder.exists());
    }
}
