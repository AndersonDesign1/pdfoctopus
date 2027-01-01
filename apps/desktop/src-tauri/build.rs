// SPDX-License-Identifier: AGPL-3.0-or-later
fn main() {
    // The app's own commands (src/lib.rs) are listed so each needs a permission in
    // capabilities/default.json, like the plugins' commands, instead of being open to any window.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "ask_user",
            "read_opened_file",
            "take_opened_files",
            "pick_files",
            "recent_list",
            "recent_note",
            "recent_open",
            "recent_pin",
            "recent_remove",
            "recent_clear",
            "recent_set_enabled",
            "save_file",
            "timestamp_request",
            "updates_configured",
            "save_folder",
            "office_apps",
            "convert_office",
            "cancel_office_conversion",
        ]),
    ))
    .expect("failed to run tauri-build");
}
