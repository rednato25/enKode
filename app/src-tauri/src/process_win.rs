//! Windows process and thread control behind `process.rs`.
//!
//! Suspension works per thread and reads each suspend count first. Suspending a
//! whole process with `NtSuspendProcess` adds one to every count each time, so a
//! repeated pause would need as many resumes.

use ntapi::ntpsapi::{NtGetNextThread, NtQueryInformationThread, ThreadSuspendCount};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{
    CloseHandle, ERROR_INVALID_PARAMETER, FILETIME, HANDLE, WAIT_OBJECT_0,
};
use windows_sys::Win32::System::Threading::{
    GetProcessTimes, OpenProcess, PROCESS_QUERY_INFORMATION, PROCESS_QUERY_LIMITED_INFORMATION,
    PROCESS_SYNCHRONIZE, PROCESS_TERMINATE, ResumeThread, SuspendThread, THREAD_QUERY_INFORMATION,
    THREAD_SUSPEND_RESUME, THREAD_SYNCHRONIZE, TerminateProcess, WaitForSingleObject,
};

/// Listing threads needs the full query right on the process.
pub const CONTROL_ACCESS: u32 = PROCESS_QUERY_INFORMATION | PROCESS_SYNCHRONIZE;
pub const STOP_ACCESS: u32 =
    PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE;
const THREAD_READ: u32 = THREAD_QUERY_INFORMATION | THREAD_SYNCHRONIZE;

const STATUS_NO_MORE_ENTRIES: i32 = 0x8000_001A_u32 as i32;
/// Windows allows at most 127 nested suspensions of one thread.
const MAX_SUSPEND_COUNT: u32 = 127;
const FILETIME_UNIX_OFFSET_SECS: u64 = 11_644_473_600;

pub struct Handle(HANDLE);

impl Handle {
    fn raw(&self) -> HANDLE {
        self.0
    }

    /// A process or thread handle is signaled once its object has ended.
    fn has_ended(&self) -> bool {
        // SAFETY: the handle is open for as long as `self` lives.
        unsafe { WaitForSingleObject(self.0, 0) == WAIT_OBJECT_0 }
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: `self` owns the handle and closes it once.
        unsafe { CloseHandle(self.0) };
    }
}

