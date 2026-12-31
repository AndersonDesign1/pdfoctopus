// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The files the user opened in this session: chosen in a dialog, passed on the command line or
// opened from the recent list. Only these can be read, and saved to without asking where.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use tauri::ipc::Response;
use tauri::{AppHandle, Manager};
use tauri_plugin_fs::FsExt;

use super::{off_main, same_path, tidy, FileError, FileRecord};

/// Which files may be read, and which are waiting for the web app to open them.
#[derive(Default)]
pub struct OpenedFiles {
    granted: Mutex<Vec<PathBuf>>,
    waiting: Mutex<Vec<PathBuf>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl OpenedFiles {
    fn grant(&self, path: &Path) {
        let mut granted = lock(&self.granted);
        if !granted.iter().any(|known| known == path) {
            granted.push(path.to_path_buf());
        }
    }

    /// The granted file the web app calls `path`.
    pub fn granted(&self, path: &str) -> Option<PathBuf> {
        lock(&self.granted)
            .iter()
            .find(|known| same_path(&known.to_string_lossy(), path))
            .cloned()
    }

    /// The folder of the file granted last.
    pub fn last_folder(&self) -> Option<PathBuf> {
        lock(&self.granted)
            .last()
            .and_then(|path| path.parent())
            .map(Path::to_path_buf)
    }

    /// Adds files from a command line, for the web app to take when it's ready.
    pub fn queue(&self, paths: Vec<PathBuf>) {
        lock(&self.waiting).extend(paths);
    }

    fn take_waiting(&self) -> Vec<PathBuf> {
        std::mem::take(&mut *lock(&self.waiting))
    }
}

/// Lets the web app read the file at `path`, which the user chose, and write to exactly that
/// file (the fs plugin's scope), so "Save" goes back to it.
pub fn grant(app: &AppHandle, path: &Path) -> Result<FileRecord, FileError> {
    let path = tidy(path);
    let record = FileRecord::read(&path)?;
    app.state::<OpenedFiles>().grant(&path);
    if let Some(scope) = app.try_fs_scope() {
        scope
            .allow_file(&path)
            .map_err(|err| FileError::Failed(err.to_string()))?;
    }
    Ok(record)
}

/// `grant` for several files, each once, leaving out those that can't be opened.
pub fn grant_all(app: &AppHandle, paths: &[PathBuf]) -> Vec<FileRecord> {
    let mut records: Vec<FileRecord> = Vec::new();
    for path in paths {
        if let Ok(record) = grant(app, path) {
            if !records
                .iter()
                .any(|known| same_path(&known.path, &record.path))
            {
                records.push(record);
            }
        }
    }
    records
}

/// Whether the user chose exactly this file in a "Save as" dialog, which puts it in the fs
/// plugin's scope. Being in a folder they chose (for the parts of a split) isn't enough.
pub fn chosen_to_save(app: &AppHandle, path: &Path) -> bool {
    use tauri::scope::fs::Pattern;
    let path: PathBuf = path.components().collect();
    app.try_fs_scope().is_some_and(|scope| {
        Pattern::new(&Pattern::escape(&path.to_string_lossy()))
            .is_ok_and(|exactly| scope.allowed_patterns().contains(&exactly))
    })
}

/// The contents of a file opened in this session.
#[tauri::command]
pub async fn read_opened_file(app: AppHandle, path: String) -> Result<Response, FileError> {
    let path = app
        .state::<OpenedFiles>()
        .granted(&path)
        .ok_or(FileError::NotAllowed)?;
    off_main(move || Ok(Response::new(std::fs::read(path)?))).await
}

/// The files the app was started with, and those later launches passed on, that the web app
/// hasn't taken yet. Those that don't exist are left out.
#[tauri::command]
pub async fn take_opened_files(app: AppHandle) -> Result<Vec<FileRecord>, FileError> {
    let paths = app.state::<OpenedFiles>().take_waiting();
    off_main(move || Ok(grant_all(&app, &paths))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_granted_files_are_found() {
        let opened = OpenedFiles::default();
        assert_eq!(opened.granted("/home/me/a.pdf"), None);
        let path = PathBuf::from("/home/me/a.pdf");
        opened.grant(&path);
        opened.grant(&path);
        assert_eq!(opened.granted("/home/me/a.pdf"), Some(path));
        for other in ["/home/me/b.pdf", "/home/me", "/home/me/../me/a.pdf", ""] {
            assert_eq!(opened.granted(other), None, "{other}");
        }
        assert_eq!(opened.last_folder(), Some(PathBuf::from("/home/me")));
        assert_eq!(lock(&opened.granted).len(), 1);
    }

    #[test]
    fn waiting_files_are_taken_once() {
        let opened = OpenedFiles::default();
        assert_eq!(opened.take_waiting().len(), 0);
        opened.queue(vec!["/a.pdf".into()]);
        opened.queue(vec!["/b.pdf".into(), "/c.pdf".into()]);
        let all: Vec<PathBuf> = ["/a.pdf", "/b.pdf", "/c.pdf"].map(PathBuf::from).into();
        assert_eq!(opened.take_waiting(), all);
        assert_eq!(opened.take_waiting().len(), 0);
    }
}
