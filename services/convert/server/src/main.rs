// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The PDFoctopus conversion server, one per Cloudflare container (services/convert/README.md).
// The Worker in front has already checked the kill switch, the size, the kind of file and
// every limit; this server checks the size and kind again, converts one file at a time
// (anything else gets "busy"), and stops a conversion after 60 seconds.
//
//   GET  /health                         "ok"
//   POST /office-to-pdf?type=docx        the file          -> the PDF
//   POST /pdf-to-word?format=docx|odt    the PDF           -> the document
//
// Errors are JSON `{ reason, detail? }` (error.rs). Files are held in memory and in the
// request's own temporary folder, deleted as soon as the answer is ready, also after an error
// or timeout. Only the kind of job, how it ended and how long it took are logged: never file
// names (the server is never told one) or contents.

use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::{Body, Bytes};
use axum::extract::{Query, State};
use axum::http::header::CONTENT_TYPE;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use pdfoctopus_convert::word::WordFormat;
use serde::Deserialize;
use tokio::sync::Semaphore;

mod error;
mod job;
mod office;
mod word;

use error::ConvError;

/// The biggest file accepted: the same 25 MB as the Worker (packages/convert-api).
pub const MAX_FILE_BYTES: usize = 25 * 1024 * 1024;
/// How long one conversion may take before its process is ended.
pub const TIME_LIMIT: Duration = Duration::from_secs(60);

#[derive(Clone)]
pub struct AppState {
    /// One conversion at a time.
    slot: Arc<Semaphore>,
    /// LibreOffice.
    soffice: String,
    /// This program, run as `pdf-to-word` for each PDF.
    me: PathBuf,
    limit: Duration,
}

impl AppState {
    pub fn new(soffice: String, me: PathBuf, limit: Duration) -> Self {
        Self {
            slot: Arc::new(Semaphore::new(1)),
            soffice,
            me,
            limit,
        }
    }
}

pub fn app(state: AppState) -> Router {
    Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/office-to-pdf", post(office_to_pdf))
        .route("/pdf-to-word", post(pdf_to_word))
        // The size is checked while reading (`read`), with a JSON answer.
        .layer(axum::extract::DefaultBodyLimit::disable())
        .with_state(state)
}

/// The request's body, refused once it's over `MAX_FILE_BYTES`. An upload that breaks off
/// isn't the file's fault: it's a server-side failure, which the Worker hands back.
async fn read(body: Body) -> Result<Bytes, ConvError> {
    axum::body::to_bytes(body, MAX_FILE_BYTES)
        .await
        .map_err(body_error)
}

fn body_error(error: axum::Error) -> ConvError {
    let inner = error.into_inner();
    let mut cause: Option<&(dyn std::error::Error + 'static)> = Some(inner.as_ref());
    while let Some(error) = cause {
        if error.is::<http_body_util::LengthLimitError>() {
            return ConvError::too_large();
        }
        cause = error.source();
    }
    ConvError::internal("the upload broke off")
}

fn file(bytes: Vec<u8>, mime: &'static str) -> Response {
    ([(CONTENT_TYPE, mime)], bytes).into_response()
}

fn log(job: &str, started: Instant, result: &Result<Response, ConvError>) {
    let outcome = match result {
        Ok(_) => "ok".to_string(),
        Err(e) => match e.detail {
            Some(detail) => format!("{} ({detail:?})", e.reason),
            None => e.reason.to_string(),
        },
    };
    eprintln!("{job}: {outcome} in {} ms", started.elapsed().as_millis());
}

#[derive(Deserialize)]
struct OfficeQuery {
    #[serde(rename = "type")]
    kind: Option<String>,
}

async fn office_to_pdf(
    State(state): State<AppState>,
    Query(query): Query<OfficeQuery>,
    body: Body,
) -> Result<Response, ConvError> {
    let Ok(_slot) = state.slot.clone().try_acquire_owned() else {
        return Err(ConvError::busy());
    };
    let started = Instant::now();
    let result = async {
        let ext = query.kind.unwrap_or_default().to_ascii_lowercase();
        if !office::is_office_type(&ext) {
            return Err(ConvError::unsupported());
        }
        let bytes = read(body).await?;
        let pdf = office::to_pdf(&state.soffice, &ext, Vec::from(bytes), state.limit).await?;
        Ok(file(pdf, "application/pdf"))
    }
    .await;
    log("office-to-pdf", started, &result);
    result
}

#[derive(Deserialize)]
struct WordQuery {
    format: Option<String>,
}

async fn pdf_to_word(
    State(state): State<AppState>,
    Query(query): Query<WordQuery>,
    body: Body,
) -> Result<Response, ConvError> {
    let Ok(_slot) = state.slot.clone().try_acquire_owned() else {
        return Err(ConvError::busy());
    };
    let started = Instant::now();
    let result = async {
        let format = WordFormat::parse(query.format.as_deref().unwrap_or("docx"))
            .ok_or_else(ConvError::unsupported)?;
        let bytes = read(body).await?;
        let document = word::to_word(&state.me, format, Vec::from(bytes), state.limit).await?;
        Ok(file(document, format.mime()))
    }
    .await;
    log("pdf-to-word", started, &result);
    result
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("pdf-to-word") {
        return word::child(&args[2..]);
    }
    let runtime = match tokio::runtime::Runtime::new() {
        Ok(runtime) => runtime,
        Err(e) => {
            eprintln!("couldn't start: {e}");
            return ExitCode::FAILURE;
        }
    };
    runtime.block_on(serve())
}

async fn serve() -> ExitCode {
    job::remove_leftovers(&std::env::temp_dir());
    let me = match std::env::current_exe() {
        Ok(me) => me,
        Err(e) => {
            eprintln!("couldn't find this program: {e}");
            return ExitCode::FAILURE;
        }
    };
    let soffice = std::env::var("SOFFICE").unwrap_or_else(|_| "soffice".to_string());
    let port = std::env::var("PORT").unwrap_or_else(|_| "8080".to_string());
    let listener = match tokio::net::TcpListener::bind(format!("0.0.0.0:{port}")).await {
        Ok(listener) => listener,
        Err(e) => {
            eprintln!("couldn't listen on port {port}: {e}");
            return ExitCode::FAILURE;
        }
    };
    eprintln!("listening on port {port}");
    let state = AppState::new(soffice, me, TIME_LIMIT);
    let shutdown = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    let mut term = match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
        Ok(term) => term,
        Err(e) => {
            eprintln!("couldn't watch for SIGTERM: {e}");
            return ExitCode::FAILURE;
        }
    };
    let stopped = async move {
        tokio::select! {
            _ = shutdown => {},
            _ = term.recv() => {},
        }
    };
    match axum::serve(listener, app(state))
        .with_graceful_shutdown(stopped)
        .await
    {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("server stopped: {e}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests;
