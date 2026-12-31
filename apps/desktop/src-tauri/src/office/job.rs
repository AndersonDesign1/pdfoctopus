// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Running a conversion on a thread of its own: one at a time, with a time limit, cancelling, and
// ending the Office process it started when a call never returns.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::{OfficeApp, OfficeError};

/// How often the wait for Office looks at the clock and for a cancel.
const POLL: Duration = Duration::from_millis(100);
/// After a timeout or cancel, how long Office gets to close and the folder to be deleted
/// before the user is told. (The conversion still counts as running until it has.)
#[cfg(not(test))]
const CLEANUP_WAIT: Duration = Duration::from_secs(20);
#[cfg(test)]
const CLEANUP_WAIT: Duration = Duration::from_millis(300);

/// One conversion: whether it has been cancelled (or timed out), and the Office process it
/// started, if any, so a call that never returns (a dialog nobody can see) can be ended.
#[derive(Default)]
pub struct Job {
    cancelled: AtomicBool,
    process: Mutex<Option<u32>>,
    /// The main windows of that process that the conversion itself showed (PowerPoint can't
    /// hide its own), told apart from a window the user opened in it.
    own_windows: Mutex<Vec<isize>>,
}

impl Job {
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    pub fn cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    /// Only set for an Office process this conversion started itself.
    pub fn set_process(&self, pid: u32) {
        if let Ok(mut process) = self.process.lock() {
            *process = Some(pid);
        }
    }

    fn process(&self) -> Option<u32> {
        self.process.lock().ok().and_then(|process| *process)
    }

    pub fn add_own_windows(&self, windows: &[isize]) {
        if let Ok(mut own) = self.own_windows.lock() {
            for window in windows {
                if !own.contains(window) {
                    own.push(*window);
                }
            }
        }
    }

    pub fn own_windows(&self) -> Vec<isize> {
        self.own_windows.lock().map_or_default(|own| own.clone())
    }
}

/// Whether a main Office window is showing that isn't one of the conversion's own: someone is
/// using that Office, so it's left running.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn someone_elses_window(shown: &[isize], own: &[isize]) -> bool {
    shown.iter().any(|window| !own.contains(window))
}

/// What Office says about itself once the conversion's file is closed.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Clone, Copy, Debug)]
pub struct Usage {
    pub visible: bool,
    pub open_files: i64,
}

/// Whether to leave Office running at the end instead of quitting it: someone else's window is
/// showing, files are still open, it's visible and the conversion didn't make it so, or it
/// can't say (`None`: unknown counts as in use).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn leave_running(others_window: bool, usage: Option<Usage>, made_visible: bool) -> bool {
    match usage {
        None => true,
        Some(usage) => others_window || usage.open_files > 0 || (usage.visible && !made_visible),
    }
}

/// The conversion running, if any (one at a time: Office is slow enough with one). A
/// conversion counts as running until its worker thread has finished, even after a timeout or
/// cancel has been reported: a new one can't start while Office may still be stopping.
#[derive(Default)]
pub struct Conversions {
    current: Arc<Mutex<Option<Arc<Job>>>>,
}

/// Marks a conversion as running until dropped. `run_with_limit` hands it to the worker
/// thread, which drops it when it ends.
pub struct Running {
    current: Arc<Mutex<Option<Arc<Job>>>>,
    job: Arc<Job>,
}

impl Drop for Running {
    fn drop(&mut self) {
        if let Ok(mut current) = self.current.lock() {
            if current
                .as_ref()
                .is_some_and(|job| Arc::ptr_eq(job, &self.job))
            {
                *current = None;
            }
        }
    }
}

impl Conversions {
    /// Registers a new conversion, or fails with `Busy` while one is running.
    pub fn start(&self) -> Result<Running, OfficeError> {
        let mut current = self
            .current
            .lock()
            .map_err(|_| OfficeError::Internal("state lock poisoned".to_string()))?;
        if current.is_some() {
            return Err(OfficeError::Busy);
        }
        let job = Arc::new(Job::default());
        *current = Some(job.clone());
        Ok(Running {
            current: self.current.clone(),
            job,
        })
    }

