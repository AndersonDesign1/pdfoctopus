// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Native layer for the desktop app: the file it was opened with, sending timestamp requests
// for signatures (which browsers can't), whether in-app updates are set up, and opening the
// app's links in the default browser, and converting Word, Excel and PowerPoint files to PDF
// with the Microsoft Office installed on the PC (Windows; src/office), and PDF to Word with
// MuPDF built into the app (src/word). Later phases add: the Windows certificate store and
// smart cards.

pub mod office;
pub mod word;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tauri::ipc::{InvokeBody, Request, Response};
use tauri::State;

use office::{Conversions, OfficeError};
use word::{WordConversions, WordError, WordFormat};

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

/// The timestamp servers a signature can be timestamped by (PAdES B-T). Only these two can be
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

fn post_timestamp_request(url: &str, request: &[u8]) -> Result<Vec<u8>, String> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_secs(30)))
        .max_redirects(0)
        .http_status_as_error(false)
        .build()
        .into();
    let mut response = agent
        .post(url)
        .header("Content-Type", "application/timestamp-query")
        .send(request)
        .map_err(|err| err.to_string())?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("HTTP {}", status.as_u16()));
    }
    response
        .body_mut()
        .with_config()
        .limit(MAX_TIMESTAMP_RESPONSE)
        .read_to_vec()
        .map_err(|err| err.to_string())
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
    let body = tauri::async_runtime::spawn_blocking(move || post_timestamp_request(url, &request))
        .await
        .map_err(|err| err.to_string())??;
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

/// Convert a PDF to a Word (.docx) or OpenDocument (.odt) file, and return the file. The body
/// is the PDF's bytes (the pages to convert, as the web app has them now); the `x-word-format`
/// header says which format. Runs off the main thread; nothing goes over the network. The web
/// app saves the result where the user chose.
#[tauri::command]
async fn convert_to_word(
    request: Request<'_>,
    conversions: State<'_, Arc<WordConversions>>,
) -> Result<Response, WordError> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(WordError::UnknownFormat);
    };
    let format = request
        .headers()
        .get("x-word-format")
        .and_then(|value| value.to_str().ok())
        .and_then(WordFormat::parse)
        .ok_or(WordError::UnknownFormat)?;
    // Before copying it.
    if bytes.len() > word::MAX_INPUT_BYTES {
        return Err(WordError::TooLarge);
    }
    let bytes = bytes.clone();
    let conversions = Arc::clone(&conversions);
    let document =
        tauri::async_runtime::spawn_blocking(move || word::convert(&conversions, bytes, format))
            .await
            .map_err(|err| WordError::Failed(err.to_string()))??;
    Ok(Response::new(document))
}

/// Stop the PDF to Word conversion running, if any; it then fails with "cancelled".
#[tauri::command]
fn cancel_word_conversion(conversions: State<'_, Arc<WordConversions>>) -> bool {
    conversions.cancel()
}

/// Whether in-app updates are set up in this build (see `updater_key_is_set`).
struct UpdaterReady(bool);

/// Whether this build can look for updates. The web app asks before offering to.
#[tauri::command]
fn updates_configured(state: State<'_, UpdaterReady>) -> bool {
    state.0
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    let updater_ready = updater_key_is_set(
        context
            .config()
            .plugins
            .0
            .get("updater")
            .and_then(|updater| updater.get("pubkey"))
            .and_then(|pubkey| pubkey.as_str()),
    );
    let mut builder = tauri::Builder::default()
        .manage(StartupFile(Mutex::new(file_from_args())))
        .manage(Arc::new(Conversions::default()))
        .manage(Arc::new(WordConversions::default()))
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
            office_apps,
            convert_office,
            cancel_office_conversion,
            convert_to_word,
            cancel_word_conversion
        ])
        .run(context)
        .expect("error while running PDFoctopus");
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

    /// Reaches the real servers, so it's skipped unless asked for:
    /// cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml -- --ignored
    #[test]
    #[ignore]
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
            let response = post_timestamp_request(url, &request).unwrap();
            // SEQUENCE { PKIStatusInfo { INTEGER 0 (granted) } ...
            assert_eq!(&response[..1], &[0x30], "{server}");
            assert!(response.len() > 1000, "{server}");
        }
    }
}
