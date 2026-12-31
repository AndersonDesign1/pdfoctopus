// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Recent files: kept in a small JSON file in the app's data folder on this computer, and
// nowhere else. The user can turn the list off, which also deletes it.

use std::collections::HashSet;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use super::opened::{chosen_to_save, grant, OpenedFiles};
use super::recent_list::{RecentFile, RecentList};
use super::{launch, milliseconds, off_main, FileError, FileRecord};

const FILE_NAME: &str = "recent-files.json";
/// How long the list waits to hear whether its files are still there. A disk that's asleep or
/// a network drive that's gone can take a minute to answer.
const CHECK_LIMIT: Duration = Duration::from_secs(1);

/// The stored list is read and written one command at a time.
#[derive(Default)]
pub struct Recent {
    storage: Mutex<()>,
    checks: Checks,
}

#[derive(Debug, Serialize)]
pub struct ListedFile {
    #[serde(flatten)]
    recent: RecentFile,
    /// Known to be gone. False also when the disk didn't answer in time.
    missing: bool,
}

#[derive(Debug, Serialize)]
pub struct RecentFiles {
    enabled: bool,
    files: Vec<ListedFile>,
}

fn stored_at(app: &AppHandle) -> Result<PathBuf, FileError> {
    app.path()
        .app_local_data_dir()
        .map(|folder| folder.join(FILE_NAME))
        .map_err(|err| FileError::NotStored(err.to_string()))
}

/// The stored list, or a new one if there is none (or it can't be read).
fn load(path: &Path) -> RecentList {
    std::fs::read(path).map_or_else(
        |_| RecentList::default(),
        |bytes| RecentList::parse(&String::from_utf8_lossy(&bytes)),
    )
}

/// Writes the list next to the old one, then puts it in its place, so a crash halfway leaves
/// the old one. File names can be private: only the user may read it.
fn store(path: &Path, list: &RecentList) -> std::io::Result<()> {
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder)?;
    }
    let new = path.with_extension("json.new");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&new)?;
    file.write_all(&serde_json::to_vec(list)?)?;
    file.sync_all()?;
    drop(file);
    std::fs::rename(&new, path)
}

/// Changes the stored list, writing it only if something changed.
fn change<T>(app: &AppHandle, edit: impl FnOnce(&mut RecentList) -> T) -> Result<T, FileError> {
    let recent = app.state::<Recent>();
    let _turn = recent
        .storage
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let path = stored_at(app)?;
    let before = load(&path);
    let mut list = before.clone();
    let answer = edit(&mut list);
    if list != before {
        store(&path, &list).map_err(|err| FileError::NotStored(err.to_string()))?;
    }
    Ok(answer)
}

/// Looking whether files are still there, without waiting for a disk that doesn't answer.
#[derive(Default)]
struct Checks {
    /// One list at a time, so two asked for together both get answers.
    turn: Mutex<()>,
    /// The files whose disk hasn't answered yet. They aren't asked about again until it has,
    /// or every look at the list would leave more threads waiting for it.
    unanswered: Arc<Mutex<HashSet<PathBuf>>>,
}

impl Checks {
    /// For each of `paths`, whether `is_gone` said so within `limit`.
    fn gone(
        &self,
        paths: &[PathBuf],
        limit: Duration,
        is_gone: impl Fn(&Path) -> bool + Clone + Send + 'static,
    ) -> Vec<bool> {
        let _turn = self.turn.lock().unwrap_or_else(PoisonError::into_inner);
        let (sender, receiver) = mpsc::channel();
        for (index, path) in paths.iter().enumerate() {
            let unanswered = Arc::clone(&self.unanswered);
            let asked = unanswered
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .insert(path.clone());
            if !asked {
                continue;
            }
            let (sender, is_gone, path) = (sender.clone(), is_gone.clone(), path.clone());
            // A thread each: one that hangs doesn't keep the others from answering.
            let check = move || {
                let gone = is_gone(&path);
                unanswered
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .remove(&path);
                let _ = sender.send((index, gone));
            };
            let thread = std::thread::Builder::new().name("recent-file-check".to_string());
            if thread.spawn(check).is_err() {
                self.unanswered
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .remove(&paths[index]);
            }
        }
        drop(sender);
        let deadline = Instant::now() + limit;
        let mut gone = vec![false; paths.len()];
        while let Ok((index, answer)) =
            receiver.recv_timeout(deadline.saturating_duration_since(Instant::now()))
        {
            gone[index] = answer;
        }
        gone
    }
}

/// The recent files, the newest first, and whether the user wants the list.
#[tauri::command]
pub async fn recent_list(app: AppHandle) -> Result<RecentFiles, FileError> {
    off_main(move || {
        let list = change(&app, |list| list.clone())?;
        let paths: Vec<PathBuf> = list
            .files
            .iter()
            .map(|recent| PathBuf::from(&recent.file.path))
            .collect();
        let gone = app
            .state::<Recent>()
            .checks
            .gone(&paths, CHECK_LIMIT, |path| {
                FileRecord::read(path) == Err(FileError::Missing)
            });
        Ok(RecentFiles {
            enabled: list.enabled,
            files: list
                .files
                .into_iter()
                .zip(gone)
                .map(|(recent, missing)| ListedFile { recent, missing })
                .collect(),
        })
    })
    .await
}

