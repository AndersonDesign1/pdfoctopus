// SPDX-License-Identifier: AGPL-3.0-or-later
//
// PDF to Word (.docx) or OpenDocument text (.odt), with MuPDF's own DOCX/ODT writer, on this
// device, offline. Labelled "beta" in the app: the writer finds paragraphs and keeps text,
// fonts, sizes, colours, pictures and simple lines, but tables and complicated layouts come
// out as plain paragraphs or are only approximated.
//
// The web app sends the PDF's bytes (the pages chosen, as they are now, with any unsaved
// changes and no password) and gets the document's bytes back, which it saves where the user
// chose in the Save dialog. In between, the document is written to a folder of its own under
// the temporary folder (MuPDF's writer only writes to a file), which is deleted at once. The
// conversion runs on a worker thread under the same time limit and Cancel as Office
// conversion (`office::run_job`), one at a time.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use serde::ser::SerializeStruct;
use serde::Serialize;

use crate::office::{self, Conversions, Halt, JobDir, OfficeError};

// The conversion itself is shared with the web app's conversion server (crates/convert), so
// both make the same document.
use pdfoctopus_convert::word::{self as shared, WriteError};
pub use pdfoctopus_convert::word::{Stop, WordFormat, Written, MAX_IMAGE_PIXELS, MAX_OUTPUT_BYTES};
#[cfg(test)]
use pdfoctopus_convert::{
    mupdf::Document,
    word::{device, package},
};

/// The biggest PDF accepted, as for Office files.
pub const MAX_INPUT_BYTES: usize = office::MAX_INPUT_BYTES;
/// The longest a conversion may take, as for Office files.
pub const TIME_LIMIT: Duration = office::TIME_LIMIT;
/// Folders a crashed conversion left behind are deleted once they're this old.
const STALE_AFTER: Duration = Duration::from_secs(60 * 60);
/// Each conversion's temporary folder is named with this, the app's process id, and a
/// unique suffix.
const DIR_PREFIX: &str = "pdfoctopus-word-";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WordError {
    /// Not "docx" or "odt", or the request didn't hold a PDF.
    UnknownFormat,
    TooLarge,
    /// The document would be bigger than `MAX_OUTPUT_BYTES`.
    OutputTooLarge,
    Busy,
    /// MuPDF couldn't read it as a PDF.
    Corrupt,
    /// Still encrypted (the web app sends a copy without the password, so this is rare).
    Password,
    NoPages,
    Timeout,
    Cancelled,
    /// Anything else, with the details.
    Failed(String),
}

impl WordError {
    /// What the web app checks for (apps/web/src/export/word.ts).
    pub fn code(&self) -> &'static str {
        match self {
            WordError::UnknownFormat => "unknown-format",
            WordError::TooLarge => "too-large",
            WordError::OutputTooLarge => "output-too-large",
            WordError::Busy => "busy",
            WordError::Corrupt => "corrupt",
            WordError::Password => "password",
            WordError::NoPages => "no-pages",
            WordError::Timeout => "timeout",
            WordError::Cancelled => "cancelled",
            WordError::Failed(_) => "failed",
        }
    }

    /// What the user is told.
    pub fn message(&self) -> String {
        let mb = |bytes: usize| bytes / (1024 * 1024);
        match self {
            WordError::UnknownFormat => {
                "PDFoctopus can make Word (.docx) and OpenDocument (.odt) files.".to_string()
            }
            WordError::TooLarge => format!(
                "This PDF is too big to convert here (the limit is {} MB).",
                mb(MAX_INPUT_BYTES)
            ),
            WordError::OutputTooLarge => format!(
                "The Word document would be bigger than {} MB, mostly pictures. Choose fewer \
                 pages.",
                mb(MAX_OUTPUT_BYTES)
            ),
            WordError::Busy => "Another export to Word is still running. Wait for it to \
                finish, or stop it, then try again."
                .to_string(),
            WordError::Corrupt => {
                "This PDF couldn't be read for the conversion. It may be damaged.".to_string()
            }
            WordError::Password => "This PDF is protected with a password, so it can't be \
                converted."
                .to_string(),
            WordError::NoPages => "There are no pages to convert.".to_string(),
            WordError::Timeout => format!(
                "The conversion took longer than {} minutes, so it was stopped. Try fewer \
                 pages at a time.",
                TIME_LIMIT.as_secs() / 60
            ),
            WordError::Cancelled => "The export was stopped. Nothing was saved.".to_string(),
            WordError::Failed(detail) => {
                format!("The Word document couldn't be made ({}).", detail.trim())
            }
        }
    }
}

