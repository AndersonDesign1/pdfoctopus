// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Whether this copy can update itself. The updates themselves are the updater plugin's work,
// asked for by the web app (apps/web/src/desktopUpdate.ts).

use std::ffi::OsStr;

use tauri::State;

/// Whether the updater's public key in tauri.conf.json is a real one. Until the project's
/// updater key has been made (RELEASING.md), the config holds a placeholder, and the app
/// must not offer updates: none could be verified. A real key is a minisign public key file,
/// base64-encoded, as `tauri signer generate` writes it. It's decoded the way the updater
/// does, so a truncated or mangled key also leaves updates off instead of offering checks that
/// could never verify anything.
pub fn updater_key_is_set(pubkey: Option<&str>) -> bool {
    use base64::Engine;
    let Some(key) = pubkey else {
        return false;
    };
    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(key.trim()) else {
        return false;
    };
    std::str::from_utf8(&bytes).is_ok_and(|text| minisign_verify::PublicKey::decode(text).is_ok())
}

/// Whether this copy can update itself: the updater key is real (`updater_key_is_set`) and,
/// on Linux, the app runs as an AppImage. The AppImage runtime sets `APPIMAGE` to the path of
/// the file; a .deb or .rpm install doesn't have it, and `latest.json` has no entry for those
/// (they're updated with the package manager or by installing the newer file), so offering
/// update checks there would only ever say "up to date".
pub fn updates_possible(key_set: bool, os_is_linux: bool, appimage: Option<&OsStr>) -> bool {
    key_set && (!os_is_linux || appimage.is_some_and(|path| !path.is_empty()))
}

/// Whether in-app updates are possible for this copy (see `updates_possible`).
pub struct UpdaterReady(pub bool);

/// Whether this copy can look for updates (false for a .deb or .rpm install on Linux). The web
/// app asks before offering to.
#[tauri::command]
pub fn updates_configured(state: State<'_, UpdaterReady>) -> bool {
    state.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn updates_only_with_a_real_updater_key() {
        assert!(!updater_key_is_set(None));
        assert!(!updater_key_is_set(Some("")));
        assert!(!updater_key_is_set(Some(
            "REPLACE_WITH_THE_UPDATER_PUBLIC_KEY"
        )));
        // A key made by `tauri signer generate` (a throwaway one, not the project's).
        let key = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDNFNjUxMDZBQzY0RDYzODMKUldTRFkwM0dhaEJsUG9DK3lnTkVabnZUYXZtTnZHUlJyc2szSlh2L1NGb3JtbU9vM2RaYTIxRTgK";
        assert!(updater_key_is_set(Some(key)));
        // Cut short, or with only the comment line: not a key.
        assert!(!updater_key_is_set(Some(&key[..80])));
        assert!(!updater_key_is_set(Some(&key[..60])));
        assert!(!updater_key_is_set(Some("dW50cnVzdGVkIGNvbW1lbnQ6")));
        // Valid base64 of something that isn't a key.
        assert!(!updater_key_is_set(Some("aGVsbG8gd29ybGQK")));
    }

    #[test]
    fn linux_updates_only_from_an_appimage() {
        let appimage = OsStr::new("/home/me/PDFoctopus_1.0.0_amd64.AppImage");
        // Never without a real key.
        assert!(!updates_possible(false, false, None));
        assert!(!updates_possible(false, true, Some(appimage)));
        // Other systems don't care about APPIMAGE.
        assert!(updates_possible(true, false, None));
        assert!(updates_possible(true, false, Some(OsStr::new(""))));
        // Linux: an AppImage updates, a .deb or .rpm install (no APPIMAGE) doesn't.
        assert!(updates_possible(true, true, Some(appimage)));
        assert!(!updates_possible(true, true, None));
        assert!(!updates_possible(true, true, Some(OsStr::new(""))));
    }
}
