// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The "Open" dialog.

use tauri::{AppHandle, Manager, Window};
use tauri_plugin_dialog::DialogExt;

use super::opened::{grant_all, OpenedFiles};
use super::{off_main, FileError, FileRecord};
use crate::appimage;
use crate::office::{self, Availability, OfficeApp};

/// A kind of file in the dialog: what it's called, and its extensions.
#[derive(Debug, PartialEq, Eq)]
struct Filter {
    name: &'static str,
    extensions: Vec<&'static str>,
}

/// What the dialog offers: PDFs, and the files of the Office apps that can convert here.
fn filters(office: Availability) -> Vec<Filter> {
    let kind = |name, app, installed: bool| Filter {
        name,
        extensions: office::EXTENSIONS
            .iter()
            .filter(|(_, opener)| installed && *opener == app)
            .map(|(ext, _)| *ext)
            .collect(),
    };
    let mut kinds = vec![
        Filter {
            name: "PDF documents",
            extensions: vec!["pdf"],
        },
        kind("Word documents", OfficeApp::Word, office.word),
        kind("Excel workbooks", OfficeApp::Excel, office.excel),
        kind(
            "PowerPoint presentations",
            OfficeApp::PowerPoint,
            office.powerpoint,
        ),
    ];
    kinds.retain(|kind| !kind.extensions.is_empty());
    if kinds.len() > 1 {
        let all = kinds.iter().flat_map(|kind| kind.extensions.clone());
        let all = Filter {
            name: "All supported files",
            extensions: all.collect(),
        };
        kinds.insert(0, all);
    }
    kinds
}

/// An extension as the dialog takes it. GTK's compares with the case as written, so there it's
/// a pattern for both ("[pP][dD][fF]").
fn pattern(ext: &str) -> String {
    if !cfg!(target_os = "linux") {
        return ext.to_string();
    }
    ext.chars().fold(String::new(), |pattern, c| {
        pattern + "[" + &c.to_lowercase().to_string() + &c.to_uppercase().to_string() + "]"
    })
}

/// Ask for files to open. Those chosen can then be read (`read_opened_file`); none if the user
/// cancelled.
#[tauri::command]
pub async fn pick_files(app: AppHandle, window: Window) -> Result<Vec<FileRecord>, FileError> {
    off_main(move || {
        let mut dialog = app.dialog().file().set_title("Open");
        // As the dialog plugin does for its own commands: not on Linux.
        if cfg!(any(windows, target_os = "macos")) {
            dialog = dialog.set_parent(&window);
        }
        for filter in filters(office::availability()) {
            let patterns: Vec<String> = filter.extensions.iter().copied().map(pattern).collect();
            let patterns: Vec<&str> = patterns.iter().map(String::as_str).collect();
            dialog = dialog.add_filter(filter.name, &patterns);
        }
        // Elsewhere the system remembers the folder used last.
        if let Some(documents) = appimage::save_folder(app.clone()) {
            let last = app.state::<OpenedFiles>().last_folder();
            dialog = dialog.set_directory(last.unwrap_or(documents));
        }
        let paths: Vec<_> = dialog
            .blocking_pick_files()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|file| file.into_path().ok())
            .collect();
        Ok(grant_all(&app, &paths))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn office_files_are_offered_only_where_they_can_be_converted() {
        let none = filters(Availability::default());
        assert_eq!(none.len(), 1);
        assert_eq!(none[0].extensions, ["pdf"]);

        let some = filters(Availability {
            supported: true,
            word: true,
            ..Availability::default()
        });
        let names: Vec<_> = some.iter().map(|filter| filter.name).collect();
        assert_eq!(
            names,
            ["All supported files", "PDF documents", "Word documents"]
        );
        assert_eq!(
            some[0].extensions,
            ["pdf", "doc", "docx", "docm", "rtf", "odt"]
        );
    }

    #[test]
    fn extensions_match_in_any_case() {
        let expected = if cfg!(target_os = "linux") {
            "[pP][dD][fF]"
        } else {
            "pdf"
        };
        assert_eq!(pattern("pdf"), expected);
    }
}
