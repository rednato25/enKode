mod chapters;
mod deps;
mod engine;
mod films;
mod fsutil;
mod jobs;
mod net;
mod notify;
mod platform;
mod process;
mod retention;
mod setup;
mod sizes;
mod source_compare;
mod tools;
mod tray;
mod updater;
mod updater_install;
mod vsview;

use std::sync::Mutex;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// The release build ends at once on a panic, so what happened has to be written first.
fn log_panics() {
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        use std::io::Write;
        let seconds = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |time| time.as_secs());
        let folder = std::env::temp_dir().join("enkode");
        let _ = std::fs::create_dir_all(&folder);
        if let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(folder.join("crash.log"))
        {
            let _ = writeln!(
                file,
                "{seconds} enKode {}: {info}",
                env!("CARGO_PKG_VERSION")
            );
        }
        before(info);
    }));
}

pub fn run() {
    log_panics();
    tauri::Builder::default()
        // Must be the first plugin: a second launch ends here, before anything
        // else of it starts.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::show_main_window(app);
        }))
        .on_window_event(|window, event| {
            // On Windows, closing the window keeps the app in the tray. On
            // Linux tray support varies by desktop, so closing the main window
            // exits normally instead of hiding the only window with no
            // guaranteed way to bring it back.
            #[cfg(windows)]
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            // Linux desktops vary in AppIndicator/tray support. Route the main
            // window close through the same guarded exit flow as tray Exit:
            // enKode's frontend checks active jobs, prompts, and only then
            // quits. Cancel leaves this window open; no hidden-window trap.
            #[cfg(target_os = "linux")]
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    tray::request_exit(window.app_handle(), "window-close-requested");
                }
            }
            #[cfg(not(any(windows, target_os = "linux")))]
            {
                let _ = (window, event);
            }
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            notify::listen_for_clicks(app)?;
            tray::setup_tray(app)?;
            if let Ok(local_data) = app.path().app_local_data_dir() {
                retention::start(local_data);
            }
            Ok(())
        })
        .manage(Mutex::new(vsview::VsviewCache::default()))
        .manage(tray::ExitRequests::default())
        .manage(deps::ToolUpdateLock::default())
        .invoke_handler(tauri::generate_handler![
            tools::detect_environment,
            films::list_films,
            films::read_film_bundle,
            films::film_poll_stamps,
            films::film_poll_stamps_many,
            sizes::folder_sizes,
            films::read_image_data,
            notify::notify_job,
            engine::read_queue,
            films::read_tracker_files,
            films::write_tracker_file,
            films::write_film_description,
            vsview::scan_vsview_uploads,
            engine::add_slowpics_link,
            engine::add_proof_link,
            engine::film_state,
            engine::film_jobs,
            jobs::native_jobs,
            engine::film_mux_preflight,
            engine::film_audio_defaults,
            engine::film_query,
            engine::film_query_cancellable,
            engine::cancel_film_query,
            net::http_get_json,
            net::read_itsubdl_tmdb_key,
            net::read_local_tvdb_key,
            setup::setup_info,
            setup::start_setup,
            setup::read_setup_paths,
            tools::system_info,
            tools::probe_tools,
            tools::open_folder,
            vsview::open_vsview,
            vsview::vsview_load,
            source_compare::start_source_compare,
            source_compare::find_source_offset,
            engine::start_film_action,
            engine::read_action_log,
            engine::read_action_exit,
            chapters::read_chapter_files,
            chapters::write_chapter_files,
            chapters::extract_chapters_xml,
            jobs::stop_job,
            jobs::pause_job,
            jobs::resume_job,
            tray::quit_app,
            tray::ack_tray_exit,
            updater::check_app_update,
            updater::download_app_update,
            updater_install::install_app_update,
            deps::begin_tool_update,
            deps::end_tool_update,
            deps::install_tool_asset,
            deps::restore_tool_files,
            deps::write_tool_paths,
            deps::update_pip_tool
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
