// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Native layer for the desktop app: the file it was opened with, sending timestamp requests
// for signatures (which browsers can't), whether in-app updates are set up, and opening the
// app's links in the default browser, and converting Word, Excel and PowerPoint files to PDF
// with the Microsoft Office installed on the PC (Windows; src/office). PDF to Word isn't here
// for now: it used a second, native copy of MuPDF that added megabytes to the app, and comes
// back once the web app's own engine can write Word documents. Later phases add: the Windows
// certificate store and smart cards.

pub mod office;

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State};

use office::{Conversions, OfficeError};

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

/// The timestamp servers a signature can be timestamped by (`PAdES` B-T). Only these two can be
/// reached, and only with a timestamp request: the web app asks by name, never by address.
fn timestamp_server_url(server: &str) -> Option<&'static str> {
    match server {
        "digicert" => Some("http://timestamp.digicert.com"),
        "sectigo" => Some("https://timestamp.sectigo.com"),
        _ => None,
    }
}

/// A timestamp request is about 60 bytes (a hash and a nonce); anything big isn't one.
const MAX_TIMESTAMP_REQUEST: usize = 1024;
/// Real timestamp responses are 5 to 10 KB.
const MAX_TIMESTAMP_RESPONSE: u64 = 256 * 1024;

/// Choose rustls's crypto, which it needs once before the first client. The updater does the
/// same, with the same provider, so whichever comes first makes no difference.
#[expect(
    deprecated,
    reason = "rustls marks ring as deprecated because it has no post-quantum key exchange. The \
        updater uses ring too, and its other provider (aws-lc-rs) would be a second, bigger \
        crypto library that needs more build tools. Move when the updater does."
)]
fn choose_crypto() {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        // Fails only if another thread just installed one, which is as good.
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
}

