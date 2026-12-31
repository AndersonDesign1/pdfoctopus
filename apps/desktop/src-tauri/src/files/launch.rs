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
/// folder inside the app. Its runtime keeps the one it was started in in `OWD`, but not when it
/// unpacks itself (without FUSE); the shell's `PWD` still has it then.
pub fn launch_folder(
    appimage: Option<&OsStr>,
    owd: Option<&OsStr>,
    pwd: Option<&OsStr>,
    current: Option<PathBuf>,
) -> PathBuf {
    let folder = |value: Option<&OsStr>| value.map(PathBuf::from).filter(|path| path.is_absolute());
    appimage
        .filter(|value| !value.is_empty())
        .and_then(|_| folder(owd).or_else(|| folder(pwd)))
        .or(current)
        .unwrap_or_default()
}

/// `launch_folder` for this process.
pub fn this_launch_folder() -> PathBuf {
    launch_folder(
        std::env::var_os("APPIMAGE").as_deref(),
        std::env::var_os("OWD").as_deref(),
        std::env::var_os("PWD").as_deref(),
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

    // Linux paths, which aren't absolute on Windows.
    #[cfg(unix)]
    #[test]
    fn an_appimage_starts_from_the_folder_it_was_started_in() {
        let inside = PathBuf::from("/tmp/.mount_PDFoct/usr");
        let documents = PathBuf::from("/home/me/Documents");
        let from = |appimage: Option<&str>, owd: Option<&str>, pwd: Option<&str>| {
            let [appimage, owd, pwd] = [appimage, owd, pwd].map(|value| value.map(OsStr::new));
            launch_folder(appimage, owd, pwd, Some(inside.clone()))
        };
        let appimage = Some("/home/me/PDFoctopus.AppImage");
        let here = documents.to_str();
        assert_eq!(from(appimage, here, Some("/srv")), documents);
        // It unpacked itself.
        assert_eq!(from(appimage, None, here), documents);
        assert_eq!(from(appimage, Some(""), here), documents);
        // Neither says.
        assert_eq!(from(appimage, None, None), inside);
        assert_eq!(from(appimage, None, Some("docs")), inside);
        // Not an AppImage: both can be left over from the terminal it was started in.
        assert_eq!(from(None, here, here), inside);
        assert_eq!(from(Some(""), here, here), inside);
        assert_eq!(launch_folder(None, None, None, None), PathBuf::new());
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
