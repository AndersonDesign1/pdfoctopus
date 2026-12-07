// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The routes, without converting anything (tests/server.rs runs real conversions with the
// built server).

use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use tower::ServiceExt;

use super::*;

fn state() -> AppState {
    AppState::new(
        "/no/soffice".into(),
        PathBuf::from("/no/server"),
        Duration::from_secs(5),
    )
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
    for uri in ["/pdf-to-word?format=docx", "/office-to-pdf?type=docx"] {
        let (status, body) = call(state.clone(), post(uri, "%PDF-")).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(body, r#"{"reason":"busy"}"#);
    }
}

#[tokio::test]
async fn files_over_25_mb_are_refused() {
    let big = vec![b'x'; MAX_FILE_BYTES + 1];
    let (status, body) = call(state(), post("/pdf-to-word?format=docx", big)).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(body, r#"{"reason":"too_large"}"#);
}

#[tokio::test]
async fn unknown_types_and_formats_are_refused() {
    for uri in [
        "/office-to-pdf?type=exe",
        "/office-to-pdf",
        "/pdf-to-word?format=doc",
    ] {
        let (status, body) = call(state(), post(uri, "x")).await;
        assert_eq!(status, StatusCode::UNSUPPORTED_MEDIA_TYPE, "{uri}");
        assert_eq!(body, r#"{"reason":"unsupported"}"#);
    }
}

#[tokio::test]
async fn a_converter_that_cant_start_is_the_servers_fault() {
    let (status, body) = call(state(), post("/pdf-to-word", "%PDF-1.4")).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(body, r#"{"reason":"failed","detail":"server"}"#);
}