impl std::fmt::Display for WordError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message())
    }
}

/// Sent to the web app as `{ code, message }`.
impl Serialize for WordError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut error = serializer.serialize_struct("WordError", 2)?;
        error.serialize_field("code", self.code())?;
        error.serialize_field("message", &self.message())?;
        error.end()
    }
}

fn failed(err: impl std::fmt::Display) -> WordError {
    WordError::Failed(err.to_string())
}

impl From<WriteError> for WordError {
    fn from(err: WriteError) -> Self {
        match err {
            WriteError::Corrupt => WordError::Corrupt,
            WriteError::Password => WordError::Password,
            WriteError::NoPages => WordError::NoPages,
            WriteError::OutputTooLarge => WordError::OutputTooLarge,
            WriteError::Cancelled => WordError::Cancelled,
            WriteError::Failed(detail) => WordError::Failed(detail),
        }
    }
}

/// Writes `pdf` as a Word or OpenDocument file at `output` (`pdfoctopus_convert::word::
/// write_word`). Blocking and CPU-bound: run it on a worker (`convert`). `stop` is asked
/// between pages, while each page is drawn and between the steps that finish the file.
pub fn write_word(
    pdf: &[u8],
    format: WordFormat,
    output: &Path,
    stop: &Stop,
) -> Result<Written, WordError> {
    Ok(shared::write_word(pdf, format, output, stop)?)
}

/// The PDF to Word conversion running, if any (one at a time).
#[derive(Default)]
pub struct WordConversions(Conversions);

impl WordConversions {
    /// Cancels the conversion running, if there is one.
    pub fn cancel(&self) -> bool {
        self.0.cancel()
    }
}

/// Refuses a PDF larger than `MAX_INPUT_BYTES`.
fn check_input_size(len: usize) -> Result<(), WordError> {
    if len > MAX_INPUT_BYTES {
        return Err(WordError::TooLarge);
    }
    Ok(())
}

/// Converts a PDF (its bytes) to a Word or OpenDocument file and returns the file's bytes.
/// Blocking: run it off the main thread. Nothing leaves the device.
pub fn convert(
    conversions: &WordConversions,
    pdf: Vec<u8>,
    format: WordFormat,
) -> Result<Vec<u8>, WordError> {
    check_input_size(pdf.len())?;
    let running = conversions.0.start().map_err(|err| match err {
        OfficeError::Busy => WordError::Busy,
        err => failed(err),
    })?;
    let base = std::env::temp_dir();
    office::remove_stale_dirs_named(&base, DIR_PREFIX, STALE_AFTER);
    let dir = JobDir::create_named(&base, DIR_PREFIX)
        .map_err(|err| failed(format!("a temporary folder couldn't be made: {err}")))?;
    let output = dir.file("document", format.extension());
    office::run_job(
        "pdf-to-word",
        running,
        TIME_LIMIT,
        move |job| {
            let stop: Stop = Arc::new(move || job.cancelled());
            write_word(&pdf, format, &output, &stop)?;
            drop(pdf);
            let bytes = std::fs::read(&output).map_err(failed)?;
            // The folder (the document) is deleted here.
            drop(dir);
            Ok(bytes)
        },
        // Nothing to end: MuPDF runs in this process, and stops at the next check.
        |_, _| {},
        |halt| match halt {
            Halt::Cancelled => WordError::Cancelled,
            Halt::Timeout => WordError::Timeout,
            Halt::Vanished => failed("the conversion stopped unexpectedly"),
            Halt::NotStarted(err) => failed(format!("the conversion couldn't be started: {err}")),
        },
    )
}

#[cfg(test)]
mod tests;
