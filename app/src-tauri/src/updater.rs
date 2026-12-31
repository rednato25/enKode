use crate::process::{curl_option, curl_with_config};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::cmp::Ordering;
use std::env;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use std::process::Command;
use tauri::AppHandle;

const REPOSITORY: &str = "rednato25/enKode";
const RELEASE_API: &str = "https://api.github.com/repos/rednato25/enKode/releases/latest";
pub const CHECKSUM_ASSET: &str = "SHA256SUMS.txt";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInfo {
    current_version: String,
    latest_version: Option<String>,
    update_available: bool,
    release_url: Option<String>,
    release_tag: Option<String>,
    asset_name: Option<String>,
    asset_size: Option<u64>,
    published_at: Option<String>,
    notes: Option<String>,
    source: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateDownload {
    path: String,
    version: String,
    asset_name: String,
}

struct ReleaseData {
    value: serde_json::Value,
    source: &'static str,
}

#[derive(Clone)]
struct AssetInfo {
    name: String,
    size: Option<u64>,
    /// Public download page of the asset.
    url: Option<String>,
    /// REST address of the asset, the one that works for private repositories.
    api_url: Option<String>,
}

fn run_command(program: &str, args: &[String]) -> Result<(Option<i32>, String, String), String> {
    let mut command = Command::new(program);
    command.args(args);
    crate::platform::configure_hidden(&mut command);
    let output = command
        .output()
        .map_err(|error| format!("Could not start {program}: {error}"))?;
    Ok((
        output.status.code(),
        String::from_utf8_lossy(&output.stdout).into_owned(),
        String::from_utf8_lossy(&output.stderr).into_owned(),
    ))
}

fn github_token() -> Option<String> {
    env::var("GITHUB_TOKEN")
        .ok()
        .map(|token| token.trim().to_string())
        .filter(|token| !token.is_empty())
}

/// Address and headers for curl's standard input: a token on the command line could
/// be read by every program that lists processes.
fn curl_request(url: &str, headers: &[String]) -> String {
    headers
        .iter()
        .map(|header| curl_option("header", header))
        .chain([curl_option("url", url)])
        .collect()
}

fn parse_release(text: &str) -> Result<serde_json::Value, String> {
    let value: serde_json::Value = serde_json::from_str(text)
        .map_err(|error| format!("GitHub returned invalid release data: {error}"))?;
    if value.get("tag_name").and_then(|tag| tag.as_str()).is_none() {
        let detail = value
            .get("message")
            .and_then(|message| message.as_str())
            .unwrap_or("the release response has no tag");
        return Err(format!("No GitHub release is available: {detail}."));
    }
    Ok(value)
}

fn fetch_release() -> Result<ReleaseData, String> {
    let args = ["-sS", "-L", "--fail-with-body", "--max-time", "20"].map(str::to_string);
    let mut headers = vec!["Accept: application/vnd.github+json".to_string()];
    headers.extend(github_token().map(|token| format!("Authorization: Bearer {token}")));
    let result = curl_with_config(&args, &curl_request(RELEASE_API, &headers))?;
    let (code, stdout, stderr) = (result.code, result.stdout, result.stderr);
    let mut public_error = String::new();
    if code == Some(0) {
        if let Ok(value) = parse_release(&stdout) {
            return Ok(ReleaseData {
                value,
                source: "curl",
            });
        }
    } else {
        public_error = (stderr + &stdout).trim().chars().take(180).collect();
    }

    let args = vec![
        "api".to_string(),
        format!("repos/{REPOSITORY}/releases/latest"),
    ];
    let public_part = if public_error.is_empty() {
        "public API unavailable".to_string()
    } else {
        format!("public API: {public_error}")
    };
    let (code, stdout, stderr) = match run_command("gh", &args) {
        Ok(result) => result,
        Err(error) => {
            return Err(format!(
                "Could not check releases for {REPOSITORY}. The repository is private or GitHub access is unavailable ({public_part}; GitHub CLI: {error}). Install and sign in to GitHub CLI, or use a public repository."
            ));
        }
    };
    if code == Some(0) {
        if let Ok(value) = parse_release(&stdout) {
            return Ok(ReleaseData {
                value,
                source: "gh",
            });
        }
    }
    let gh_error = (stderr + &stdout)
        .trim()
        .chars()
        .take(220)
        .collect::<String>();
    Err(format!(
        "Could not check releases for {REPOSITORY}. The repository is private or GitHub access is unavailable ({public_part}; GitHub CLI: {gh_error}). Install and sign in to GitHub CLI, or use a public repository."
    ))
}

fn version_string(release: &serde_json::Value) -> Option<String> {
    let tag = release.get("tag_name")?.as_str()?.trim();
    if tag.is_empty() {
        None
    } else {
        Some(tag.trim_start_matches(['v', 'V']).to_string())
    }
}

/// Splits `v1.2.0-rc.1+build` into its numbers and its prerelease part.
fn version_parts(value: &str) -> (Vec<u64>, &str) {
    let value = value.trim().trim_start_matches(['v', 'V']);
    let value = value.split('+').next().unwrap_or("");
    let (core, prerelease) = value.split_once('-').unwrap_or((value, ""));
    let mut numbers: Vec<u64> = core
        .split('.')
        .map(|part| part.parse().unwrap_or(0))
        .collect();
    while numbers.last() == Some(&0) {
        numbers.pop();
    }
    (numbers, prerelease)
}

/// Prerelease order from the semver rules: numbers compare as numbers and sort
/// before words, and a longer list wins when the rest is equal.
fn compare_prerelease(left: &str, right: &str) -> Ordering {
    match (left.is_empty(), right.is_empty()) {
        (true, true) => return Ordering::Equal,
        (true, false) => return Ordering::Greater,
        (false, true) => return Ordering::Less,
        (false, false) => {}
    }
    let mut left = left.split('.');
    let mut right = right.split('.');
    loop {
        let order = match (left.next(), right.next()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(a), Some(b)) => match (a.parse::<u64>(), b.parse::<u64>()) {
                (Ok(a), Ok(b)) => a.cmp(&b),
                (Ok(_), Err(_)) => Ordering::Less,
                (Err(_), Ok(_)) => Ordering::Greater,
                (Err(_), Err(_)) => a.cmp(b),
            },
        };
        if order != Ordering::Equal {
            return order;
        }
    }
}

