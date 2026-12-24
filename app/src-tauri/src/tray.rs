//! Tray icon, the main window, and the exit flow.
//!
//! The page decides how to exit: it knows about unsaved edits and active jobs.
//! If it does not answer an exit request, a native dialog takes over so the app
//! can still be closed.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

const ACK_TIMEOUT: Duration = Duration::from_secs(3);

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Exit requests sent to the page and the newest one it has confirmed.
#[derive(Default)]
pub struct ExitRequests {
    sent: AtomicU64,
    confirmed: AtomicU64,
    dialog_open: AtomicBool,
}

impl ExitRequests {
    fn begin(&self) -> u64 {
        self.sent.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn confirm(&self) {
        self.confirmed
            .store(self.sent.load(Ordering::SeqCst), Ordering::SeqCst);
    }

    /// True once per unanswered request, and only for the newest one.
    fn take_unanswered(&self, request: u64) -> bool {
        self.sent.load(Ordering::SeqCst) == request
            && self.confirmed.load(Ordering::SeqCst) < request
            && !self.dialog_open.swap(true, Ordering::SeqCst)
    }

    fn dialog_closed(&self) {
        self.dialog_open.store(false, Ordering::SeqCst);
    }
}

/// Asks the page to start its exit flow, with the native dialog as fallback.
pub fn request_exit(app: &AppHandle, event: &str) {
    let request = app.state::<ExitRequests>().begin();
    let _ = app.emit(event, ());
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(ACK_TIMEOUT);
        if app.state::<ExitRequests>().take_unanswered(request) {
            show_exit_dialog(&app);
        }
    });
}

fn show_exit_dialog(app: &AppHandle) {
    let handle = app.clone();
    app.dialog()
        .message(
            "The enKode window is not responding.\n\nRunning jobs continue in the background after enKode exits. Unsaved edits in the window are lost.",
        )
        .title("Exit enKode")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Exit and keep jobs running".to_string(),
            "Cancel".to_string(),
        ))
        .show(move |confirmed| {
            handle.state::<ExitRequests>().dialog_closed();
            if confirmed {
                handle.exit(0);
            }
        });
}

/// The page received the exit request and handles it.
#[tauri::command]
pub fn ack_tray_exit(requests: tauri::State<'_, ExitRequests>) {
    requests.confirm();
}

#[tauri::command]
pub fn quit_app(app: AppHandle) {
    app.exit(0);
}

pub fn setup_tray(app: &mut tauri::App) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Show enKode", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Exit enKode", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;
    let mut builder = TrayIconBuilder::new()
        .tooltip("enKode")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main_window(app),
            "quit" => {
                show_main_window(app);
                request_exit(app, "tray-exit-requested");
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_newest_unanswered_exit_request_opens_the_dialog_once() {
        let requests = ExitRequests::default();
        let first = requests.begin();
        let second = requests.begin();
        assert!(!requests.take_unanswered(first));
        assert!(requests.take_unanswered(second));
        assert!(!requests.take_unanswered(second));
        requests.dialog_closed();

        let third = requests.begin();
        requests.confirm();
        assert!(!requests.take_unanswered(third));
        let fourth = requests.begin();
        assert!(requests.take_unanswered(fourth));
    }
}
