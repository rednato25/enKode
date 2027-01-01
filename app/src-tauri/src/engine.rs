//! Calls to film.py: short queries, and actions that run in the background and
//! outlive the app.

use serde::Serialize;
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{LazyLock, Mutex};
use tauri::Manager;

use crate::fsutil::{read_action_tail, read_optional, read_tail, write_atomic};
use crate::platform;
use crate::process::{self, CommandResult, blocking, spawn_command};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MuxPreflightInfo {
    check: CommandResult,
    disk_free: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionStart {
    pid: u32,
    /// Unix seconds.
    started_at: u64,
    log_path: String,
    exit_path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueInfo {
    txt: Option<String>,
    log_tail: Option<String>,
    paused: bool,
}

#[tauri::command]
pub async fn read_queue(work_dir: String) -> Result<QueueInfo, String> {
    blocking(move || {
        let work = PathBuf::from(work_dir);
        Ok(QueueInfo {
            txt: read_optional(&work.join("queue.txt")),
            log_tail: read_tail(&work.join("queue.log"), 80),
            paused: work.join("queue.pause").is_file(),
        })
    })
    .await
}

#[tauri::command]
pub async fn add_slowpics_link(
    python: String,
    film_py: String,
    film_dir: String,
    url: String,
) -> Result<(), String> {
    blocking(move || {
        let args = vec![
            film_py,
            "link-add".to_string(),
            "--dir".to_string(),
            film_dir,
            url,
        ];
        let result = spawn_command(&python, &args, None)?;
        if result.code == Some(0) {
            Ok(())
        } else {
            Err((result.stderr + &result.stdout)
                .trim()
                .chars()
                .take(500)
                .collect())
        }
    })
    .await
}

#[tauri::command]
pub async fn add_proof_link(
    python: String,
    film_py: String,
    film_dir: String,
    url: String,
    kind: String,
) -> Result<(), String> {
    blocking(move || {
        let args = vec![
            film_py,
            "proof-add".to_string(),
            "--dir".to_string(),
            film_dir,
            kind,
            url,
        ];
        let result = spawn_command(&python, &args, None)?;
        if result.code == Some(0) {
            Ok(())
        } else {
            Err((result.stderr + &result.stdout)
                .trim()
                .chars()
                .take(500)
                .collect())
        }
    })
    .await
}

#[tauri::command]
pub async fn film_state(
    python: String,
    film_py: String,
    film_dir: Option<String>,
    no_jobs: Option<bool>,
) -> Result<CommandResult, String> {
    blocking(move || {
        let mut args = vec![film_py, "state".to_string(), "--json".to_string()];
        if let Some(dir) = film_dir {
            args.push("--dir".to_string());
            args.push(dir);
        }
        if no_jobs.unwrap_or(false) {
            args.push("--no-jobs".to_string());
        }
        spawn_command(&python, &args, None)
    })
    .await
}

#[tauri::command]
pub async fn film_jobs(python: String, film_py: String) -> Result<CommandResult, String> {
    blocking(move || {
        spawn_command(
            &python,
            &[film_py, "jobs".to_string(), "--json".to_string()],
            None,
        )
    })
    .await
}

#[tauri::command]
pub async fn film_mux_preflight(
    python: String,
    film_py: String,
    film_dir: String,
) -> Result<MuxPreflightInfo, String> {
    blocking(move || {
        let disk_free = platform::disk_free_bytes(Path::new(&film_dir));
        let args = vec![film_py, "check".to_string(), "--dir".to_string(), film_dir];
        let check = spawn_command(&python, &args, None)?;
        Ok(MuxPreflightInfo { check, disk_free })
    })
    .await
}

#[tauri::command]
pub async fn film_audio_defaults(
    python: String,
    film_py: String,
    set_json: Option<String>,
) -> Result<CommandResult, String> {
    blocking(move || {
        let mut args = vec![film_py, "audio-defaults".to_string()];
        if let Some(payload) = set_json {
            args.push("--set-json".to_string());
            args.push(payload);
        }
        args.push("--json".to_string());
        spawn_command(&python, &args, None)
    })
    .await
}

/// Engine commands the UI may run and wait for. They finish in seconds; long
/// work goes through `start_film_action`.
const QUERY_COMMANDS: [&str; 13] = [
    "cleanup",
    "compare-frames",
    "copy-settings",
    "describe",
    "history",
    "queue",
    "queue-space",
    "set",
    "subs-brief",
    "subs-check",
    "subs-fix",
    "suggest-names",
    "tool-check",
];
/// Queue edits and listing only: starting the runner is a background action.
const QUERY_QUEUE_ACTIONS: [&str; 3] = ["list", "retry", "dismiss"];
/// Replaced by `@<temp file>` holding the payload (JSON too long for argv).
const PAYLOAD_ARG: &str = "@payload";

/// Processes started by `film_query_cancellable`, by the task id the UI chose.
/// The id stays until the worker has collected the output, so a late Stop can
/// still find the process, while a reused PID is rejected by its start time.
#[derive(Clone, Copy)]
struct RunningQuery {
    pid: u32,
    started_at: u64,
}

static RUNNING_QUERIES: LazyLock<Mutex<HashMap<String, RunningQuery>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn queries() -> std::sync::MutexGuard<'static, HashMap<String, RunningQuery>> {
    RUNNING_QUERIES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn check_query(args: &[String]) -> Result<(), String> {
    let command = args.first().map(String::as_str).unwrap_or_default();
    if !QUERY_COMMANDS.contains(&command) {
        return Err(format!("film.py {command} cannot run as a query."));
    }
    if command == "queue" {
        let action = args.get(1).map(String::as_str).unwrap_or_default();
        if !QUERY_QUEUE_ACTIONS.contains(&action) {
            return Err(format!("film.py queue {action} cannot run as a query."));
        }
        if action == "retry" && !args.iter().any(|arg| arg == "--no-start") {
            return Err("queue retry needs --no-start here.".to_string());
        }
    }
    Ok(())
}

/// Runs a short engine command and returns its output. `payload` is passed as
/// a temporary UTF-8 file wherever `args` holds `@payload`.
#[tauri::command]
pub async fn film_query(
    python: String,
    film_py: String,
    args: Vec<String>,
    payload: Option<String>,
) -> Result<CommandResult, String> {
    blocking(move || {
        check_query(&args)?;
        let file = match payload {
            Some(text) => {
                let stamp = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|elapsed| elapsed.as_nanos())
                    .unwrap_or(0);
                let path = std::env::temp_dir()
                    .join(format!("enkode-query-{}-{stamp}.json", std::process::id()));
                fs::write(&path, text).map_err(|error| error.to_string())?;
                Some(path)
            }
            None => None,
        };
        let mut full = vec![film_py];
        full.extend(args.into_iter().map(|arg| match &file {
            Some(path) if arg == PAYLOAD_ARG => format!("@{}", path.display()),
            _ => arg,
        }));
        let result = spawn_command(&python, &full, None);
        if let Some(path) = file {
            let _ = fs::remove_file(path);
        }
        result
    })
    .await
}

/// Run a whitelisted query and collect its output, with its process registered
/// so `cancel_film_query` can stop it while the UI keeps working elsewhere.
fn run_cancellable(program: &str, args: &[String], task_id: &str) -> Result<CommandResult, String> {
    if task_id.trim().is_empty() {
        return Err("A cancellable query needs a task id.".to_string());
    }
    if queries().contains_key(task_id) {
        return Err(format!(
            "A query with task id {task_id} is already running."
        ));
    }
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    platform::configure_hidden(&mut command);
    let child = command
        .spawn()
        .map_err(|error| format!("Could not start {program}: {error}"))?;
    let pid = child.id();
    let started_at = process::start_time_of(pid);
    queries().insert(task_id.to_string(), RunningQuery { pid, started_at });
    let output = child.wait_with_output();
    queries().remove(task_id);
    let output = output.map_err(|error| format!("Could not wait for {program}: {error}"))?;
    Ok(CommandResult {
        code: output.status.code(),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
    })
}

/// `film_query` for commands that can take minutes, such as `subs-check`.
#[tauri::command]
pub async fn film_query_cancellable(
    python: String,
    film_py: String,
    args: Vec<String>,
    task_id: String,
) -> Result<CommandResult, String> {
    blocking(move || {
        check_query(&args)?;
        let mut command = vec![film_py];
        command.extend(args);
        run_cancellable(&python, &command, &task_id)
    })
    .await
}

/// Stop a query started by `film_query_cancellable` with its children.
/// False means it had already ended or the task id is unknown.
#[tauri::command]
pub async fn cancel_film_query(task_id: String) -> Result<bool, String> {
    blocking(move || {
        let target = queries().get(&task_id).copied();
        let Some(target) = target else {
            return Ok(false);
        };
        let started_at = (target.started_at > 0).then_some(target.started_at as f64);
        match process::stop_tree(target.pid, started_at) {
            Ok(_) => {
                queries().remove(&task_id);
                Ok(true)
            }
            Err(error)
                if error.contains("no longer running")
                    || error.contains("Could not stop process") =>
            {
                queries().remove(&task_id);
                Ok(false)
            }
            Err(error) => Err(format!("Could not stop the running query: {error}")),
        }
    })
    .await
}

/// Runs a command in the background, with its output in `logs/<id>.log` and its
/// exit code in `logs/<id>.exit`.
pub fn start_logged(
    app: &tauri::AppHandle,
    action_id: &str,
    mut command: Command,
    what: &str,
) -> Result<ActionStart, String> {
    let local = app
        .path()
        .app_local_data_dir()
        .map_err(|error| format!("Could not determine the application folder: {error}"))?;
    let log_dir = local.join("logs");
    fs::create_dir_all(&log_dir).map_err(|error| error.to_string())?;
    let safe_id: String = action_id
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
                character
            } else {
                '_'
            }
        })
        .collect();
    let safe_id = if safe_id.is_empty() {
        "action".to_string()
    } else {
        safe_id
    };
    let log_path = log_dir.join(format!("{safe_id}.log"));
    let exit_path = log_dir.join(format!("{safe_id}.exit"));
    // A marker left by an earlier action with the same name would look like
    // this action had already ended.
    let _ = fs::remove_file(&exit_path);

    let stdout = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&log_path)
        .map_err(|error| format!("Could not open the log: {error}"))?;
    let stderr = stdout
        .try_clone()
        .map_err(|error| format!("Could not redirect stderr: {error}"))?;

    command
        .stdin(Stdio::null())
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::from(stderr));
    platform::configure_background_child(&mut command);

    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not start {what}: {error}"))?;
    let pid = child.id();
    let started_at = process::start_time_of(pid);
    let exit_path_for_thread = exit_path.clone();
    std::thread::spawn(move || {
        let value = match child.wait() {
            Ok(status) => status
                .code()
                .map(|code| code.to_string())
                .unwrap_or_else(|| "signal".to_string()),
            Err(error) => format!("error: {error}"),
        };
        let _ = write_atomic(&exit_path_for_thread, format!("{value}\n").as_bytes());
    });

    Ok(ActionStart {
        started_at,
        pid,
        log_path: log_path.to_string_lossy().into_owned(),
        exit_path: exit_path.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
pub async fn start_film_action(
    app: tauri::AppHandle,
    action_id: String,
    python: String,
    film_py: String,
    film_dir: String,
    args: Vec<String>,
) -> Result<ActionStart, String> {
    blocking(move || {
        let python_path = PathBuf::from(&python);
        let film_path = PathBuf::from(&film_py);
        let dir = PathBuf::from(&film_dir);
        if !python_path.is_file() {
            return Err(format!("Python does not exist: {python}"));
        }
        if !film_path.is_file() {
            return Err(format!("film.py does not exist: {film_py}"));
        }
        if !dir.is_dir() {
            return Err(format!("The film folder does not exist: {film_dir}"));
        }

        let mut command = Command::new(&python_path);
        command
            .arg(&film_path)
            .args(&args)
            .current_dir(&dir)
            .env("PYTHONUNBUFFERED", "1");
        start_logged(&app, &action_id, command, "film.py")
    })
    .await
}

#[tauri::command]
pub async fn read_action_log(path: String, lines: Option<usize>) -> Result<Option<String>, String> {
    blocking(move || {
        let log = PathBuf::from(&path);
        if !log.is_file() {
            return Ok(None);
        }
        if let Some(lines) = lines {
            return Ok(read_action_tail(&log, lines.clamp(1, 2000)));
        }
        let size = log.metadata().map(|metadata| metadata.len()).unwrap_or(0);
        if size > 8 * 1024 * 1024 {
            return Err(format!(
                "The log is {:.1} MB; open it directly from the folder.",
                size as f64 / (1024.0 * 1024.0)
            ));
        }
        fs::read_to_string(&log)
            .map(Some)
            .map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub async fn read_action_exit(path: String) -> Result<Option<String>, String> {
    blocking(move || {
        if !Path::new(&path).is_file() {
            return Ok(None);
        }
        fs::read_to_string(&path)
            .map(|text| Some(text.trim().to_string()))
            .map_err(|error| error.to_string())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queries_are_limited_to_short_commands() {
        let args = |line: &str| line.split(' ').map(str::to_string).collect::<Vec<_>>();
        for line in [
            "describe --json",
            "suggest-names --json a.mkv",
            "queue list --json",
            "queue retry x --no-start",
            "copy-settings --json",
            "cleanup --json",
            "subs-check --json",
            "subs-fix 1 --json",
            "subs-brief 1 --json",
            "tool-check deew --json",
        ] {
            assert!(check_query(&args(line)).is_ok(), "{line}");
        }
        for line in [
            "encode",
            "queue run",
            "queue add x",
            "queue retry x",
            "mux",
            "deploy",
            "",
        ] {
            assert!(check_query(&args(line)).is_err(), "{line}");
        }
    }

    #[test]
    fn cancelling_unknown_query_is_false() {
        let result = tauri::async_runtime::block_on(cancel_film_query("missing-query".to_string()))
            .expect("cancel unknown query");
        assert!(!result);
    }

    #[test]
    fn cancelling_a_query_stops_its_process_and_clears_the_task() {
        #[cfg(windows)]
        let (program, args) = (
            "cmd.exe".to_string(),
            vec!["/c".to_string(), "ping -n 60 127.0.0.1 & rem".to_string()],
        );
        #[cfg(not(windows))]
        let (program, args) = (
            "sh".to_string(),
            vec!["-c".to_string(), "sleep 60 & wait".to_string()],
        );
        let task_id = "cancel-query-test".to_string();
        let worker_task = task_id.clone();
        let worker = std::thread::spawn(move || run_cancellable(&program, &args, &worker_task));
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !queries().contains_key(&task_id) {
            assert!(
                std::time::Instant::now() < deadline,
                "the query did not register"
            );
            assert!(
                !worker.is_finished(),
                "the query ended before it could be cancelled"
            );
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let stopped = tauri::async_runtime::block_on(cancel_film_query(task_id.clone()))
            .expect("cancel running query");
        assert!(stopped);
        let result = worker.join().expect("query worker").expect("query result");
        assert_ne!(result.code, Some(0));
        assert!(!queries().contains_key(&task_id));
    }
}
