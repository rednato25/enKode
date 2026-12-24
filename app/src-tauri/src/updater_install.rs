//! Installs a downloaded update with a helper script that outlives enKode.

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;
use tauri::AppHandle;

use crate::process::blocking;
use crate::updater::{CHECKSUM_ASSET, verify_checksum};

/// PowerShell also ends a single-quoted string at a typographic quote, so those
/// are doubled too.
fn powershell_quote(value: &str) -> String {
    let mut quoted = String::from("'");
    for character in value.chars() {
        if matches!(character, '\'' | '\u{2018}'..='\u{201b}') {
            quoted.push(character);
        }
        quoted.push(character);
    }
    quoted.push('\'');
    quoted
}

struct HelperScript<'a> {
    pid: u32,
    installer: &'a Path,
    sha256: &'a str,
    installed: &'a Path,
    current: &'a Path,
    ready: &'a Path,
    log: &'a Path,
}

/// The helper waits for enKode to close, checks the installer once more, runs it
/// and starts the app again. It keeps the installer open while it runs, so the
/// checked file cannot be swapped. .NET calls replace `Get-FileHash`, which
/// Windows PowerShell cannot always load when started from PowerShell 7.
fn helper_script(helper: &HelperScript) -> String {
    let quote = |path: &Path| powershell_quote(&path.to_string_lossy());
    format!(
        r#"$ErrorActionPreference = 'Stop'
$log = {log}
$installer = {installer}
$installed = {installed}
$current = {current}
function Write-Log($text) {{
  Add-Content -LiteralPath $log -Encoding UTF8 -Value "$(Get-Date -Format o) $text"
}}
Add-Content -LiteralPath {ready} -Value 'ready'
$app = $current
$stream = $null
try {{
  Wait-Process -Id {pid} -ErrorAction SilentlyContinue
  $stream = [IO.File]::Open($installer, 'Open', 'Read', 'Read')
  $sha = [Security.Cryptography.SHA256]::Create()
  $hash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant()
  if ($hash -ne '{sha256}') {{ throw 'the installer changed after it was verified' }}
  $process = Start-Process -FilePath $installer -ArgumentList '/S' -PassThru
  # Reading the handle now keeps the exit code available after the process ends.
  $null = $process.Handle
  $process.WaitForExit()
  if ($process.ExitCode -ne 0) {{ throw "the installer returned exit code $($process.ExitCode)" }}
  Write-Log 'installed update'
  if (Test-Path -LiteralPath $installed) {{ $app = $installed }}
}} catch {{
  Write-Log "update failed: $($_.Exception.Message)"
}} finally {{
  if ($stream) {{ $stream.Dispose() }}
}}
Start-Process -FilePath $app -ErrorAction SilentlyContinue
"#,
        log = quote(helper.log),
        ready = quote(helper.ready),
        pid = helper.pid,
        installer = quote(helper.installer),
        sha256 = helper.sha256,
        installed = quote(helper.installed),
        current = quote(helper.current),
    )
}

/// Windows PowerShell reads scripts without a byte order mark in the ANSI code
/// page, which breaks user names with other characters.
fn write_script(path: &Path, script: &str) -> std::io::Result<()> {
    fs::write(path, format!("\u{feff}{script}"))
}

#[tauri::command]
pub async fn install_app_update(app: AppHandle, installer_path: String) -> Result<(), String> {
    blocking(move || install_update(&app, &installer_path)).await
}