fn start_time(process: &Handle) -> Option<u64> {
    let zero = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let (mut created, mut exited, mut kernel, mut user) = (zero, zero, zero, zero);
    // SAFETY: valid handle and four writable FILETIME values.
    let ok = unsafe {
        GetProcessTimes(
            process.raw(),
            &mut created,
            &mut exited,
            &mut kernel,
            &mut user,
        )
    };
    if ok == 0 {
        return None;
    }
    let ticks = (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
    (ticks / 10_000_000).checked_sub(FILETIME_UNIX_OFFSET_SECS)
}

/// Opens the process only if it is still the one seen in the snapshot. `None`
/// means it has ended, whether or not its PID is in use again.
pub fn open_verified(pid: u32, start: u64, access: u32) -> Result<Option<Handle>, String> {
    // SAFETY: plain system call; a null result is handled below.
    let raw = unsafe { OpenProcess(access, 0, pid) };
    if raw.is_null() {
        let error = std::io::Error::last_os_error();
        if error.raw_os_error() == Some(ERROR_INVALID_PARAMETER as i32) {
            return Ok(None);
        }
        return Err(format!("Could not open the job process {pid}: {error}."));
    }
    let process = Handle(raw);
    let same = start_time(&process).is_some_and(|actual| actual.abs_diff(start) <= 1);
    Ok((same && !process.has_ended()).then_some(process))
}

fn live_threads(process: &Handle, access: u32) -> Result<Vec<Handle>, String> {
    let mut threads: Vec<Handle> = Vec::new();
    loop {
        let previous = threads
            .last()
            .map(Handle::raw)
            .unwrap_or(std::ptr::null_mut());
        let mut next: HANDLE = std::ptr::null_mut();
        // SAFETY: `previous` is null or a live thread handle of this process
        // (`threads` keeps it open), and `next` is writable.
        let status = unsafe {
            NtGetNextThread(
                process.raw().cast(),
                previous.cast(),
                access,
                0,
                0,
                (&raw mut next).cast(),
            )
        };
        if status == STATUS_NO_MORE_ENTRIES {
            break;
        }
        if status < 0 {
            return Err(format!(
                "Could not list the threads (NTSTATUS {status:#x})."
            ));
        }
        threads.push(Handle(next));
    }
    // Ended threads stay listed while someone holds a handle to them.
    threads.retain(|thread| !thread.has_ended());
    Ok(threads)
}

fn suspend_count(thread: &Handle) -> Result<u32, String> {
    let mut count = 0u32;
    // SAFETY: valid thread handle; the output buffer is one u32, as this
    // information class requires.
    let status = unsafe {
        NtQueryInformationThread(
            thread.raw().cast(),
            ThreadSuspendCount,
            (&raw mut count).cast(),
            size_of::<u32>() as u32,
            std::ptr::null_mut(),
        )
    };
    if status < 0 && !thread.has_ended() {
        return Err(format!(
            "Could not read a thread state (NTSTATUS {status:#x})."
        ));
    }
    Ok(count)
}

/// True when every live thread of the process is suspended.
pub fn is_suspended(pid: u32, start: u64) -> bool {
    let Ok(Some(process)) = open_verified(pid, start, CONTROL_ACCESS) else {
        return false;
    };
    let Ok(threads) = live_threads(&process, THREAD_READ) else {
        return false;
    };
    !threads.is_empty()
        && threads
            .iter()
            .all(|thread| suspend_count(thread).is_ok_and(|count| count > 0))
}

/// Threads suspended by the current pause. Dropping the list resumes them; call
/// `keep` once the whole job is paused.
#[derive(Default)]
pub struct PausedThreads(Vec<Handle>);

impl PausedThreads {
    pub fn keep(mut self) {
        self.0.clear();
    }
}

impl Drop for PausedThreads {
    fn drop(&mut self) {
        for thread in self.0.iter().rev() {
            // SAFETY: valid thread handle with the suspend/resume right.
            unsafe { ResumeThread(thread.raw()) };
        }
    }
}

/// Suspends the threads that still run. Threads already suspended are left at
/// their current count.
pub fn suspend(process: &Handle, pid: u32, paused: &mut PausedThreads) -> Result<(), String> {
    // A thread that still runs can start another one, so repeat until a full
    // pass finds nothing left to suspend.
    for _ in 0..16 {
        let mut changed = false;
        for thread in live_threads(process, THREAD_READ | THREAD_SUSPEND_RESUME)? {
            if suspend_count(&thread)? > 0 {
                continue;
            }
            // SAFETY: valid thread handle with the suspend/resume right.
            if unsafe { SuspendThread(thread.raw()) } == u32::MAX {
                let error = std::io::Error::last_os_error();
                if thread.has_ended() {
                    continue;
                }
                return Err(format!("Could not pause job process {pid}: {error}."));
            }
            changed = true;
            paused.0.push(thread);
        }
        if !changed {
            return Ok(());
        }
    }
    Err(format!(
        "Could not pause job process {pid}: it keeps starting new threads."
    ))
}

/// Brings every thread back to a suspend count of zero.
pub fn resume(process: &Handle, pid: u32) -> Result<(), String> {
    for thread in live_threads(process, THREAD_READ | THREAD_SUSPEND_RESUME)? {
        for _ in 0..=MAX_SUSPEND_COUNT {
            if suspend_count(&thread)? == 0 {
                break;
            }
            // SAFETY: valid thread handle with the suspend/resume right.
            if unsafe { ResumeThread(thread.raw()) } == u32::MAX {
                let error = std::io::Error::last_os_error();
                if thread.has_ended() {
                    break;
                }
                return Err(format!("Could not resume job process {pid}: {error}."));
            }
        }
    }
    Ok(())
}

pub fn terminate(process: &Handle, pid: u32) -> Result<(), String> {
    // SAFETY: valid process handle with the terminate right.
    if unsafe { TerminateProcess(process.raw(), 1) } != 0 {
        return Ok(());
    }
    let error = std::io::Error::last_os_error();
    // Windows denies access to a process that is already shutting down.
    wait_for_exit(std::slice::from_ref(process), Duration::from_millis(200));
    if process.has_ended() {
        return Ok(());
    }
    Err(format!("Could not stop job process {pid}: {error}."))
}

pub fn wait_for_exit(processes: &[Handle], timeout: Duration) {
    let deadline = Instant::now() + timeout;
    for process in processes {
        let left = deadline.saturating_duration_since(Instant::now());
        // SAFETY: valid process handle with the synchronize right.
        unsafe { WaitForSingleObject(process.raw(), left.as_millis() as u32) };
    }
}

/// Suspend counts of the live threads, for tests.
#[cfg(test)]
pub fn suspend_counts(pid: u32, start: u64) -> Vec<u32> {
    let process = open_verified(pid, start, CONTROL_ACCESS).unwrap().unwrap();
    live_threads(&process, THREAD_READ)
        .unwrap()
        .iter()
        .map(|thread| suspend_count(thread).unwrap())
        .collect()
}

/// Adds one suspension to every thread, as a second plain pause would.
#[cfg(test)]
pub fn add_nested_suspension(process: &Handle) {
    // SAFETY: valid process handle with the suspend/resume right.
    let status = unsafe { ntapi::ntpsapi::NtSuspendProcess(process.raw().cast()) };
    assert!(status >= 0);
}
