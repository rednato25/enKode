//! Startup cleanup of the files this app writes for itself: action logs and
//! source-compare runs. Nothing outside its own data folder is touched.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::fsutil::is_open_for_writing;

const MAX_LOG_AGE: Duration = Duration::from_secs(60 * 24 * 60 * 60);
const MAX_LOGS: usize = 400;
const MAX_COMPARE_RUNS: usize = 20;

/// One action log together with its exit marker.
#[derive(Clone, Debug)]
struct LogGroup {
    stem: String,
    modified: SystemTime,
    running: bool,
}

/// Names of the log groups to delete: older than `max_age`, or beyond the newest
/// `keep`. Running actions stay and do not use up the limit.
fn expired_logs(
    groups: &[LogGroup],
    now: SystemTime,
    max_age: Duration,
    keep: usize,
) -> Vec<String> {
    let mut finished: Vec<&LogGroup> = groups.iter().filter(|group| !group.running).collect();
    finished.sort_by(|left, right| {
        right
            .modified
            .cmp(&left.modified)
            .then_with(|| left.stem.cmp(&right.stem))
    });
    finished
        .iter()
        .enumerate()
        .filter(|(index, group)| {
            // A timestamp in the future is not old.
            let age = now.duration_since(group.modified).unwrap_or_default();
            *index >= keep || age > max_age
        })
        .map(|(_, group)| group.stem.clone())
        .collect()
}

/// `compare-<milliseconds>[-<n>]`, the names `create_run_dir` gives out.
fn compare_run_order(name: &str) -> Option<(u128, u32)> {
    let rest = name.strip_prefix("compare-")?;
    match rest.split_once('-') {
        Some((stamp, suffix)) => Some((stamp.parse().ok()?, suffix.parse().ok()?)),
        None => Some((rest.parse().ok()?, 0)),
    }
}

/// Run folders beyond the newest `keep`. Folders with other names are ignored.
fn expired_compare_runs(names: &[String], keep: usize) -> Vec<String> {
    let mut runs: Vec<((u128, u32), &String)> = names
        .iter()
        .filter_map(|name| Some((compare_run_order(name)?, name)))
        .collect();
    runs.sort_by(|left, right| right.0.cmp(&left.0));
    runs.into_iter()
        .skip(keep)
        .map(|(_, name)| name.clone())
        .collect()
}

fn log_groups(dir: &Path) -> Vec<LogGroup> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut newest: BTreeMap<String, SystemTime> = BTreeMap::new();
    for entry in entries.filter_map(Result::ok) {
        // `DirEntry::metadata` does not follow links, so links are ignored.
        let Some(meta) = entry.metadata().ok().filter(fs::Metadata::is_file) else {
            continue;
        };
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(stem) = name
            .strip_suffix(".log")
            .or_else(|| name.strip_suffix(".exit"))
        else {
            continue;
        };
        let modified = meta.modified().unwrap_or_else(|_| SystemTime::now());
        newest
            .entry(stem.to_string())
            .and_modify(|current| *current = modified.max(*current))
            .or_insert(modified);
    }
    newest
        .into_iter()
        .map(|(stem, modified)| {
            let log = dir.join(format!("{stem}.log"));
            LogGroup {
                // The exit marker is written by this app, so it is missing for
                // actions that outlived a previous session.
                running: !dir.join(format!("{stem}.exit")).is_file()
                    && log.is_file()
                    && is_open_for_writing(&log),
                stem,
                modified,
            }
        })
        .collect()
}

fn clean_logs(dir: &Path) -> usize {
    let mut removed = 0;
    for stem in expired_logs(&log_groups(dir), SystemTime::now(), MAX_LOG_AGE, MAX_LOGS) {
        for extension in ["log", "exit"] {
            if fs::remove_file(dir.join(format!("{stem}.{extension}"))).is_ok() {
                removed += 1;
            }
        }
    }
    removed
}

fn clean_compare_runs(dir: &Path) -> usize {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let names: Vec<String> = entries
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    let mut removed = 0;
    for name in expired_compare_runs(&names, MAX_COMPARE_RUNS) {
        let run = dir.join(name);
        let log = run.join("compare.log");
        if log.is_file() && is_open_for_writing(&log) {
            continue;
        }
        if fs::remove_dir_all(&run).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// Runs once per start on its own thread, after the window had time to load.
pub fn start(local_data: PathBuf) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(15));
        clean_logs(&local_data.join("logs"));
        clean_compare_runs(&local_data.join("source-compare"));
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fsutil::test_dir;

    const DAY: Duration = Duration::from_secs(24 * 60 * 60);

    fn group(stem: &str, age_days: u32, now: SystemTime, running: bool) -> LogGroup {
        LogGroup {
            stem: stem.to_string(),
            modified: now - DAY * age_days,
            running,
        }
    }

    #[test]
    fn old_and_surplus_logs_expire_but_running_ones_stay() {
        let now = SystemTime::now();
        let groups = [
            group("old", 61, now, false),
            group("old-running", 90, now, true),
            group("a", 1, now, false),
            group("b", 2, now, false),
            group("c", 3, now, false),
            group("c-running", 3, now, true),
        ];
        assert_eq!(expired_logs(&groups, now, DAY * 60, 10), ["old"]);
        assert_eq!(expired_logs(&groups, now, DAY * 60, 2), ["c", "old"]);
        assert!(expired_logs(&[], now, DAY * 60, 2).is_empty());
        let future = LogGroup {
            stem: "future".to_string(),
            modified: now + DAY,
            running: false,
        };
        assert!(expired_logs(&[future], now, DAY * 60, 2).is_empty());
    }

    #[test]
    fn compare_runs_are_ordered_by_number_and_foreign_names_kept() {
        let names: Vec<String> = [
            "compare-1000",
            "compare-999",
            "compare-1000-2",
            "compare-1000-10",
            "compare-notes",
            "my folder",
        ]
        .map(str::to_string)
        .to_vec();
        assert_eq!(
            expired_compare_runs(&names, 2),
            ["compare-1000", "compare-999"]
        );
        assert!(expired_compare_runs(&names, 20).is_empty());
    }

    #[test]
    fn log_groups_pair_files_and_ignore_everything_else() {
        let dir = test_dir("retention");
        fs::write(dir.join("done.log"), "x").unwrap();
        fs::write(dir.join("done.exit"), "0\n").unwrap();
        fs::write(dir.join("notes.txt"), "x").unwrap();
        fs::create_dir(dir.join("folder.log")).unwrap();
        let open = fs::File::create(dir.join("live.log")).unwrap();
        let groups = log_groups(&dir);
        let summary: Vec<(&str, bool)> = groups
            .iter()
            .map(|group| (group.stem.as_str(), group.running))
            .collect();
        assert_eq!(summary, [("done", false), ("live", true)]);
        drop(open);
        let _ = fs::remove_dir_all(dir);
    }
}
