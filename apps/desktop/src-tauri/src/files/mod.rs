// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The user's files: those opened in this session (`opened.rs`), the list of recent ones
// (`recent.rs`, `recent_list.rs`), choosing some (`pick.rs`), those named on the command line
// (`launch.rs`) and saving (`save.rs`, `replace.rs`). The web app only ever gets at files the user chose: it names a file by its path,
// and a path that wasn't chosen is refused.

pub mod launch;
pub mod opened;
pub mod pick;
pub mod recent;
mod recent_list;
mod replace;
pub mod save;

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::ser::SerializeStruct;
use serde::{Deserialize, Serialize};

/// A file as the web app sees it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileRecord {
    /// The full path, which is also how the web app names the file to the commands here.
    pub path: String,
    pub name: String,
    pub size: u64,
    /// When the file was last changed, in milliseconds since 1970 (0 if the system can't say).
    pub modified: u64,
}

impl FileRecord {
    /// The file at `path` as it is on disk now.
    fn read(path: &Path) -> Result<Self, FileError> {
        let meta = std::fs::metadata(path)?;
        if !meta.is_file() {
            return Err(FileError::Missing);
        }
        Ok(Self {
            path: path.to_string_lossy().into_owned(),
            name: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            size: meta.len(),
            modified: meta.modified().map_or(0, milliseconds),
        })
    }
}

/// Milliseconds since 1970, as JavaScript counts time.
fn milliseconds(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|since| u64::try_from(since.as_millis()).ok())
        .unwrap_or(0)
}

/// `path` written one way, so the same file isn't there twice: without `.` and doubled or mixed
/// separators, and with `..` followed on disk (after a link it isn't simply the folder before).
fn tidy(path: &Path) -> PathBuf {
    use std::path::Component;
    if path
        .components()
        .any(|part| matches!(part, Component::ParentDir))
    {
        if let Ok(real) = dunce::canonicalize(path) {
            return real;
        }
    }
    path.components().collect()
}

/// Whether two tidy paths name the same file: Windows ignores case.
fn same_path(a: &str, b: &str) -> bool {
    a == b || (cfg!(windows) && a.to_lowercase() == b.to_lowercase())
}

/// Why a file couldn't be opened, read or listed.
#[derive(Debug, PartialEq, Eq)]
pub enum FileError {
    /// Not a file the user chose (or, for a recent file, not one in the list).
    NotAllowed,
    /// It isn't there any more.
    Missing,
    /// The list of recent files couldn't be written, with the system's reason.
    NotStored(String),
    /// It couldn't be saved, with the reason. What was on the disk is still there.
    NotSaved(String),
    /// It wasn't saved, as another program changed it since the web app last saw it.
    Changed,
    /// It couldn't be saved, with the reason, and the file may be damaged. The new contents are
    /// in the second file.
    Damaged(String, PathBuf),
    /// Anything else, in the system's words.
    Failed(String),
}

impl FileError {
    /// What the web app checks for (apps/web/src/desktop/openedFiles.ts).
    fn code(&self) -> &'static str {
        match self {
            FileError::NotAllowed => "not-allowed",
            FileError::Missing => "missing",
            FileError::Changed => "changed",
            FileError::NotSaved(_) | FileError::Damaged(..) => "not-saved",
            FileError::NotStored(_) | FileError::Failed(_) => "failed",
        }
    }

    fn message(&self) -> String {
        match self {
            FileError::NotAllowed => "PDFoctopus can only open and save files you chose.".to_string(),
            FileError::Missing => {
                "The file isn't there any more. It may have been moved, renamed or deleted."
                    .to_string()
            }
            FileError::NotStored(detail) => {
                format!("The list of recent files couldn't be saved ({detail}).")
            }
            FileError::NotSaved(reason) => {
                format!("The file couldn't be saved: {reason}. What was there before is unchanged.")
            }
            FileError::Changed => {
                "Another program changed the file since you opened or saved it here.".to_string()
            }
            FileError::Damaged(reason, copy) => format!(
                "The file couldn't be saved: {reason}. It may be damaged now. What you saved is in {}.",
                copy.display()
            ),
            FileError::Failed(detail) => format!("The file couldn't be read ({detail})."),
        }
    }
}

impl From<std::io::Error> for FileError {
    fn from(err: std::io::Error) -> Self {
        match err.kind() {
            std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory => FileError::Missing,
            _ => FileError::Failed(err.to_string()),
        }
    }
}

/// Sent to the web app as `{ code, message }`.
impl Serialize for FileError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut error = serializer.serialize_struct("FileError", 2)?;
        error.serialize_field("code", self.code())?;
        error.serialize_field("message", &self.message())?;
        error.end()
    }
}

/// Runs `work` off the main thread: a slow or unreachable disk mustn't freeze the window.
async fn off_main<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, FileError> + Send + 'static,
) -> Result<T, FileError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|err| FileError::Failed(err.to_string()))?
}

#[cfg(test)]
mod tests;
