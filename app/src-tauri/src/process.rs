//! Running helper programs, and pausing, resuming or stopping a job with its
//! children.
//!
//! A PID alone does not identify a process: Windows reuses them quickly. Every
//! operation here compares start times, both for the job itself and for each
//! child found under it.

use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use std::process::Command;
use sysinfo::{ProcessRefreshKind, System};

use crate::platform;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandResult {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

pub fn spawn_command(
    program: &str,
    args: &[String],
    cwd: Option<&Path>,
) -> Result<CommandResult, String> {
    let mut command = Command::new(program);
    command.args(args);
    if let Some(dir) = cwd {
        command.current_dir(dir);
    }
    platform::configure_hidden(&mut command);
    let output = command
        .output()
        .map_err(|error| format!("Could not start {program}: {error}"))?;
    Ok(CommandResult {
        code: output.status.code(),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
    })
}

/// curl with these lines as its config on standard input, so that a key in a URL or
/// a header does not show in the list of processes.
pub fn curl_with_config(args: &[String], config: &str) -> Result<CommandResult, String> {
    use std::io::Write;
    let program = platform::curl_program();
    let mut command = Command::new(program);
    command.args(["--config", "-"]).args(args);
    command
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    platform::configure_hidden(&mut command);
    let failed = |error: std::io::Error| format!("Could not run {program}: {error}");
    let mut child = command.spawn().map_err(failed)?;
    if let Some(mut input) = child.stdin.take() {
        input.write_all(config.as_bytes()).map_err(failed)?;
    }
    let output = child.wait_with_output().map_err(failed)?;
    Ok(CommandResult {
        code: output.status.code(),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
    })
}

/// One option of a curl config; quotes, backslashes and line ends cannot leave the value.
pub fn curl_option(name: &str, value: &str) -> String {
    let value: String = value
        .chars()
        .filter(|c| !c.is_control())
        .flat_map(|c| {
            if matches!(c, '"' | '\\') {
                vec!['\\', c]
            } else {
                vec![c]
            }
        })
        .collect();
    format!("{name} = \"{value}\"\n")
}

/// Runs disk or process work off the main thread, which also draws the window.
pub async fn blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedProcess {
    pub pid: u32,
    pub name: String,
    pub reason: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobControlResult {
    /// Processes now in the requested state, including those already in it.
    pub count: usize,
    pub skipped: Vec<SkippedProcess>,
}

#[derive(Clone, Debug)]
pub struct ProcessEntry {
    pub parent: Option<u32>,
    /// Unix seconds; 0 when the system does not let us read it.
    pub start: u64,
    pub name: String,
}

pub type Snapshot = HashMap<u32, ProcessEntry>;

fn snapshot() -> Snapshot {
    let mut system = System::new();
    system.refresh_processes_specifics(ProcessRefreshKind::new());
    system
        .processes()
        .iter()
        .map(|(pid, process)| {
            let entry = ProcessEntry {
                parent: process.parent().map(|parent| parent.as_u32()),
                start: process.start_time(),
                name: process.name().to_string(),
            };
            (pid.as_u32(), entry)
        })
        .collect()
}

/// Start time of a process this app has just started.
pub fn start_time_of(pid: u32) -> u64 {
    let pid = sysinfo::Pid::from_u32(pid);
    let mut system = System::new();
    system.refresh_process_specifics(pid, ProcessRefreshKind::new());
    system
        .process(pid)
        .map(|process| process.start_time())
        .unwrap_or(0)
}

/// Extends `known` (pid -> start time) with every descendant in the snapshot and
/// returns the new ones, parents before children. The parent PID recorded for a
/// process can belong to a newer, unrelated process by now, so a child must not
/// be older than its parent.
fn collect_descendants(
    snapshot: &Snapshot,
    known: &mut HashMap<u32, u64>,
    skipped: &mut Vec<SkippedProcess>,
) -> Vec<u32> {
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for (pid, entry) in snapshot {
        if let Some(parent) = entry.parent {
            children.entry(parent).or_default().push(*pid);
        }
    }
    let mut found = Vec::new();
    let mut pending: Vec<u32> = known.keys().copied().collect();
    while let Some(parent) = pending.pop() {
        let parent_start = known[&parent];
        for pid in children.get(&parent).into_iter().flatten() {
            if known.contains_key(pid) || *pid == std::process::id() {
                continue;
            }
            let entry = &snapshot[pid];
            let reason = if entry.start == 0 {
                Some("its start time could not be read")
            } else if entry.start < parent_start {
                Some("it is older than its recorded parent (reused PID)")
            } else {
                None
            };
            if let Some(reason) = reason {
                if !skipped.iter().any(|item| item.pid == *pid) {
                    skipped.push(SkippedProcess {
                        pid: *pid,
                        name: entry.name.clone(),
                        reason: reason.to_string(),
                    });
                }
                continue;
            }
            known.insert(*pid, entry.start);
            found.push(*pid);
            pending.push(*pid);
        }
    }
    found
}

fn same_start(left: f64, right: f64) -> bool {
    (left - right).abs() <= 1.0
}

/// Resolves the job's root process and returns its start time.
fn verify_root(snapshot: &Snapshot, pid: u32, started_at: Option<f64>) -> Result<u64, String> {
    if pid == 0 || pid == std::process::id() {
        return Err("Invalid job PID.".to_string());
    }
    let Some(entry) = snapshot.get(&pid) else {
        return Err(format!("The job process {pid} is no longer running."));
    };
    if let Some(expected) = started_at {
        if !same_start(entry.start as f64, expected) {
            return Err(format!(
                "PID_REUSED: process {pid} ({}) is not the job that was started; the job has already ended.",
                entry.name
            ));
        }
    }
    Ok(entry.start)
}

#[cfg(windows)]
pub use win::is_suspended;

#[cfg(not(windows))]
pub fn is_suspended(_pid: u32, _start: u64) -> bool {
    false
}

#[cfg(windows)]
pub fn pause_tree(pid: u32, started_at: Option<f64>) -> Result<JobControlResult, String> {
    let first = snapshot();
    let root_start = verify_root(&first, pid, started_at)?;
    let mut known = HashMap::from([(pid, root_start)]);
    let mut skipped = Vec::new();
    let mut targets = vec![pid];
    targets.extend(collect_descendants(&first, &mut known, &mut skipped));

    // Undone in full (when dropped) unless the whole tree could be paused.
    let mut paused = win::PausedThreads::default();
    let mut count = 0;
    // A process may start another one before it is suspended itself: look again
    // until nothing new shows up.
    for _ in 0..8 {
        for target in &targets {
            match win::open_verified(*target, known[target], win::CONTROL_ACCESS)? {
                Some(process) => {
                    win::suspend(&process, *target, &mut paused)?;
                    count += 1;
                }
                None if *target == pid => {
                    return Err(format!("The job process {pid} is no longer running."));
                }
                None => {}
            }
        }
        targets = collect_descendants(&snapshot(), &mut known, &mut skipped);
        if targets.is_empty() {
            paused.keep();
            return Ok(JobControlResult { count, skipped });
        }
    }
    Err("Could not pause the job: it keeps starting new processes.".to_string())
}

#[cfg(windows)]
pub fn resume_tree(pid: u32, started_at: Option<f64>) -> Result<JobControlResult, String> {
    let current = snapshot();
    let root_start = verify_root(&current, pid, started_at)?;
    let mut known = HashMap::from([(pid, root_start)]);
    let mut skipped = Vec::new();
    let mut targets = vec![pid];
    targets.extend(collect_descendants(&current, &mut known, &mut skipped));

    // Children first, so they are ready when their parent talks to them. One
    // failure must not leave the rest of the job paused.
    let mut count = 0;
    let mut failures = Vec::new();
    for target in targets.iter().rev() {
        let result =
            win::open_verified(*target, known[target], win::CONTROL_ACCESS).and_then(|process| {
                match process {
                    Some(process) => win::resume(&process, *target).map(|()| 1),
                    None => Ok(0),
                }
            });
        match result {
            Ok(changed) => count += changed,
            Err(error) => failures.push(error),
        }
    }
    if !failures.is_empty() {
        return Err(failures.join(" "));
    }
    if count == 0 {
        return Err(format!("The job process {pid} is no longer running."));
    }
    Ok(JobControlResult { count, skipped })
}

#[cfg(not(windows))]
pub fn pause_tree(_pid: u32, _started_at: Option<f64>) -> Result<JobControlResult, String> {
    Err("Pause and Resume are available on Windows only.".to_string())
}

#[cfg(not(windows))]
pub fn resume_tree(_pid: u32, _started_at: Option<f64>) -> Result<JobControlResult, String> {
    Err("Pause and Resume are available on Windows only.".to_string())
}

#[cfg(windows)]
pub fn stop_tree(pid: u32, started_at: Option<f64>) -> Result<JobControlResult, String> {
    let first = snapshot();
    let root_start = verify_root(&first, pid, started_at)?;
    let mut known = HashMap::from([(pid, root_start)]);
    let mut skipped = Vec::new();
    // The root goes first: film.py must not see its encoder fail and react to it
    // (retry, mark the film as failed, start the next queue item).
    let mut targets = vec![pid];
    targets.extend(collect_descendants(&first, &mut known, &mut skipped));

    // Open handles keep the PIDs of ended processes from being reused, so the
    // parent links stay valid while we look for processes started meanwhile.
    let mut stopped = Vec::new();
    let mut failures = Vec::new();
    for _ in 0..8 {
        for target in &targets {
            match win::open_verified(*target, known[target], win::STOP_ACCESS) {
                Ok(Some(process)) => match win::terminate(&process, *target) {
                    Ok(()) => stopped.push(process),
                    Err(error) => failures.push(error),
                },
                Ok(None) => {}
                Err(error) => failures.push(error),
            }
        }
        targets = collect_descendants(&snapshot(), &mut known, &mut skipped);
        if targets.is_empty() {
            break;
        }
    }
    win::wait_for_exit(&stopped, std::time::Duration::from_secs(2));
    if !failures.is_empty() {
        return Err(failures.join(" "));
    }
    Ok(JobControlResult {
        count: stopped.len(),
        skipped,
    })
}

#[cfg(unix)]
pub fn stop_tree(pid: u32, started_at: Option<f64>) -> Result<JobControlResult, String> {
    let current = snapshot();
    let root_start = verify_root(&current, pid, started_at)?;
    let mut known = HashMap::from([(pid, root_start)]);
    let mut skipped = Vec::new();
    let mut targets = vec![pid];
    targets.extend(collect_descendants(&current, &mut known, &mut skipped));

    // Leaves first: a killed parent would hand its children to init and hide
    // them from a second look at the tree.
    let mut count = 0;
    for target in targets.iter().rev() {
        let id = sysinfo::Pid::from_u32(*target);
        let mut system = System::new();
        system.refresh_process_specifics(id, ProcessRefreshKind::new());
        let same = system
            .process(id)
            .filter(|process| same_start(process.start_time() as f64, known[target] as f64));
        if same.is_some_and(|process| process.kill()) {
            count += 1;
        }
    }
    if count == 0 {
        return Err(format!("Could not stop process {pid}."));
    }
    Ok(JobControlResult { count, skipped })
}

#[cfg(not(any(windows, unix)))]
pub fn stop_tree(_pid: u32, _started_at: Option<f64>) -> Result<JobControlResult, String> {
    Err("Stopping jobs is not implemented on this platform.".to_string())
}

#[cfg(windows)]
#[path = "process_win.rs"]
mod win;

#[cfg(test)]
#[path = "process_tests.rs"]
mod tests;
