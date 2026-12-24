use super::*;
use std::process::{Child, Stdio};
use std::time::{Duration, Instant};

fn entry(parent: Option<u32>, start: u64, name: &str) -> ProcessEntry {
    ProcessEntry {
        parent,
        start,
        name: name.to_string(),
    }
}

#[test]
fn descendants_must_not_be_older_than_their_parent() {
    let processes: Snapshot = HashMap::from([
        (900_010, entry(None, 100, "python.exe")),
        (900_011, entry(Some(900_010), 100, "vspipe.exe")),
        (900_012, entry(Some(900_011), 105, "x265.exe")),
        // Its real parent had PID 900010 before the job reused it.
        (900_013, entry(Some(900_010), 50, "explorer.exe")),
        (900_014, entry(Some(900_013), 200, "browser.exe")),
        (900_015, entry(Some(900_010), 0, "protected.exe")),
        (900_016, entry(Some(1), 300, "other.exe")),
    ]);
    let mut known = HashMap::from([(900_010, 100)]);
    let mut skipped = Vec::new();
    let found = collect_descendants(&processes, &mut known, &mut skipped);
    assert_eq!(found, [900_011, 900_012]);
    let mut pids: Vec<u32> = skipped.iter().map(|item| item.pid).collect();
    pids.sort();
    assert_eq!(pids, [900_013, 900_015]);
    // A second look reports neither the same children nor the same skips again.
    assert!(collect_descendants(&processes, &mut known, &mut skipped).is_empty());
    assert_eq!(skipped.len(), 2);
}

#[test]
fn root_check_rejects_missing_own_and_reused_pids() {
    let processes: Snapshot = HashMap::from([(900_010, entry(None, 100, "python.exe"))]);
    assert!(verify_root(&processes, 0, None).is_err());
    assert!(verify_root(&processes, std::process::id(), None).is_err());
    assert!(verify_root(&processes, 900_011, None).is_err());
    assert_eq!(verify_root(&processes, 900_010, None), Ok(100));
    assert_eq!(verify_root(&processes, 900_010, Some(101.0)), Ok(100));
    let error = verify_root(&processes, 900_010, Some(102.0)).unwrap_err();
    assert!(error.starts_with("PID_REUSED"), "{error}");
}

/// A shell with one long-running child, killed again if a test fails half-way.
struct TestTree {
    root: Child,
    start: f64,
}

impl TestTree {
    fn spawn() -> Self {
        #[cfg(windows)]
        let mut command = {
            let mut command = Command::new("cmd.exe");
            command.args(["/c", "ping -n 60 127.0.0.1 & rem"]);
            command
        };
        #[cfg(not(windows))]
        let mut command = {
            let mut command = Command::new("sh");
            command.args(["-c", "sleep 60 & wait"]);
            command
        };
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        platform::configure_background_child(&mut command);
        let root = command.spawn().unwrap();
        let start = start_time_of(root.id()) as f64;
        assert!(start > 0.0);
        let tree = Self { root, start };
        let deadline = Instant::now() + Duration::from_secs(10);
        while tree.worker().is_none() {
            assert!(Instant::now() < deadline, "the test child did not start");
            std::thread::sleep(Duration::from_millis(25));
        }
        tree
    }

    fn worker(&self) -> Option<(u32, u64)> {
        snapshot()
            .into_iter()
            .find(|(_, entry)| {
                entry.parent == Some(self.root.id())
                    && (entry.name.eq_ignore_ascii_case("ping.exe") || entry.name == "sleep")
            })
            .map(|(pid, entry)| (pid, entry.start))
    }
}

impl Drop for TestTree {
    fn drop(&mut self) {
        let _ = stop_tree(self.root.id(), Some(self.start));
        let _ = self.root.kill();
        let _ = self.root.wait();
    }
}

#[test]
fn stop_ends_the_root_and_its_child_but_not_a_reused_pid() {
    let mut tree = TestTree::spawn();
    let (worker, worker_start) = tree.worker().unwrap();
    let error = stop_tree(tree.root.id(), Some(tree.start - 60.0)).unwrap_err();
    assert!(error.starts_with("PID_REUSED"), "{error}");
    assert!(tree.root.try_wait().unwrap().is_none());

    let result = stop_tree(tree.root.id(), Some(tree.start)).unwrap();
    assert!(result.count >= 2, "stopped {}", result.count);
    assert!(!tree.root.wait().unwrap().success());
    // Unix may list the ended child for a moment, until init collects it.
    let deadline = Instant::now() + Duration::from_secs(5);
    while snapshot()
        .get(&worker)
        .is_some_and(|entry| entry.start == worker_start)
    {
        assert!(Instant::now() < deadline, "the child is still running");
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[cfg(windows)]
#[test]
fn pause_is_idempotent_and_resume_clears_nested_suspensions() {
    let tree = TestTree::spawn();
    let pid = tree.root.id();
    let start = tree.start as u64;
    let (worker, worker_start) = tree.worker().unwrap();
    assert!(!is_suspended(pid, start));

    let first = pause_tree(pid, Some(tree.start)).unwrap();
    let second = pause_tree(pid, Some(tree.start)).unwrap();
    assert!(first.count >= 2);
    assert_eq!(first.count, second.count);
    for (pid, start) in [(pid, start), (worker, worker_start)] {
        assert!(is_suspended(pid, start));
        assert!(
            win::suspend_counts(pid, start)
                .iter()
                .all(|count| *count == 1)
        );
    }

    // Older versions could stack suspensions; one resume must clear them all.
    let process = win::open_verified(
        worker,
        worker_start,
        windows_sys::Win32::System::Threading::PROCESS_SUSPEND_RESUME | win::CONTROL_ACCESS,
    )
    .unwrap()
    .unwrap();
    win::add_nested_suspension(&process);
    assert!(
        win::suspend_counts(worker, worker_start)
            .iter()
            .all(|count| *count == 2)
    );

    let resumed = resume_tree(pid, Some(tree.start)).unwrap();
    assert_eq!(resumed.count, first.count);
    for (pid, start) in [(pid, start), (worker, worker_start)] {
        assert!(!is_suspended(pid, start));
        assert!(
            win::suspend_counts(pid, start)
                .iter()
                .all(|count| *count == 0)
        );
    }

    let error = pause_tree(pid, Some(tree.start + 30.0)).unwrap_err();
    assert!(error.starts_with("PID_REUSED"), "{error}");
    assert!(!is_suspended(pid, start));
}

#[cfg(windows)]
#[test]
fn unfinished_pause_is_rolled_back() {
    let tree = TestTree::spawn();
    let (pid, start) = (tree.root.id(), tree.start as u64);
    let process = win::open_verified(pid, start, win::CONTROL_ACCESS)
        .unwrap()
        .unwrap();
    let mut paused = win::PausedThreads::default();
    win::suspend(&process, pid, &mut paused).unwrap();
    assert!(is_suspended(pid, start));
    drop(paused);
    assert!(
        win::suspend_counts(pid, start)
            .iter()
            .all(|count| *count == 0)
    );
}
