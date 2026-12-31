// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sending timestamp requests for signatures to one of two public timestamp servers, which
// browsers can't.

use tauri::ipc::Response;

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
pub async fn timestamp_request(server: String, request: Vec<u8>) -> Result<Response, String> {
    let url =
        timestamp_server_url(&server).ok_or_else(|| "unknown timestamp server".to_string())?;
    if request.is_empty() || request.len() > MAX_TIMESTAMP_REQUEST {
        return Err("not a timestamp request".to_string());
    }
    let body = post_timestamp_request(url, request).await?;
    Ok(Response::new(body))
}

#[cfg(test)]
mod tests {
    use super::*;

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
