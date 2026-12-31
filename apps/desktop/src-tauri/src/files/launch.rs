// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The files named on the command line: "Open with", double-clicking a file, or a path typed in a
// terminal.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

use crate::office;

/// Whether the app opens files like `path`: PDFs, and the Office files it can convert.
pub fn opens(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            ext.eq_ignore_ascii_case("pdf") || office::app_for_extension(ext).is_some()
        })
}

/// The folder the app was started in, which relative paths on its command line start from.
/// Usually the current folder (`current`), but an AppImage's start script changes that to a
/// folder inside the app, and its runtime keeps the one it was started in in `OWD`.
pub fn launch_folder(
    appimage: Option<&OsStr>,
    owd: Option<&OsStr>,
    current: Option<PathBuf>,
) -> PathBuf {
    let set = |value: &&OsStr| !value.is_empty();
    match (appimage.filter(set), owd.filter(set)) {
        (Some(_), Some(owd)) => PathBuf::from(owd),
        _ => current.unwrap_or_default(),
    }
}

/// `launch_folder` for this process.
pub fn this_launch_folder() -> PathBuf {
    launch_folder(
        std::env::var_os("APPIMAGE").as_deref(),
        std::env::var_os("OWD").as_deref(),
        std::env::current_dir().ok(),
    )
}

/// The paths among `args` (the command line without the program) that look like files the app
/// opens, made absolute from `folder`. Only the names are looked at: whether the files exist is
/// checked when they're opened.
pub fn paths_in(args: impl IntoIterator<Item = OsString>, folder: &Path) -> Vec<PathBuf> {
    args.into_iter()
        .map(|arg| folder.join(arg))
        .filter(|path| opens(path))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_pdfs_and_office_files() {
        assert!(opens(Path::new("C:\\Users\\me\\a.pdf")));
        assert!(opens(Path::new("a.PDF")));
        assert!(opens(Path::new("Report.docx")));
        assert!(opens(Path::new("Budget.XLSX")));
        assert!(opens(Path::new("Deck.odp")));
        assert!(!opens(Path::new("setup.exe")));
        assert!(!opens(Path::new("notes.txt")));
        assert!(!opens(Path::new("pdf")));
    }

    #[test]
    fn an_appimage_starts_from_the_folder_it_was_started_in() {
        let mounted = || Some(PathBuf::from("/tmp/.mount_PDFoct/usr"));
        let appimage = Some(OsStr::new("/home/me/PDFoctopus.AppImage"));
        let owd = Some(OsStr::new("/home/me/Documents"));
        let documents = PathBuf::from("/home/me/Documents");
        assert_eq!(launch_folder(appimage, owd, mounted()), documents);
        // Started some other way with OWD left over from another AppImage's terminal.
        assert_eq!(
            launch_folder(None, owd, Some(PathBuf::from("/srv"))),
            PathBuf::from("/srv")
        );
        // A runtime that doesn't set it.
        assert_eq!(launch_folder(appimage, None, mounted()), mounted().unwrap());
        assert_eq!(
            launch_folder(appimage, Some(OsStr::new("")), mounted()),
            mounted().unwrap()
        );
        assert_eq!(launch_folder(None, None, None), PathBuf::new());
    }

    #[test]
    fn relative_paths_start_from_the_launch_folder() {
        let folder = std::env::temp_dir();
        let absolute = folder.join("elsewhere").join("b.PDF");
        let args = ["contract.pdf", "--flag", "sub/notes.txt", "sub/c.docx"]
            .map(OsString::from)
            .into_iter()
            .chain([absolute.clone().into_os_string()]);
        assert_eq!(
            paths_in(args, &folder),
            [
                folder.join("contract.pdf"),
                folder.join("sub").join("c.docx"),
                absolute
            ]
        );
    }
}
