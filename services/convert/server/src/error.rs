// SPDX-License-Identifier: AGPL-3.0-or-later
//
// How a conversion fails, as the Worker reads it: JSON `{ reason, detail? }` with one of the
// API's reasons (packages/convert-api). The Worker writes the message the user sees.

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Detail {
    Password,
    Corrupt,
    NoPages,
    OutputTooLarge,
    /// An Office package that unpacks to more than the server allows (a ZIP bomb, or simply
    /// too big to convert here).
    UnpacksTooLarge,
    /// Something went wrong here, not with the file.
    Server,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ConvError {
    pub reason: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<Detail>,
}

impl ConvError {
    pub fn failed(detail: Option<Detail>) -> Self {
        Self {
            reason: "failed",
            detail,
        }
    }

    pub fn timeout() -> Self {
        Self {
            reason: "timeout",
            detail: None,
        }
    }

    pub fn busy() -> Self {
        Self {
            reason: "busy",
            detail: None,
        }
    }

    pub fn too_large() -> Self {
        Self {
            reason: "too_large",
            detail: None,
        }
    }

    pub fn unsupported() -> Self {
        Self {
            reason: "unsupported",
            detail: None,
        }
    }

    /// A problem on the server's side. The error itself isn't kept: it could name the file's
    /// folder, and nothing about files is logged.
    pub fn internal(_error: impl std::fmt::Display) -> Self {
        Self::failed(Some(Detail::Server))
    }

    /// A problem on the server's side that says nothing about the file (LibreOffice is
    /// missing, say): logged as it is, so the log says what went wrong.
    pub fn server(what: &'static str) -> Self {
        eprintln!("server error: {what}");
        Self::failed(Some(Detail::Server))
    }

    pub fn status(&self) -> StatusCode {
        match self.reason {
            "busy" => StatusCode::SERVICE_UNAVAILABLE,
            "timeout" => StatusCode::GATEWAY_TIMEOUT,
            "too_large" => StatusCode::PAYLOAD_TOO_LARGE,
            "unsupported" => StatusCode::UNSUPPORTED_MEDIA_TYPE,
            _ if self.detail == Some(Detail::Server) => StatusCode::INTERNAL_SERVER_ERROR,
            _ => StatusCode::UNPROCESSABLE_ENTITY,
        }
    }
}

impl IntoResponse for ConvError {
    fn into_response(self) -> Response {
        (self.status(), axum::Json(self)).into_response()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn errors_are_the_apis_reasons_as_json() {
        assert_eq!(
            serde_json::to_string(&ConvError::failed(Some(Detail::OutputTooLarge))).unwrap(),
            r#"{"reason":"failed","detail":"output_too_large"}"#
        );
        assert_eq!(
            serde_json::to_string(&ConvError::timeout()).unwrap(),
            r#"{"reason":"timeout"}"#
        );
        assert_eq!(ConvError::busy().status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            ConvError::too_large().status(),
            StatusCode::PAYLOAD_TOO_LARGE
        );
        assert_eq!(
            ConvError::failed(None).status(),
            StatusCode::UNPROCESSABLE_ENTITY
        );
        assert_eq!(
            ConvError::internal("x").status(),
            StatusCode::INTERNAL_SERVER_ERROR
        );
    }
}
