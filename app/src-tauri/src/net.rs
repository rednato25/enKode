//! Metadata requests and the API keys other tools already store.

use std::fs;
use std::path::Path;

use crate::platform;
use crate::process::{blocking, spawn_command};

#[tauri::command]
pub async fn http_get_json(url: String) -> Result<String, String> {
    if !url.starts_with("https://api.themoviedb.org/")
        && !url.starts_with("https://api.github.com/")
        && !url.starts_with("https://pypi.org/")
        && !url.starts_with("https://codeberg.org/api/v1/repos/")
    {
        return Err("URL host is not allowed for API requests.".to_string());
    }
    blocking(move || {
        let args = vec![
            "-sS".to_string(),
            "-L".to_string(),
            "--fail-with-body".to_string(),
            "--max-time".to_string(),
            "30".to_string(),
            "-H".to_string(),
            "Accept: application/json".to_string(),
            url,
        ];
        let result = spawn_command(platform::curl_program(), &args, None)?;
        if result.code == Some(0) {
            Ok(result.stdout)
        } else {
            let detail = (result.stderr + &result.stdout)
                .trim()
                .chars()
                .take(600)
                .collect::<String>();
            Err(format!(
                "HTTP request failed (code {:?}): {detail}",
                result.code
            ))
        }
    })
    .await
}

#[tauri::command]
pub async fn read_itsubdl_tmdb_key() -> Result<Option<String>, String> {
    blocking(move || {
        let Some(path) = platform::itsubdl_config_candidates()
            .into_iter()
            .find(|candidate| candidate.is_file())
        else {
            return Ok(None);
        };
        let text = fs::read_to_string(&path)
            .map_err(|error| format!("Could not read itsubdl config: {error}"))?;
        let mut in_tmdb = false;
        for line in text.lines() {
            let trimmed = line.trim();
            if trimmed.starts_with('[') {
                in_tmdb = trimmed == "[tmdb]";
                continue;
            }
            if !in_tmdb || !trimmed.starts_with("api_key") {
                continue;
            }
            let Some((_, value)) = trimmed.split_once('=') else {
                continue;
            };
            let value = value.trim().trim_matches('"').trim_matches('\'');
            if !value.is_empty() {
                return Ok(Some(value.to_string()));
            }
        }
        Ok(None)
    })
    .await
}

#[tauri::command]
pub async fn read_local_tvdb_key() -> Result<Option<String>, String> {
    blocking(move || {
        let Some(local) = platform::local_data_dir() else {
            return Ok(None);
        };
        let path = Path::new(&local).join("enKode").join("tvdb-api-key.txt");
        if !path.is_file() {
            return Ok(None);
        }
        let text = fs::read_to_string(&path)
            .map_err(|error| format!("Could not read the local TVDB key: {error}"))?;
        let key = text.trim_start_matches('\u{feff}').trim().to_string();
        Ok(if key.is_empty() { None } else { Some(key) })
    })
    .await
}
