// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Native layer for the desktop app: what the web app (apps/web) can't do in a browser. Each
// job has a file of its own, and this one starts the app and joins them up. PDF to Word isn't
// here: the web app's own engine writes Word documents. Later phases add: the Windows
// certificate store and smart cards.

mod appimage;
#[cfg(all(target_os = "linux", target_env = "gnu"))]
mod exit;
pub mod office;
mod timestamp;
mod updates;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tauri::ipc::Response;
use tauri::State;

use office::Conversions;

/// The file the app was launched with ("Open with" or double-clicking a file), if any: a PDF,
/// or an Office file the web app converts. It is handed to the web app once, and only that one
/// file can be read this way.
struct StartupFile(Mutex<Option<PathBuf>>);

/// Whether the app opens files like `path`: PDFs, and the Office files it can convert.
fn opens(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            ext.eq_ignore_ascii_case("pdf") || office::app_for_extension(ext).is_some()
        })
}

fn file_from_args() -> Option<PathBuf> {
    std::env::args_os()
        .skip(1)
        .map(PathBuf::from)
        .find(|path| path.is_file() && opens(path))
}

/// The file name of the file the app was opened with, without reading it.
#[tauri::command]
fn startup_file_name(state: State<'_, StartupFile>) -> Option<String> {
    let guard = state.0.lock().ok()?;
    guard
        .as_ref()?
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
}

/// Read the file the app was opened with. Once it has been read successfully, later calls
/// return an error; a failed read can be retried.
#[tauri::command]
fn read_startup_file(state: State<'_, StartupFile>) -> Result<Response, String> {
    let mut guard = state
        .0
        .lock()
        .map_err(|_| "state lock poisoned".to_string())?;
    let path = guard
        .as_ref()
        .ok_or_else(|| "no file to open".to_string())?
        .clone();
    let bytes =
        std::fs::read(&path).map_err(|err| format!("could not read {}: {err}", path.display()))?;
    guard.take();
    Ok(Response::new(bytes))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    let key_set = updates::updater_key_is_set(
        context
            .config()
            .plugins
            .0
            .get("updater")
            .and_then(|updater| updater.get("pubkey"))
            .and_then(|pubkey| pubkey.as_str()),
    );
    let updater_ready = updates::updates_possible(
        key_set,
        cfg!(target_os = "linux"),
        std::env::var_os("APPIMAGE").as_deref(),
    );
    let mut builder = tauri::Builder::default()
        .manage(StartupFile(Mutex::new(file_from_args())))
        .manage(Arc::new(Conversions::default()))
        .manage(updates::UpdaterReady(updater_ready))
        // Native "Save as" and folder dialogs. A file or folder the user picks there is added
        // to the fs scope, so the app can write only where the user chose.
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        // Opening the app's links (Source code, Help, Privacy) in the default browser: the
        // webview can't open new windows. The web app routes the clicks itself
        // (apps/web/src/externalLinks.ts), so the plugin's own click script is off, and the
        // capability allows only the project's GitHub pages.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        );
    // The updater only makes network requests when the web app calls it, which it does only
    // when the user has agreed to (apps/web/src/desktopUpdate.ts). Without a real key it isn't
    // loaded at all.
    if updater_ready {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }
    builder
        .invoke_handler(tauri::generate_handler![
            startup_file_name,
            read_startup_file,
            timestamp::timestamp_request,
            updates::updates_configured,
            appimage::save_folder,
            office::commands::office_apps,
            office::commands::convert_office,
            office::commands::cancel_office_conversion
        ])
        .build(context)
        .expect("error while running PDFoctopus")
        .run(|_, event| {
            // The last event, after the windows have closed. Tauri still does its own cleanup
            // (and any restart) after this, then exits.
            if let tauri::RunEvent::Exit = event {
                #[cfg(all(target_os = "linux", target_env = "gnu"))]
                exit::without_library_cleanup();
            }
        });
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
}
