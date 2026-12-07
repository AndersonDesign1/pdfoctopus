// SPDX-License-Identifier: AGPL-3.0-or-later
//
// PDF to Word (.docx) or OpenDocument text (.odt), with MuPDF's own DOCX/ODT writer. Labelled
// "beta" in the app: the writer finds paragraphs and keeps text, fonts, sizes, colours,
// pictures and simple lines, but tables and complicated layouts come out as plain paragraphs
// or are only approximated.
//
// `write_word` is the conversion itself, the same in the desktop app (apps/desktop/src-tauri/
// src/word, which runs it on a worker thread with Cancel and a time limit) and in the
// conversion server (services/convert/server, which runs it in a child process it can kill).
// MuPDF's writer only writes to a file, so the caller gives it a path in a folder of its own,
// and deletes the folder afterwards.

use std::cell::RefCell;
use std::path::Path;
use std::rc::Rc;
use std::sync::Arc;

use mupdf::{Document, DocumentWriter, Matrix};

pub mod device;
pub mod package;

/// The biggest document made. It comes back in memory, and the pictures in it are held in
/// memory until it's written, so pictures past this stop the conversion early.
pub const MAX_OUTPUT_BYTES: usize = 512 * 1024 * 1024;
/// Each picture is drawn at its own resolution up to this many pixels (an A4 page scanned in
/// colour at 400 dpi), and scaled down beyond. 48 MB as an RGB pixmap.
pub const MAX_IMAGE_PIXELS: usize = 16_000_000;

/// Asked between pages and before each drawing call: true once the conversion is cancelled or
/// out of time.
pub type Stop = Arc<dyn Fn() -> bool + Send + Sync>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WordFormat {
    Docx,
    Odt,
}

impl WordFormat {
    /// From the format's name ("docx" or "odt"), as the web app sends it.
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

    /// The media type of the document.
    pub fn mime(self) -> &'static str {
        match self {
            Self::Docx => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            Self::Odt => "application/vnd.oasis.opendocument.text",
        }
    }

    /// The part with the text, which every such document has.
    pub(crate) fn main_part(self) -> &'static str {
        match self {
            Self::Docx => "word/document.xml",
            Self::Odt => "content.xml",
        }
    }
}

/// Why `write_word` failed. Each side turns this into its own error and message.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WriteError {
    /// MuPDF couldn't read it as a PDF.
    Corrupt,
    /// Still encrypted.
    Password,
    NoPages,
    /// The document would be bigger than `MAX_OUTPUT_BYTES`.
    OutputTooLarge,
    /// `stop` said so.
    Cancelled,
    /// Anything else, with the details.
    Failed(String),
}

fn failed(err: impl std::fmt::Display) -> WriteError {
    WriteError::Failed(err.to_string())
}

/// What a finished conversion reports besides the document.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Written {
    pub pages: usize,
    /// Pictures that couldn't be read and were left out.
    pub skipped_images: usize,
}

/// Writes `pdf` as a Word or OpenDocument file at `output`. Blocking and CPU-bound. `stop` is
/// asked between pages, while each page is drawn and between the steps that finish the file.
pub fn write_word(
    pdf: &[u8],
    format: WordFormat,
    output: &Path,
    stop: &Stop,
) -> Result<Written, WriteError> {
    let document = Document::from_bytes(pdf, "application/pdf").map_err(|_| WriteError::Corrupt)?;
    if document.needs_password().map_err(failed)? {
        return Err(WriteError::Password);
    }
    let count = document.page_count().map_err(|_| WriteError::Corrupt)?;
    if count <= 0 {
        return Err(WriteError::NoPages);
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
            return Err(WriteError::Cancelled);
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
            return Err(WriteError::Cancelled);
        }
        if outcome.too_big {
            return Err(WriteError::OutputTooLarge);
        }
        if let Some(error) = outcome.error {
            return Err(WriteError::Failed(error));
        }
        image_bytes = outcome.image_bytes;
        written.skipped_images += outcome.skipped_images;
        written.pages += 1;
    }
    // Closing the writer (it puts the package together) can't be interrupted; Cancel is
    // checked again as soon as it returns, and after each step below.
    drop(writer);
    if stop() {
        return Err(WriteError::Cancelled);
    }
    let size = std::fs::metadata(output)
        .map_err(|_| failed("no document was written"))?
        .len();
    if size > MAX_OUTPUT_BYTES as u64 {
        return Err(WriteError::OutputTooLarge);
    }
    let document = std::fs::read(output).map_err(|_| failed("no document was written"))?;
    let document = package::tidy(&document, format).map_err(|error| {
        if package::is_too_large(&error) {
            WriteError::OutputTooLarge
        } else {
            failed("what was written isn't a complete document")
        }
    })?;
    if document.len() > MAX_OUTPUT_BYTES {
        return Err(WriteError::OutputTooLarge);
    }
    if stop() {
        return Err(WriteError::Cancelled);
    }
    std::fs::write(output, document).map_err(failed)?;
    Ok(written)
}
