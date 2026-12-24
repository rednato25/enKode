//! First setup on Windows, and an engine of the same version as the app.
//!
//! The installer brings `setup/`: the engine and `setup.ps1` (from `windows/`).

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::Manager;

use crate::engine::{ActionStart, start_logged};
use crate::process::blocking;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupInfo {
    /// The version of the engine in this installation of the app; None in a
    /// build without it (Linux, development).
    bundled: Option<String>,
    /// The version of a tools folder made by the setup; None for a Git checkout.
    installed: Option<String>,
    /// Where a new installation goes unless the user chooses.
    suggested: String,
}

fn package_version(tools: &Path) -> Option<String> {
    let text = fs::read_to_string(tools.join("enkode-package.json")).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    Some(value.get("version")?.as_str()?.to_string())
}

/// The version of the engine the setup may replace. A Git checkout has its own
/// history and is updated with Git, so it never counts.
fn managed_version(tools: &Path) -> Option<String> {
    if tools.as_os_str().is_empty() || tools.join(".git").exists() {
        return None;
    }
    package_version(tools)
}

fn setup_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    let directory = app.path().resource_dir().ok()?.join("setup");
    (cfg!(windows) && directory.join("setup.ps1").is_file()).then_some(directory)
}

#[tauri::command]
pub async fn setup_info(app: tauri::AppHandle, tools_dir: String) -> Result<SetupInfo, String> {
    blocking(move || {
        let suggested = dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("C:\\"))
            .join("enKode");
        Ok(SetupInfo {
            bundled: setup_dir(&app).and_then(|path| package_version(&path.join("tools"))),
            installed: managed_version(Path::new(tools_dir.trim())),
            suggested: suggested.to_string_lossy().into_owned(),
        })
    })
    .await
}

/// Starts `setup.ps1` for the folder `base`. With `engine_only` it replaces only
/// the engine of an installation it made before.
#[tauri::command]
pub async fn start_setup(
    app: tauri::AppHandle,
    base: String,
    group: String,
    dee: String,
    engine_only: bool,
) -> Result<ActionStart, String> {
    blocking(move || {
        let directory =
            setup_dir(&app).ok_or("This build of enKode has no setup in it.".to_string())?;
        let base = PathBuf::from(base.trim());
        if !base.is_absolute() {
            return Err("Choose a full folder path, for example D:\\enKode.".to_string());
        }
        let tools = base.join("tools");
        if engine_only && managed_version(&tools).is_none() {
            return Err("This engine was not installed by enKode.".to_string());
        }
        if tools.join(".git").exists() {
            return Err(format!(
                "{} is a Git checkout; choose another folder.",
                tools.display()
            ));
        }
        // \\?\ paths are not understood by Windows PowerShell.
        let script = directory.join("setup.ps1").to_string_lossy().into_owned();
        let script = script.strip_prefix(r"\\?\").unwrap_or(&script).to_string();
        let mut command = Command::new("powershell.exe");
        command
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", &script])
            .arg("-Base")
            .arg(&base);
        for (name, value) in [("-Group", group.trim()), ("-Dee", dee.trim())] {
            if !value.is_empty() && !engine_only {
                command.arg(name).arg(value);
            }
        }
        if engine_only {
            command.arg("-EngineOnly");
        }
        // Set by PowerShell 7 for its own modules, which the old one cannot load.
        command.env_remove("PSModulePath");
        start_logged(
            &app,
            if engine_only { "setup-engine" } else { "setup" },
            command,
            "the setup",
        )
    })
    .await
}

/// `tool_paths.json` as the setup wrote it.
#[tauri::command]
pub async fn read_setup_paths(base: String) -> Result<String, String> {
    blocking(move || {
        let path = Path::new(base.trim()).join("tools").join("tool_paths.json");
        fs::read_to_string(&path)
            .map_err(|error| format!("Could not read {}: {error}", path.display()))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_engine_made_by_the_setup_is_replaced() {
        let root = std::env::temp_dir().join(format!("enkode-setup-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        assert_eq!(managed_version(&root), None);
        assert_eq!(managed_version(Path::new("")), None);
        fs::write(root.join("enkode-package.json"), r#"{"version": "0.9.8"}"#).unwrap();
        assert_eq!(managed_version(&root).as_deref(), Some("0.9.8"));
        // `.git` is a file in a worktree and a folder in a clone.
        fs::write(root.join(".git"), "gitdir: x").unwrap();
        assert_eq!(managed_version(&root), None);
        fs::remove_dir_all(&root).unwrap();
    }
}
