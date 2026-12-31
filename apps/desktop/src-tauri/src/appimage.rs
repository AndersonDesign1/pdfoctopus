// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What's different when the app runs as an AppImage: its start script runs it inside the app's
// own folder, not in the one it was started from.

use std::ffi::OsStr;
use std::path::PathBuf;

use tauri::{AppHandle, Manager};

/// The folder the save dialogs should start in: only for an AppImage (`appimage` is the
/// runtime's `APPIMAGE`), the first of `folders` that exists. Dialogs start in the folder the
/// app runs in, and an AppImage has to run in its own `usr` folder, under /tmp: that is
/// read-only, or, when it was unpacked to run, writable but thrown away.
fn save_folder_for(appimage: Option<&OsStr>, folders: &[Option<PathBuf>]) -> Option<PathBuf> {
    appimage.filter(|path| !path.is_empty())?;
    folders
        .iter()
        .flatten()
        .find(|folder| folder.is_dir())
        .cloned()
}

/// Where the save dialogs should start (see `save_folder_for`): Documents, else the home
/// folder. None where the system's own choice is right.
#[tauri::command]
pub fn save_folder(app: AppHandle) -> Option<PathBuf> {
    save_folder_for(
        std::env::var_os("APPIMAGE").as_deref(),
        &[app.path().document_dir().ok(), app.path().home_dir().ok()],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_appimage_chooses_where_saving_starts() {
        let appimage = Some(OsStr::new("/home/me/PDFoctopus.AppImage"));
        let exists = std::env::temp_dir();
        let missing = exists.join("pdfoctopus-no-such-folder");
        let folders = [None, Some(missing.clone()), Some(exists.clone())];
        assert_eq!(save_folder_for(appimage, &folders), Some(exists));
        assert_eq!(save_folder_for(appimage, &[Some(missing), None]), None);
        assert_eq!(save_folder_for(None, &folders), None);
        assert_eq!(save_folder_for(Some(OsStr::new("")), &folders), None);
    }
}
