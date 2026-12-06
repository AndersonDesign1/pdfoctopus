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

use std::cell::RefCell;
use std::path::Path;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;

use mupdf::{Document, DocumentWriter, Matrix};
use serde::ser::SerializeStruct;
use serde::Serialize;

use crate::office::{self, Conversions, Halt, JobDir, OfficeError};

mod device;
mod package;

/// The biggest PDF accepted, as for Office files.
pub const MAX_INPUT_BYTES: usize = office::MAX_INPUT_BYTES;
/// The biggest document made. It comes back to the web app in memory, and the pictures in it
/// are held in memory until it's written, so pictures past this stop the conversion early.
pub const MAX_OUTPUT_BYTES: usize = 512 * 1024 * 1024;
/// Each picture is drawn at its own resolution up to this many pixels (an A4 page scanned in
/// colour at 400 dpi), and scaled down beyond. 48 MB as an RGB pixmap.
pub const MAX_IMAGE_PIXELS: usize = 16_000_000;
/// The longest a conversion may take, as for Office files.
pub const TIME_LIMIT: Duration = office::TIME_LIMIT;
/// Folders a crashed conversion left behind are deleted once they're this old.
const STALE_AFTER: Duration = Duration::from_secs(60 * 60);
/// Each conversion's temporary folder is named with this, the app's process id, and a
/// unique suffix.
const DIR_PREFIX: &str = "pdfoctopus-word-";

/// Asked between pages and before each drawing call: true once the conversion is cancelled or
/// out of time.
pub type Stop = Arc<dyn Fn() -> bool + Send + Sync>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WordFormat {
    Docx,
    Odt,
}

impl WordFormat {
    /// From the `x-word-format` header the web app sends.
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "docx" => Some(Self::Docx),
            "odt" => Some(Self::Odt),
            _ => None,
        }
    }

    /// The file extension, which is also the writer's name for the format in MuPDF.
    pub fn extension(self) -> &'static str {
        match self {
            Self::Docx => "docx",
            Self::Odt => "odt",
        }
    }

    /// The part with the text, which every such document has.
    fn main_part(self) -> &'static str {
        match self {
            Self::Docx => "word/document.xml",
            Self::Odt => "content.xml",
        }
    }
}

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

/// What a finished conversion reports besides the document.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Written {
    pub pages: usize,
    /// Pictures that couldn't be read and were left out.
    pub skipped_images: usize,
}

/// Writes `pdf` as a Word or OpenDocument file at `output`. Blocking and CPU-bound: run it
/// on a worker (`convert`). `stop` is asked between pages, while each page is drawn and
/// between the steps that finish the file.
pub fn write_word(
    pdf: &[u8],
    format: WordFormat,
    output: &Path,
    stop: &Stop,
) -> Result<Written, WordError> {
    let document = Document::from_bytes(pdf, "application/pdf").map_err(|_| WordError::Corrupt)?;
    if document.needs_password().map_err(failed)? {
        return Err(WordError::Password);
    }
    let count = document.page_count().map_err(|_| WordError::Corrupt)?;
    if count <= 0 {
        return Err(WordError::NoPages);
    }
    let path = output
        .to_str()
        .ok_or_else(|| failed("the temporary folder's name isn't Unicode"))?;
    let mut written = Written::default();
    let mut image_bytes = 0;
    // The document is put together in memory and written to `path` when the writer is
    // dropped (MuPDF's writers close themselves then, and report nothing if that fails, as on
    // a full disk), so what was written is read back and checked (`package::tidy`).
    let mut writer = DocumentWriter::new(path, format.extension(), "").map_err(failed)?;
    for index in 0..count {
        if stop() {
            return Err(WordError::Cancelled);
        }
        let page = document.load_page(index).map_err(failed)?;
        let bounds = page.bounds().map_err(failed)?;
        let target = Rc::new(writer.begin_page(bounds).map_err(failed)?);
        let outcome = Rc::new(RefCell::new(device::Outcome {
            image_bytes,
            ..Default::default()
        }));
        {
            let through = mupdf::Device::from_native(device::ToWord::new(
                Rc::clone(&target),
                Rc::clone(&outcome),
                Arc::clone(stop),
            ))
            .map_err(failed)?;
            // A page MuPDF can only partly read still gives what it could read, as it does on
            // screen.
            let _ = page.run(&through, &Matrix::IDENTITY);
        }
        let target = Rc::try_unwrap(target)
            .map_err(|_| failed("the page's drawing device was still in use"))?;
        writer.end_page(target).map_err(failed)?;
        let outcome = outcome.take();
        if outcome.stopped {
            return Err(WordError::Cancelled);
        }
        if outcome.too_big {
            return Err(WordError::OutputTooLarge);
        }
        if let Some(error) = outcome.error {
            return Err(WordError::Failed(error));
        }
        image_bytes = outcome.image_bytes;
        written.skipped_images += outcome.skipped_images;
        written.pages += 1;
    }
    // Closing the writer (it puts the package together) can't be interrupted; Cancel is
    // checked again as soon as it returns, and after each step below.
    drop(writer);
    if stop() {
        return Err(WordError::Cancelled);
    }
    let size = std::fs::metadata(output)
        .map_err(|_| failed("no document was written"))?
        .len();
    if size > MAX_OUTPUT_BYTES as u64 {
        return Err(WordError::OutputTooLarge);
    }
    let document = std::fs::read(output).map_err(|_| failed("no document was written"))?;
    let document = package::tidy(&document, format).map_err(|error| {
        if package::is_too_large(&error) {
            WordError::OutputTooLarge
        } else {
            failed("what was written isn't a complete document")
        }
    })?;
    if document.len() > MAX_OUTPUT_BYTES {
        return Err(WordError::OutputTooLarge);
    }
    if stop() {
        return Err(WordError::Cancelled);
    }
    std::fs::write(output, document).map_err(failed)?;
    Ok(written)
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
