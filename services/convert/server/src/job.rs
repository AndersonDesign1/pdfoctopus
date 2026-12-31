// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What every conversion shares: a temporary folder of its own, deleted when the request ends
// whatever happened (`JobDir`), and a converter process run in a process group of its own,
// ended (the whole group) when it runs out of time or the request goes away (`run`).

use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::time::Duration;

use tokio::process::Command;

/// Each request's folder is named with this, under the temporary folder.
pub const DIR_PREFIX: &str = "pdfoctopus-job-";

/// A request's temporary folder. Deleted on drop: after the answer, an error, a timeout, or
/// when the Worker hangs up (the request's future is dropped).
pub struct JobDir(tempfile::TempDir);

impl JobDir {
    pub fn new() -> std::io::Result<Self> {
        Ok(Self(
            tempfile::Builder::new()
                .prefix(DIR_PREFIX)
                .tempdir_in(std::env::temp_dir())?,
        ))
    }

    pub fn path(&self) -> &Path {
        self.0.path()
    }

    pub fn file(&self, name: &str) -> PathBuf {
        self.0.path().join(name)
    }
}

/// Deletes folders a crashed server left behind (called once at start).
pub fn remove_leftovers(base: &Path) {
    let Ok(entries) = std::fs::read_dir(base) else {
        return;
    };
    for entry in entries.flatten() {
        if entry.file_name().to_string_lossy().starts_with(DIR_PREFIX) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum RunError {
    /// Out of time: the process group was ended.
    Timeout,
    /// The program couldn't be started.
    Start(String),
}

/// Ends the process group when dropped, unless the process has been waited for.
struct GroupGuard {
    pgid: Option<i32>,
}

impl GroupGuard {
    fn kill(&mut self) {
        if let Some(pgid) = self.pgid.take() {
            // SAFETY: kill(2) with a negative pid signals that process group; `pgid` is the id
            // of a child started in a group of its own, so nothing else is in it.
            unsafe {
                libc::kill(-pgid, libc::SIGKILL);
            }
        }
    }
}

impl Drop for GroupGuard {
    fn drop(&mut self) {
        self.kill();
    }
}

/// Runs `command` in a process group of its own, with no input and its output thrown away
/// (converters print file names), for at most `limit`. On timeout, or if this future is
/// dropped, the whole group is ended with SIGKILL.
pub async fn run(mut command: Command, limit: Duration) -> Result<ExitStatus, RunError> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .kill_on_drop(true);
    let mut child = command
        .spawn()
        .map_err(|e| RunError::Start(e.to_string()))?;
    let mut guard = GroupGuard {
        pgid: child.id().and_then(|id| i32::try_from(id).ok()),
    };
    match tokio::time::timeout(limit, child.wait()).await {
        Ok(Ok(status)) => {
            // The main process has ended; anything it left running in its group goes too.
            guard.kill();
            Ok(status)
        }
        Ok(Err(e)) => Err(RunError::Start(e.to_string())),
        Err(_) => {
            guard.kill();
            let _ = child.wait().await;
            Err(RunError::Timeout)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[tokio::test]
    async fn a_process_that_takes_too_long_is_ended_with_its_children() {
        let marker = JobDir::new().unwrap();
        let file = marker.file("child-was-left");
        // The shell starts a child that would write a file after 2 seconds, then waits.
        let mut command = Command::new("sh");
        command
            .arg("-c")
            .arg(format!("(sleep 2; touch '{}') & sleep 30", file.display()));
        let started = Instant::now();
        assert_eq!(
            run(command, Duration::from_millis(300)).await,
            Err(RunError::Timeout)
        );
        assert!(started.elapsed() < Duration::from_secs(2));
        tokio::time::sleep(Duration::from_millis(2500)).await;
        assert!(!file.exists(), "the child kept running");
    }

    #[tokio::test]
    async fn what_a_finished_process_leaves_running_is_ended() {
        let marker = JobDir::new().unwrap();
        let file = marker.file("child-was-left");
        // The shell starts a child that would write a file after a second, then exits.
        let mut command = Command::new("sh");
        command
            .arg("-c")
            .arg(format!("(sleep 1; touch '{}') & exit 0", file.display()));
        let status = run(command, Duration::from_secs(5)).await.unwrap();
        assert_eq!(status.code(), Some(0));
        tokio::time::sleep(Duration::from_millis(1500)).await;
        assert!(!file.exists(), "the child kept running");
    }

    #[tokio::test]
    async fn a_process_that_finishes_gives_its_exit_status() {
        let mut command = Command::new("sh");
        command.arg("-c").arg("exit 3");
        let status = run(command, Duration::from_secs(5)).await.unwrap();
        assert_eq!(status.code(), Some(3));
        assert!(matches!(
            run(Command::new("/no/such/program"), Duration::from_secs(1)).await,
            Err(RunError::Start(_))
        ));
    }

    #[test]
    fn the_folder_is_deleted_when_dropped_and_leftovers_at_start() {
        let dir = JobDir::new().unwrap();
        let path = dir.path().to_path_buf();
        std::fs::write(dir.file("input.pdf"), b"%PDF").unwrap();
        drop(dir);
        assert!(!path.exists());

        let base = tempfile::tempdir().unwrap();
        std::fs::create_dir(base.path().join(format!("{DIR_PREFIX}old"))).unwrap();
        std::fs::create_dir(base.path().join("someone-else")).unwrap();
        remove_leftovers(base.path());
        assert!(!base.path().join(format!("{DIR_PREFIX}old")).exists());
        assert!(base.path().join("someone-else").exists());
    }
}