fn is_newer(latest: &str, current: &str) -> bool {
    let (latest, latest_prerelease) = version_parts(latest);
    let (current, current_prerelease) = version_parts(current);
    latest
        .cmp(&current)
        .then_with(|| compare_prerelease(latest_prerelease, current_prerelease))
        == Ordering::Greater
}

fn assets_from_release(release: &serde_json::Value) -> Vec<AssetInfo> {
    release
        .get("assets")
        .and_then(|assets| assets.as_array())
        .map(|assets| {
            assets
                .iter()
                .filter_map(|asset| {
                    let name = asset.get("name")?.as_str()?.to_string();
                    let size = asset.get("size").and_then(|value| value.as_u64());
                    let text = |key: &str| {
                        asset
                            .get(key)
                            .and_then(|value| value.as_str())
                            .map(ToString::to_string)
                    };
                    Some(AssetInfo {
                        name,
                        size,
                        url: text("browser_download_url"),
                        api_url: text("url"),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn find_update_asset(assets: &[AssetInfo], version: &str) -> Option<AssetInfo> {
    let expected = format!("enKode_{version}_x64-setup.exe");
    assets
        .iter()
        .find(|asset| asset.name == expected)
        .or_else(|| {
            assets.iter().find(|asset| {
                asset.name.starts_with("enKode_") && asset.name.ends_with("_x64-setup.exe")
            })
        })
        .cloned()
}

fn find_named_asset(assets: &[AssetInfo], name: &str) -> Option<AssetInfo> {
    assets.iter().find(|asset| asset.name == name).cloned()
}

/// Address and headers for one asset. The public address ignores tokens, so a
/// private repository needs the API address, which returns the file itself only
/// when asked for binary data.
fn asset_request(asset: &AssetInfo, token: Option<&str>) -> Option<(String, Vec<String>)> {
    if let (Some(token), Some(api_url)) = (token, asset.api_url.as_ref()) {
        let headers = vec![
            "Accept: application/octet-stream".to_string(),
            format!("Authorization: Bearer {token}"),
        ];
        return Some((api_url.clone(), headers));
    }
    Some((asset.url.clone()?, Vec::new()))
}

fn download_asset(asset: &AssetInfo, destination: &Path) -> Result<(), String> {
    let (url, headers) = asset_request(asset, github_token().as_deref())
        .ok_or_else(|| format!("The release asset {} has no download URL.", asset.name))?;
    let args = ["-sS", "-L", "--fail-with-body", "--max-time", "600", "-o"]
        .map(str::to_string)
        .into_iter()
        .chain([destination.to_string_lossy().into_owned()])
        .collect::<Vec<_>>();
    // curl drops the Authorization header when GitHub redirects to its storage.
    let result = curl_with_config(&args, &curl_request(&url, &headers))?;
    let (code, stdout, stderr) = (result.code, result.stdout, result.stderr);
    if code == Some(0) {
        Ok(())
    } else {
        let detail = (stderr + &stdout)
            .trim()
            .chars()
            .take(240)
            .collect::<String>();
        Err(format!("Could not download the update: {detail}"))
    }
}

fn download_with_gh(tag: &str, assets: &[String], directory: &Path) -> Result<(), String> {
    let mut args = vec![
        "release".to_string(),
        "download".to_string(),
        tag.to_string(),
        "--repo".to_string(),
        REPOSITORY.to_string(),
        "--dir".to_string(),
        directory.to_string_lossy().into_owned(),
        "--clobber".to_string(),
    ];
    for asset in assets {
        args.push("--pattern".to_string());
        args.push(asset.clone());
    }
    let (code, stdout, stderr) = run_command("gh", &args)?;
    if code == Some(0) {
        Ok(())
    } else {
        let detail = (stderr + &stdout)
            .trim()
            .chars()
            .take(240)
            .collect::<String>();
        Err(format!(
            "Could not download the GitHub release asset: {detail}"
        ))
    }
}

pub fn sha256_of(path: &Path) -> Result<String, String> {
    let mut file =
        File::open(path).map_err(|error| format!("Could not read {}: {error}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| format!("Could not hash {}: {error}", path.display()))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    let digest = hasher.finalize();
    Ok(digest.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Returns the verified hash.
pub fn verify_checksum(file: &Path, checksums: &Path, asset_name: &str) -> Result<String, String> {
    let text = fs::read_to_string(checksums)
        .map_err(|error| format!("Could not read {CHECKSUM_ASSET}: {error}"))?;
    let expected = text.lines().find_map(|line| {
        let mut fields = line.split_whitespace();
        let hash = fields.next()?;
        let name = fields.next()?.trim_start_matches('*');
        if name == asset_name {
            Some(hash.to_ascii_lowercase())
        } else {
            None
        }
    });
    let Some(expected) = expected else {
        return Err(format!("{CHECKSUM_ASSET} has no entry for {asset_name}."));
    };
    let actual = sha256_of(file)?;
    if actual != expected {
        return Err(format!(
            "Checksum mismatch for {asset_name}. The update was not installed."
        ));
    }
    Ok(actual)
}

fn require_update(
    app: &AppHandle,
) -> Result<(String, ReleaseData, Vec<AssetInfo>, AssetInfo), String> {
    if !cfg!(windows) {
        return Err(
            "Automatic update installation is only available on Windows. Download the latest release manually."
                .to_string(),
        );
    }
    let current = app.package_info().version.to_string();
    let release = fetch_release()?;
    let Some(latest) = version_string(&release.value) else {
        return Err("The latest GitHub release has no version tag.".to_string());
    };
    if !is_newer(&latest, &current) {
        return Err(format!("enKode {current} is already up to date."));
    }
    let assets = assets_from_release(&release.value);
    let Some(asset) = find_update_asset(&assets, &latest) else {
        return Err(format!(
            "Release {latest} has no NSIS installer asset (enKode_{latest}_x64-setup.exe)."
        ));
    };
    Ok((latest, release, assets, asset))
}

#[tauri::command]
pub async fn check_app_update(app: AppHandle) -> Result<AppUpdateInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let current = app.package_info().version.to_string();
        let release = fetch_release()?;
        let latest = version_string(&release.value);
        let assets = assets_from_release(&release.value);
        let asset = latest
            .as_deref()
            .and_then(|version| find_update_asset(&assets, version));
        let update_available = latest
            .as_deref()
            .map(|version| is_newer(version, &current))
            .unwrap_or(false);
        Ok(AppUpdateInfo {
            current_version: current,
            latest_version: latest,
            update_available,
            release_url: release
                .value
                .get("html_url")
                .and_then(|value| value.as_str())
                .map(ToString::to_string),
            release_tag: release
                .value
                .get("tag_name")
                .and_then(|value| value.as_str())
                .map(ToString::to_string),
            asset_name: asset.as_ref().map(|asset| asset.name.clone()),
            asset_size: asset.as_ref().and_then(|asset| asset.size),
            published_at: release
                .value
                .get("published_at")
                .and_then(|value| value.as_str())
                .map(ToString::to_string),
            notes: release
                .value
                .get("body")
                .and_then(|value| value.as_str())
                .map(|body| body.chars().take(1500).collect()),
            source: Some(release.source.to_string()),
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn download_app_update(app: AppHandle) -> Result<AppUpdateDownload, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (version, release, assets, asset) = require_update(&app)?;
        let checksum_asset = find_named_asset(&assets, CHECKSUM_ASSET)
            .ok_or_else(|| format!("Release {version} has no {CHECKSUM_ASSET} asset."))?;
        let directory = env::temp_dir().join(format!("enKode-update-{version}"));
        if directory.exists() {
            fs::remove_dir_all(&directory).map_err(|error| {
                format!("Could not clear the previous update download: {error}")
            })?;
        }
        fs::create_dir_all(&directory)
            .map_err(|error| format!("Could not create the update folder: {error}"))?;
        let installer_path = directory.join(&asset.name);
        let checksum_path = directory.join(CHECKSUM_ASSET);
        match release.source {
            "gh" => {
                let tag = release
                    .value
                    .get("tag_name")
                    .and_then(|value| value.as_str())
                    .ok_or_else(|| "The GitHub release has no tag.".to_string())?;
                download_with_gh(
                    tag,
                    &[asset.name.clone(), CHECKSUM_ASSET.to_string()],
                    &directory,
                )?;
            }
            _ => {
                download_asset(&asset, &installer_path)?;
                download_asset(&checksum_asset, &checksum_path)?;
            }
        }
        if !installer_path.is_file() || !checksum_path.is_file() {
            return Err("The downloaded update files are incomplete.".to_string());
        }
        verify_checksum(&installer_path, &checksum_path, &asset.name)?;
        Ok(AppUpdateDownload {
            path: installer_path.to_string_lossy().into_owned(),
            version,
            asset_name: asset.name.clone(),
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
#[path = "updater_tests.rs"]
mod tests;