    /// Cancels the conversion running, if there is one.
    pub fn cancel(&self) -> bool {
        match self.current.lock().ok().and_then(|current| current.clone()) {
            Some(job) => {
                job.cancel();
                true
            }
            None => false,
        }
    }
}

/// Why `run_job` stopped waiting for the work.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Halt {
    Cancelled,
    Timeout,
    /// The worker ended without an answer (it panicked).
    Vanished,
    /// The worker thread couldn't be started, with the system's reason. Nothing ran.
    NotStarted(String),
}

/// The worker thread's stack. MuPDF (PDF to Word, `crate::word`) can recurse deeply through
/// nested drawings; 8 MB is what a main thread gets on Linux.
const WORKER_STACK: usize = 8 * 1024 * 1024;

/// Runs `work` on a thread of its own named `name` and waits for it for at most `limit`, or
/// until the job is cancelled. Then the work is told to stop (`Job::cancelled`), `stop` ends
/// the process the job started (which ends a call that would never return), the work gets a
/// little longer to clean up, and the answer is `halted` with the reason. The job stays
/// `running` until the work has really ended, however long that takes.
pub fn run_job<T: Send + 'static, E: Send + 'static>(
    name: &str,
    running: Running,
    limit: Duration,
    work: impl FnOnce(Arc<Job>) -> Result<T, E> + Send + 'static,
    stop: impl Fn(u32, &[isize]),
    halted: impl Fn(Halt) -> E,
) -> Result<T, E> {
    let (sender, receiver) = mpsc::channel();
    let job = running.job.clone();
    let worker_job = job.clone();
    let spawned = std::thread::Builder::new()
        .name(name.to_string())
        .stack_size(WORKER_STACK)
        .spawn(move || {
            let result = work(worker_job);
            // Free the slot before answering, so the next conversion can start at once.
            drop(running);
            let _ = sender.send(result);
        });
    if let Err(err) = spawned {
        return Err(halted(Halt::NotStarted(err.to_string())));
    }
    let deadline = Instant::now() + limit;
    let reason = loop {
        match receiver.recv_timeout(POLL) {
            Ok(result) => return result,
            Err(RecvTimeoutError::Disconnected) => return Err(halted(Halt::Vanished)),
            Err(RecvTimeoutError::Timeout) => {}
        }
        if job.cancelled() {
            break Halt::Cancelled;
        }
        if Instant::now() >= deadline {
            break Halt::Timeout;
        }
    };
    job.cancel();
    if let Some(pid) = job.process() {
        stop(pid, &job.own_windows());
    }
    let _ = receiver.recv_timeout(CLEANUP_WAIT);
    Err(halted(reason))
}

/// Runs `work` on a thread of its own (COM objects belong to the thread that made them) and
/// waits for it for at most `limit`, or until the job is cancelled. Then the work is told to
/// stop, `stop` ends the Office process the job started (which ends a call that would never
/// return), and the work gets a little longer to close Office and delete its files. The
/// conversion stays `running` until the work has really ended, however long that takes.
pub fn run_with_limit<T: Send + 'static>(
    app: OfficeApp,
    running: Running,
    limit: Duration,
    work: impl FnOnce(Arc<Job>) -> Result<T, OfficeError> + Send + 'static,
    stop: impl Fn(u32, &[isize]),
) -> Result<T, OfficeError> {
    run_job(
        "office-to-pdf",
        running,
        limit,
        work,
        stop,
        |halt| match halt {
            Halt::Cancelled => OfficeError::Cancelled,
            Halt::Timeout => OfficeError::Timeout(app),
            Halt::Vanished => {
                OfficeError::Failed(app, "The conversion stopped unexpectedly.".to_string())
            }
            // As before run_job: the thread's error, as an internal one.
            Halt::NotStarted(err) => OfficeError::Internal(err),
        },
    )
}

#[cfg(test)]
mod tests;