fn install_update(app: &AppHandle, installer_path: &str) -> Result<(), String> {
    if !cfg!(windows) {
        return Err(
            "Automatic update installation is only available on Windows. Download the latest release manually."
                .to_string(),
        );
    }
    let installer = PathBuf::from(installer_path);
    if !installer.is_file() {
        return Err("The downloaded installer is missing.".to_string());
    }
    let extension = installer
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default();
    if !extension.eq_ignore_ascii_case("exe") {
        return Err("The update installer is not an executable file.".to_string());
    }
    let asset_name = installer
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let sha256 = verify_checksum(
        &installer,
        &installer.with_file_name(CHECKSUM_ASSET),
        &asset_name,
    )?;
    let current_exe =
        env::current_exe().map_err(|error| format!("Could not locate enKode: {error}"))?;
    let installed_exe = env::var_os("LOCALAPPDATA")
        .map(|value| PathBuf::from(value).join("enKode").join("enkode.exe"));
    let script_path = env::temp_dir().join(format!("enkode-update-{}.ps1", std::process::id()));
    let ready_path =
        env::temp_dir().join(format!("enkode-update-ready-{}.txt", std::process::id()));
    let _ = fs::remove_file(&ready_path);
    let log_path = env::temp_dir().join("enkode-update.log");
    let script = helper_script(&HelperScript {
        pid: std::process::id(),
        installer: &installer,
        sha256: &sha256,
        installed: installed_exe.as_deref().unwrap_or(&current_exe),
        current: &current_exe,
        ready: &ready_path,
        log: &log_path,
    });
    write_script(&script_path, &script)
        .map_err(|error| format!("Could not prepare the updater: {error}"))?;
    let mut command = Command::new("powershell.exe");
    command
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-WindowStyle",
            "Hidden",
            "-File",
        ])
        .arg(&script_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    crate::platform::configure_background_child(&mut command);
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not start the updater helper: {error}"))?;
    let mut helper_ready = false;
    for _ in 0..100 {
        if ready_path.is_file() {
            helper_ready = true;
            break;
        }
        if matches!(child.try_wait(), Ok(Some(_))) {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    if !helper_ready {
        let _ = child.kill();
        let _ = child.wait();
        return Err("The updater helper did not start, so enKode was not closed.".to_string());
    }
    app.exit(0);
    Ok(())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::fsutil::test_dir;
    use crate::updater::sha256_of;

    /// Runs the real helper script. The stand-in "installer" is a system tool that
    /// ignores `/S`, or rejects it with a non-zero exit code.
    fn run_helper(label: &str, tool: &str, sha256: Option<&str>) -> String {
        let dir = test_dir(&format!("updater-İ-O’Brien's-{label}"));
        let system = PathBuf::from(env::var_os("SystemRoot").unwrap()).join("System32");
        let installer = dir.join("setup.exe");
        fs::copy(system.join(tool), &installer).unwrap();
        let hash = sha256_of(&installer).unwrap();
        let log = dir.join("update.log");
        let ready = dir.join("ready.txt");
        // Starts, does nothing without arguments and shows no window.
        let relaunch = system.join("rundll32.exe");
        let script = helper_script(&HelperScript {
            // Windows PIDs are multiples of four, so this one never exists.
            pid: 3,
            installer: &installer,
            sha256: sha256.unwrap_or(&hash),
            installed: &relaunch,
            current: &relaunch,
            ready: &ready,
            log: &log,
        });
        let path = dir.join("helper.ps1");
        write_script(&path, &script).unwrap();
        assert!(fs::read(&path).unwrap().starts_with(&[0xEF, 0xBB, 0xBF]));
        let mut command = Command::new("powershell.exe");
        command
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
            .arg(&path);
        crate::platform::configure_hidden(&mut command);
        let output = command.output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(ready.is_file());
        let text = fs::read_to_string(&log).unwrap();
        let _ = fs::remove_dir_all(dir);
        text
    }

    #[test]
    fn helper_reports_success_only_for_exit_code_zero() {
        let text = run_helper("ok", "rundll32.exe", None);
        assert!(text.contains("installed update"), "{text}");
        assert!(!text.contains("update failed"), "{text}");
    }

    #[test]
    fn helper_reports_the_installer_exit_code() {
        let text = run_helper("fail", "where.exe", None);
        assert!(
            text.contains("update failed: the installer returned exit code"),
            "{text}"
        );
        assert!(!text.contains("installed update"), "{text}");
    }

    #[test]
    fn helper_refuses_an_installer_that_changed() {
        let text = run_helper("hash", "rundll32.exe", Some("00"));
        assert!(text.contains("the installer changed"), "{text}");
        assert!(!text.contains("installed update"), "{text}");
    }
}
