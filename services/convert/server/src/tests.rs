// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The routes, without converting anything (tests/server.rs runs real conversions with the
// built server).

use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use tower::ServiceExt;

use super::*;

fn state() -> AppState {
    AppState::new("/no/soffice".into(), Duration::from_secs(5))
}

async fn call(state: AppState, request: Request<Body>) -> (StatusCode, String) {
    let response = app(state).oneshot(request).await.unwrap();
    let status = response.status();
    let body = response.into_body().collect().await.unwrap().to_bytes();
    (status, String::from_utf8_lossy(&body).into_owned())
}

fn post(uri: &str, body: impl Into<Body>) -> Request<Body> {
    Request::post(uri).body(body.into()).unwrap()
}

#[tokio::test]
async fn pdf_to_word_is_gone() {
    // The apps make Word documents on the device now.
    let (status, _) = call(state(), post("/pdf-to-word?format=docx", "%PDF-1.4")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn health() {
    let (status, body) = call(
        state(),
        Request::get("/health").body(Body::empty()).unwrap(),
    )
    .await;
    assert_eq!((status, body.as_str()), (StatusCode::OK, "ok"));
}

#[tokio::test]
async fn one_conversion_at_a_time() {
    let state = state();
    let _running = state.slot.clone().try_acquire_owned().unwrap();
    let (status, body) = call(state.clone(), post("/office-to-pdf?type=docx", "PK")).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(body, r#"{"reason":"busy"}"#);
}

#[tokio::test]
async fn files_over_25_mb_are_refused() {
    let big = vec![b'x'; MAX_FILE_BYTES + 1];
    let (status, body) = call(state(), post("/office-to-pdf?type=docx", big)).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(body, r#"{"reason":"too_large"}"#);
}

#[tokio::test]
async fn unknown_types_are_refused() {
    for uri in ["/office-to-pdf?type=exe", "/office-to-pdf"] {
        let (status, body) = call(state(), post(uri, "x")).await;
        assert_eq!(status, StatusCode::UNSUPPORTED_MEDIA_TYPE, "{uri}");
        assert_eq!(body, r#"{"reason":"unsupported"}"#);
    }
}

#[tokio::test]
async fn a_converter_that_cant_start_is_the_servers_fault() {
    let (status, body) = call(state(), post("/office-to-pdf?type=rtf", r"{\rtf1 x}")).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(body, r#"{"reason":"failed","detail":"server"}"#);
}

/// A request body that breaks off, like an interrupted upload.
struct BrokenUpload;

impl http_body::Body for BrokenUpload {
    type Data = Bytes;
    type Error = std::io::Error;

    fn poll_frame(
        self: std::pin::Pin<&mut Self>,
        _: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Result<http_body::Frame<Bytes>, Self::Error>>> {
        std::task::Poll::Ready(Some(Err(std::io::Error::other("connection reset"))))
    }
}

#[tokio::test]
async fn an_upload_that_breaks_off_isnt_called_too_large() {
    assert_eq!(
        read(Body::new(BrokenUpload)).await,
        Err(ConvError::failed(Some(crate::error::Detail::Server)))
    );
    assert_eq!(
        read(Body::from(vec![0u8; MAX_FILE_BYTES + 1])).await,
        Err(ConvError::too_large())
    );
    assert_eq!(read(Body::from("ok")).await.unwrap(), Bytes::from("ok"));
}