/// Put a file first in the list: one opened in this session, or one just saved where the user
/// chose, which counts as opened from then on. Does nothing while the list is off.
#[tauri::command]
pub async fn recent_note(app: AppHandle, path: String) -> Result<(), FileError> {
    off_main(move || {
        let opened = app.state::<OpenedFiles>().granted(&path);
        let path = match opened {
            Some(path) => path,
            None if chosen_to_save(&app, Path::new(&path)) => PathBuf::from(&path),
            None => return Err(FileError::NotAllowed),
        };
        // Only files the app opens: not a picture it saved, say. And the list is kept as text, so
        // a name that isn't text couldn't be found again.
        if !launch::opens(&path) || path.to_str().is_none() {
            return Ok(());
        }
        let record = grant(&app, &path)?;
        change(&app, |list| {
            list.note(record, milliseconds(SystemTime::now()));
        })
    })
    .await
}

/// Open a file from the list: it can then be read (`read_opened_file`).
#[tauri::command]
pub async fn recent_open(app: AppHandle, path: String) -> Result<FileRecord, FileError> {
    off_main(move || {
        let known = change(&app, |list| list.find(&path).cloned())?;
        let known = known.ok_or(FileError::NotAllowed)?;
        grant(&app, Path::new(&known.file.path))
    })
    .await
}

/// Pin a file, so it stays in the list however many others are opened, or unpin it.
#[tauri::command]
pub async fn recent_pin(app: AppHandle, path: String, pinned: bool) -> Result<(), FileError> {
    off_main(move || {
        if change(&app, |list| list.pin(&path, pinned))? {
            Ok(())
        } else {
            Err(FileError::NotAllowed)
        }
    })
    .await
}

/// Take one file off the list. The file itself isn't touched.
#[tauri::command]
pub async fn recent_remove(app: AppHandle, path: String) -> Result<(), FileError> {
    off_main(move || change(&app, |list| list.remove(&path))).await
}

/// Empty the list, the pinned files too.
#[tauri::command]
pub async fn recent_clear(app: AppHandle) -> Result<(), FileError> {
    off_main(move || change(&app, |list| list.files.clear())).await
}

/// Turn the list on or off. Off also empties it.
#[tauri::command]
pub async fn recent_set_enabled(app: AppHandle, enabled: bool) -> Result<(), FileError> {
    off_main(move || change(&app, |list| list.set_enabled(enabled))).await
}

#[cfg(test)]
mod tests {
    use super::super::tests::scratch;
    use super::*;

    #[test]
    fn the_list_is_stored_and_read_back() {
        let dir = scratch("recent");
        let path = dir.join("app").join(FILE_NAME);
        assert_eq!(load(&path), RecentList::default());
        let mut list = RecentList::default();
        for (name, opened) in [("/a.pdf", 1), ("/Zürich.pdf", 2)] {
            let record = FileRecord {
                path: name.to_string(),
                name: name[1..].to_string(),
                size: 1,
                modified: 1,
            };
            list.note(record, opened);
            store(&path, &list).unwrap();
            assert_eq!(load(&path), list);
        }
        // Nothing else is left in the folder.
        assert_eq!(std::fs::read_dir(dir.join("app")).unwrap().count(), 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        std::fs::write(&path, b"\xFF\xFE not json").unwrap();
        assert_eq!(load(&path), RecentList::default());
        store(&path, &list).unwrap();
        assert_eq!(load(&path), list);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_disk_that_doesnt_answer_doesnt_hold_up_the_list() {
        let checks = Checks::default();
        let (release, wait) = mpsc::channel::<()>();
        let wait = Arc::new(Mutex::new(wait));
        let is_gone = move |path: &Path| {
            if path.starts_with("/asleep") {
                let _ = wait.lock().unwrap().recv();
            }
            !path.ends_with("here.pdf")
        };
        let paths = ["/asleep/gone.pdf", "/here.pdf", "/gone.pdf"].map(PathBuf::from);
        let limit = Duration::from_millis(200);
        let start = Instant::now();
        assert_eq!(
            checks.gone(&paths, limit, is_gone.clone()),
            [false, false, true]
        );
        // Not asked again while it's still waiting.
        let start_again = Instant::now();
        assert_eq!(
            checks.gone(&paths, limit, is_gone.clone()),
            [false, false, true]
        );
        assert!(start_again.elapsed() < limit, "{:?}", start_again.elapsed());
        assert!(start.elapsed() < Duration::from_secs(5));
        assert_eq!(checks.unanswered.lock().unwrap().len(), 1);
        // Once it has answered, it is.
        drop(release);
        while !checks.unanswered.lock().unwrap().is_empty() {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(
            checks.gone(&paths, Duration::from_secs(5), is_gone),
            [true, false, true]
        );
    }
}
