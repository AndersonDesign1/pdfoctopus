// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The commands the web app converts Office files with.

use std::sync::Arc;

use tauri::ipc::{InvokeBody, Request, Response};
use tauri::State;

use super::{Availability, Conversions, OfficeError};

/// Which Office apps can convert files on this PC (all false except on Windows), read from the
/// registry without starting any of them.
#[tauri::command]
pub async fn office_apps() -> Availability {
    tauri::async_runtime::spawn_blocking(super::availability)
        .await
        .unwrap_or_default()
}

/// Convert a Word, Excel or PowerPoint file to PDF with Microsoft Office, and return the PDF.
/// The body is the file's bytes; the `x-file-name` header its name (URI-encoded), for its
/// extension and for the name of the PDF. Runs off the main thread; nothing goes over the
/// network.
#[tauri::command]
pub async fn convert_office(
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
        .and_then(super::percent_decode)
        .ok_or(OfficeError::UnknownType)?;
    // Before copying it.
    if bytes.len() > super::MAX_INPUT_BYTES {
        return Err(OfficeError::TooLarge);
    }
    let bytes = bytes.clone();
    let conversions = Arc::clone(&conversions);
    let pdf =
        tauri::async_runtime::spawn_blocking(move || super::convert(&conversions, bytes, &name))
            .await
            .map_err(|err| OfficeError::Internal(err.to_string()))??;
    Ok(Response::new(pdf))
}

/// Cancel the conversion running, if any. Office is stopped, and the conversion fails with
/// "cancelled".
#[tauri::command]
pub fn cancel_office_conversion(conversions: State<'_, Arc<Conversions>>) -> bool {
    conversions.cancel()
}
