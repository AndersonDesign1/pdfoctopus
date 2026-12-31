// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Saving a file where the user chose.

use std::io;
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};

use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager};
use tauri_plugin_fs::FsExt;

use super::opened::{chosen_to_save, OpenedFiles};
use super::replace::{replace, ReplaceError};
use super::{off_main, FileError};
use crate::office::percent_decode;

/// One save at a time: two of the same file mustn't mix.
static TURN: Mutex<()> = Mutex::new(());

/// Save a file: the body is its contents, the `x-file-path` header where to (URI-encoded). It
/// must be a file opened in this session, one chosen in a "Save as" dialog, or one in a folder
/// chosen for new files. If it fails, what was there before still is.
#[tauri::command]
pub async fn save_file(app: AppHandle, request: Request<'_>) -> Result<(), FileError> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(FileError::NotSaved("there's nothing to save".to_string()));
    };
    let path = request
        .headers()
        .get("x-file-path")
        .and_then(|value| value.to_str().ok())
        .and_then(percent_decode)
        .ok_or(FileError::NotAllowed)?;
    let bytes = bytes.clone();
    off_main(move || {
        let path = allowed(&app, &path).ok_or(FileError::NotAllowed)?;
        let elsewhere = app
            .path()
            .app_local_data_dir()
            .unwrap_or_else(|_| std::env::temp_dir());
        let _turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
        replace(&path, &bytes, &elsewhere).map_err(FileError::from)
    })
    .await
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
