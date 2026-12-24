//! Desktop notifications for finished jobs.

use serde::Serialize;
use tauri::Emitter;
use tauri_plugin_notification::NotificationExt;

use crate::tray::show_main_window;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct NotificationClick {
    film_id: String,
    film_title: String,
    label: String,
    log_path: String,
    ok: bool,
}

#[tauri::command]
pub fn notify_job(
    app: tauri::AppHandle,
    title: String,
    body: String,
    film_id: String,
    film_title: String,
    label: String,
    log_path: String,
    ok: bool,
) -> Result<(), String> {
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .extra("filmId", film_id)
        .extra("filmTitle", film_title)
        .extra("label", label)
        .extra("logPath", log_path)
        .extra("ok", ok)
        .show()
        .map_err(|error| error.to_string())
}

/// A click opens the window on the film the notification is about.
pub fn listen_for_clicks(app: &tauri::App) -> std::io::Result<()> {
    let app_handle = app.handle().clone();
    app.notification()
        .on_action(move |performed| {
            if performed.action_id() != "tap" {
                return;
            }
            let Some(notification) = performed.notification() else {
                return;
            };
            let extra = notification.extra();
            let film_id = extra
                .get("filmId")
                .and_then(|value| value.as_str())
                .unwrap_or("")
                .to_string();
            if film_id.is_empty() {
                return;
            }
            let film_title = extra
                .get("filmTitle")
                .and_then(|value| value.as_str())
                .unwrap_or("")
                .to_string();
            let label = extra
                .get("label")
                .and_then(|value| value.as_str())
                .unwrap_or("")
                .to_string();
            let log_path = extra
                .get("logPath")
                .and_then(|value| value.as_str())
                .unwrap_or("")
                .to_string();
            let ok = extra
                .get("ok")
                .and_then(|value| value.as_bool())
                .unwrap_or(true);
            show_main_window(&app_handle);
            let _ = app_handle.emit(
                "notification-clicked",
                NotificationClick {
                    film_id,
                    film_title,
                    label,
                    log_path,
                    ok,
                },
            );
        })
        .map_err(|error| std::io::Error::other(error.to_string()))
}