async fn post_timestamp_request(url: &str, request: Vec<u8>) -> Result<Vec<u8>, String> {
    choose_crypto();
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|err| err.to_string())?;
    let mut response = client
        .post(url)
        .header("Content-Type", "application/timestamp-query")
        .body(request)
        .send()
        .await
        .map_err(|err| err.to_string())?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("HTTP {}", status.as_u16()));
    }
    // Read in pieces, so an answer that's far too big is refused before it's all in memory.
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|err| err.to_string())? {
        if (body.len() + chunk.len()) as u64 > MAX_TIMESTAMP_RESPONSE {
            return Err("the answer is too big for a timestamp".to_string());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

/// Send an RFC 3161 timestamp request (made and checked by the web app: it holds only the
/// hash of a signature, never the file) to one of the two timestamp servers, and return the
/// server's answer. Browsers can't do this themselves: the servers don't allow it (CORS).
#[tauri::command]
async fn timestamp_request(server: String, request: Vec<u8>) -> Result<Response, String> {
    let url =
        timestamp_server_url(&server).ok_or_else(|| "unknown timestamp server".to_string())?;
    if request.is_empty() || request.len() > MAX_TIMESTAMP_REQUEST {
        return Err("not a timestamp request".to_string());
    }
    let body = post_timestamp_request(url, request).await?;
    Ok(Response::new(body))
}

/// Whether the updater's public key in tauri.conf.json is a real one. Until the project's
/// updater key has been made (RELEASING.md), the config holds a placeholder, and the app
/// must not offer updates: none could be verified. A real key is a minisign public key file,
/// base64-encoded, as `tauri signer generate` writes it. It's decoded the way the updater
/// does, so a truncated or mangled key also leaves updates off instead of offering checks that
/// could never verify anything.
fn updater_key_is_set(pubkey: Option<&str>) -> bool {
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
fn updates_possible(key_set: bool, os_is_linux: bool, appimage: Option<&OsStr>) -> bool {
    key_set && (!os_is_linux || appimage.is_some_and(|path| !path.is_empty()))
}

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
fn save_folder(app: AppHandle) -> Option<PathBuf> {
    save_folder_for(
        std::env::var_os("APPIMAGE").as_deref(),
        &[app.path().document_dir().ok(), app.path().home_dir().ok()],
    )
}

/// Which Office apps can convert files on this PC (all false except on Windows), read from the
/// registry without starting any of them.
#[tauri::command]
async fn office_apps() -> office::Availability {
    tauri::async_runtime::spawn_blocking(office::availability)
        .await
        .unwrap_or_default()
}

/// Convert a Word, Excel or PowerPoint file to PDF with Microsoft Office, and return the PDF.
/// The body is the file's bytes; the `x-file-name` header its name (URI-encoded), for its
/// extension and for the name of the PDF. Runs off the main thread; nothing goes over the
/// network.
#[tauri::command]
async fn convert_office(
    request: Request<'_>,
    conversions: State<'_, Arc<Conversions>>,
) -> Result<Response, OfficeError> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(OfficeError::UnknownType);
    };
    let name = request
        .headers()
        .get("x-file-name")
        .and_then(|value| value.to_str().ok())
        .and_then(office::percent_decode)
        .ok_or(OfficeError::UnknownType)?;
    // Before copying it.
    if bytes.len() > office::MAX_INPUT_BYTES {
        return Err(OfficeError::TooLarge);
    }
    let bytes = bytes.clone();
    let conversions = Arc::clone(&conversions);
    let pdf =
        tauri::async_runtime::spawn_blocking(move || office::convert(&conversions, bytes, &name))
            .await
            .map_err(|err| OfficeError::Internal(err.to_string()))??;
    Ok(Response::new(pdf))
}

/// Cancel the conversion running, if any. Office is stopped, and the conversion fails with
/// "cancelled".
#[tauri::command]
fn cancel_office_conversion(conversions: State<'_, Arc<Conversions>>) -> bool {
    conversions.cancel()
}

/// Whether in-app updates are possible for this copy (see `updates_possible`).
struct UpdaterReady(bool);

/// Whether this copy can look for updates (false for a .deb or .rpm install on Linux). The web
/// app asks before offering to.
#[tauri::command]
fn updates_configured(state: State<'_, UpdaterReady>) -> bool {
    state.0
}

/// Linux: from here on, `exit` ends the process straight away, with the same exit code, instead
/// of first running the libraries' cleanup code.
///
/// The app closes while other threads are still running, and some use what that cleanup frees.
/// One is tao's: it reads raw key events from the X server until the process is gone. libX11
/// frees its locks on exit, so a key pressed or let go just then (Alt+F4) crashed that thread,
/// and with it the app (#99). Nothing of the app's own is left to clean up by now.
#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn exit_without_library_cleanup() {
    use std::ffi::{c_int, c_void};

    extern "C" {
        fn on_exit(function: extern "C" fn(c_int, *mut c_void), argument: *mut c_void) -> c_int;
        fn _exit(status: c_int) -> !;
    }
    extern "C" fn end(status: c_int, _: *mut c_void) {
        // SAFETY: ends the process; safe to call at any time.
        unsafe { _exit(status) }
    }
    // SAFETY: `end` matches glibc's signature and doesn't use its argument. The function
    // registered last is called first, so nothing registered earlier runs. If it can't be
    // registered, the app exits as it would have without it.
    unsafe {
        on_exit(end, std::ptr::null_mut());
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    let key_set = updater_key_is_set(
        context
            .config()
            .plugins
            .0
            .get("updater")
            .and_then(|updater| updater.get("pubkey"))
            .and_then(|pubkey| pubkey.as_str()),
    );
    let updater_ready = updates_possible(
        key_set,
        cfg!(target_os = "linux"),
        std::env::var_os("APPIMAGE").as_deref(),
    );
    let mut builder = tauri::Builder::default()
        .manage(StartupFile(Mutex::new(file_from_args())))
        .manage(Arc::new(Conversions::default()))
        .manage(UpdaterReady(updater_ready))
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
            timestamp_request,
            updates_configured,
            save_folder,
            office_apps,
            convert_office,
            cancel_office_conversion
        ])
        .build(context)
        .expect("error while running PDFoctopus")
        .run(|_, event| {
            // The last event, after the windows have closed. Tauri still does its own cleanup
            // (and any restart) after this, then exits.
            if let tauri::RunEvent::Exit = event {
                #[cfg(all(target_os = "linux", target_env = "gnu"))]
                exit_without_library_cleanup();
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

    #[test]
    fn only_the_two_timestamp_servers() {
        assert_eq!(
            timestamp_server_url("digicert"),
            Some("http://timestamp.digicert.com")
        );
        assert_eq!(
            timestamp_server_url("sectigo"),
            Some("https://timestamp.sectigo.com")
        );
        assert_eq!(timestamp_server_url("https://example.com"), None);
        assert_eq!(timestamp_server_url(""), None);
    }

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

    /// Reaches the real servers, so it's skipped unless asked for:
    /// cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml -- --ignored
    #[test]
    #[ignore = "reaches the real timestamp servers"]
    fn the_real_servers_answer() {
        // Made with `openssl ts -query -sha256 -cert -no_nonce` (a hash of "hello\n").
        let request = [
            0x30, 0x39, 0x02, 0x01, 0x01, 0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48,
            0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05, 0x00, 0x04, 0x20, 0x58, 0x91, 0xb5, 0xb5,
            0x22, 0xd5, 0xdf, 0x08, 0x6d, 0x0f, 0xf0, 0xb1, 0x10, 0xfb, 0xd9, 0xd2, 0x1b, 0xb4,
            0xfc, 0x71, 0x63, 0xaf, 0x34, 0xd0, 0x82, 0x86, 0xa2, 0xe8, 0x46, 0xf6, 0xbe, 0x03,
            0x01, 0x01, 0xff,
        ];
        for server in ["digicert", "sectigo"] {
            let url = timestamp_server_url(server).unwrap();
            let response =
                tauri::async_runtime::block_on(post_timestamp_request(url, request.to_vec()))
                    .unwrap();
            // SEQUENCE { PKIStatusInfo { INTEGER 0 (granted) } ...
            assert_eq!(&response[..1], &[0x30], "{server}");
            assert!(response.len() > 1000, "{server}");
        }
    }
}
