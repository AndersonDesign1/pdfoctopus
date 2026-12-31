// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Saving a file where the user chose.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager};
use tauri_plugin_fs::FsExt;

use super::opened::{chosen_to_save, OpenedFiles};
use super::replace::{replace, ReplaceError};
use super::{off_main, FileError, FileRecord};
use crate::office::percent_decode;

/// One save at a time: two of the same file mustn't mix.
static TURN: Mutex<()> = Mutex::new(());

/// Save a file: the body is its contents, the `x-file-path` header where to (URI-encoded). It
/// must be a file opened in this session, one chosen in a "Save as" dialog, or one in a folder
/// chosen for new files. If it fails, what was there before still is.
///
/// The `x-file-seen` header, if there is one, is what the file was when the web app last saw it
/// (`Seen`): the save is refused if it's different now. Answers with the file as saved.
#[tauri::command]
pub async fn save_file(app: AppHandle, request: Request<'_>) -> Result<FileRecord, FileError> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(FileError::NotSaved("there's nothing to save".to_string()));
    };
    let path = request
        .headers()
        .get("x-file-path")
        .and_then(|value| value.to_str().ok())
        .and_then(percent_decode)
        .ok_or(FileError::NotAllowed)?;
    let seen = match request.headers().get("x-file-seen") {
        None => None,
        Some(value) => Some(
            value
                .to_str()
                .ok()
                .and_then(Seen::parse)
                .ok_or(FileError::NotAllowed)?,
        ),
    };
    let bytes = bytes.clone();
    off_main(move || {
        let path = allowed(&app, &path).ok_or(FileError::NotAllowed)?;
        let elsewhere = app
            .path()
            .app_local_data_dir()
            .unwrap_or_else(|_| std::env::temp_dir());
        let _turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
        if seen.is_some_and(|seen| !seen.still(&path)) {
            return Err(FileError::Changed);
        }
        replace(&path, &bytes, &elsewhere)?;
        FileRecord::read(&path)
    })
    .await
}

/// A file as it was: its size, and when it was last changed (0 if unknown).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Seen {
    size: u64,
    modified: u64,
}

impl Seen {
    /// Reads `size:modified`.
    fn parse(text: &str) -> Option<Self> {
        let (size, modified) = text.split_once(':')?;
        Some(Self {
            size: size.parse().ok()?,
            modified: modified.parse().ok()?,
        })
    }

    /// Whether the file is still that. One that's gone has nothing to lose, so it counts.
    fn still(self, path: &Path) -> bool {
        FileRecord::read(path).map_or(true, |now| {
            let same_time =
                self.modified == 0 || now.modified == 0 || self.modified == now.modified;
            now.size == self.size && same_time
        })
    }
}

/// The file the web app calls `path`, if the user chose it or its folder.
fn allowed(app: &AppHandle, path: &str) -> Option<PathBuf> {
    if let Some(opened) = app.state::<OpenedFiles>().granted(path) {
        return Some(opened);
    }
    let path = PathBuf::from(path);
    // The scope follows links before it compares, so a link chosen as such is looked for first.
    let chosen = chosen_to_save(app, &path)
        || app
            .try_fs_scope()
            .is_some_and(|scope| scope.is_allowed(&path));
    chosen.then_some(path)
}

impl From<ReplaceError> for FileError {
    fn from(err: ReplaceError) -> Self {
        let reason = reason(&err.reason);
        match err.rescued {
            None => FileError::NotSaved(reason),
            Some(copy) => FileError::Damaged(reason, copy),
        }
    }
}

/// The usual reasons in our words, the others in the system's.
fn reason(err: &io::Error) -> String {
    // ERROR_SHARING_VIOLATION and ERROR_LOCK_VIOLATION
    if cfg!(windows) && matches!(err.raw_os_error(), Some(32 | 33)) {
        return "another program has it open".to_string();
    }
    match err.kind() {
        io::ErrorKind::StorageFull => "the disk is full".to_string(),
        io::ErrorKind::NotFound => "its folder isn't there".to_string(),
        io::ErrorKind::PermissionDenied if err.raw_os_error().is_some() => {
            "you aren't allowed to change it".to_string()
        }
        _ => err.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_changed_by_another_program_is_noticed() {
        let dir = std::env::temp_dir().join(format!("pdfoctopus-seen-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("a.pdf");
        std::fs::write(&path, b"as opened").unwrap();
        let record = FileRecord::read(&path).unwrap();
        let seen = Seen::parse(&format!("{}:{}", record.size, record.modified)).unwrap();
        assert!(seen.still(&path));

        // The same size, another time; then the same without a time to go by.
        let earlier = Seen {
            modified: seen.modified - 1,
            ..seen
        };
        assert!(!earlier.still(&path));
        assert!(Seen {
            modified: 0,
            ..seen
        }
        .still(&path));

        std::fs::write(&path, b"as another program saved it").unwrap();
        assert!(!seen.still(&path));
        std::fs::remove_file(&path).unwrap();
        assert!(seen.still(&path));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn what_was_seen_is_two_numbers() {
        assert_eq!(
            Seen::parse("12:1798714727809"),
            Some(Seen {
                size: 12,
                modified: 1_798_714_727_809
            })
        );
        for wrong in ["", "12", "12:", ":3", "-1:3", "a:b", "1:2:3"] {
            assert_eq!(Seen::parse(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn a_failed_save_says_why_and_what_became_of_the_file() {
        let full = || io::Error::from(io::ErrorKind::StorageFull);
        let error = FileError::from(ReplaceError::from(full()));
        assert_eq!(error.code(), "not-saved");
        assert!(error.message().contains("the disk is full. What was there"));
        let error = FileError::from(ReplaceError {
            reason: full(),
            rescued: Some("/data/copy.tmp".into()),
        });
        assert_eq!(error.code(), "not-saved");
        assert!(error
            .message()
            .ends_with("What you saved is in /data/copy.tmp."));
    }
}
