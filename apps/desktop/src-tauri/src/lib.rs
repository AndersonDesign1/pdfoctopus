// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Native layer for the desktop app: what the web app (apps/web) can't do in a browser. Each
// job has a file of its own, and this one starts the app and joins them up. PDF to Word isn't
// here: the web app's own engine writes Word documents. Later phases add: the Windows
// certificate store and smart cards.

mod appimage;
mod ask;
#[cfg(all(target_os = "linux", target_env = "gnu"))]
mod exit;
mod files;
pub mod office;
mod single_instance;
mod timestamp;
mod updates;

use std::sync::Arc;

use files::launch;
use files::opened::OpenedFiles;
use office::Conversions;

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
    let opened = OpenedFiles::default();
    opened.queue(launch::paths_in(
        std::env::args_os().skip(1),
        &launch::this_launch_folder(),
    ));
    let mut builder = tauri::Builder::default();
    // Not in development, or it would only bring an installed copy to the front.
    if !tauri::is_dev() {
        builder = builder.plugin(single_instance::plugin());
    }
    builder = builder
        .manage(opened)
        .manage(files::recent::Recent::default())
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
            ask::ask_user,
            files::opened::read_opened_file,
            files::opened::take_opened_files,
            files::pick::pick_files,
            files::recent::recent_list,
            files::recent::recent_note,
            files::recent::recent_open,
            files::recent::recent_pin,
            files::recent::recent_remove,
            files::recent::recent_clear,
            files::recent::recent_set_enabled,
            files::save::save_file,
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
