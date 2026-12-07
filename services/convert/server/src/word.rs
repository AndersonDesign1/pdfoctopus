// SPDX-License-Identifier: AGPL-3.0-or-later
//
// PDF to Word (.docx) or OpenDocument text (.odt) with the desktop app's own code
// (`pdfoctopus_convert::word::write_word`), so the web app gets the same document the desktop
// app makes. MuPDF runs in a child process (this same program, `pdf-to-word`), so a file that
// makes it hang or crash ends only that process, which is killed when the time is up.

use std::path::Path;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use pdfoctopus_convert::word::{self, Stop, WordFormat, WriteError};
use tokio::process::Command;

use crate::error::{ConvError, Detail};
use crate::job::{self, JobDir, RunError};

/// The child's exit codes, one per way `write_word` can fail.
const EXIT_CORRUPT: u8 = 10;
const EXIT_PASSWORD: u8 = 11;
const EXIT_NO_PAGES: u8 = 12;
const EXIT_TOO_LARGE: u8 = 13;
const EXIT_FAILED: u8 = 1;

/// The child process: `pdf-to-word <input.pdf> <output> <docx|odt>`.
pub fn child(args: &[String]) -> ExitCode {
    let [input, output, format] = args else {
        return ExitCode::from(2);
    };
    let Some(format) = WordFormat::parse(format) else {
        return ExitCode::from(2);
    };
    let Ok(pdf) = std::fs::read(input) else {
        return ExitCode::from(EXIT_FAILED);
    };
    // The parent ends this process when the time is up; nothing to ask in between.
    let never: Stop = Arc::new(|| false);
    match word::write_word(&pdf, format, Path::new(output), &never) {
        Ok(_) => ExitCode::SUCCESS,
        Err(WriteError::Corrupt) => ExitCode::from(EXIT_CORRUPT),
        Err(WriteError::Password) => ExitCode::from(EXIT_PASSWORD),
        Err(WriteError::NoPages) => ExitCode::from(EXIT_NO_PAGES),
        Err(WriteError::OutputTooLarge) => ExitCode::from(EXIT_TOO_LARGE),
        Err(WriteError::Cancelled | WriteError::Failed(_)) => ExitCode::from(EXIT_FAILED),
    }
}

/// What a child's exit code means.
pub fn outcome(code: Option<i32>) -> Result<(), ConvError> {
    match code {
        Some(0) => Ok(()),
        Some(c) if c == i32::from(EXIT_CORRUPT) => Err(ConvError::failed(Some(Detail::Corrupt))),
        Some(c) if c == i32::from(EXIT_PASSWORD) => Err(ConvError::failed(Some(Detail::Password))),
        Some(c) if c == i32::from(EXIT_NO_PAGES) => Err(ConvError::failed(Some(Detail::NoPages))),
        Some(c) if c == i32::from(EXIT_TOO_LARGE) => {
            Err(ConvError::failed(Some(Detail::OutputTooLarge)))
        }
        // Any other code, or a crash (no code): the file couldn't be converted.
        _ => Err(ConvError::failed(None)),
    }
}

/// The largest document sent back: the 4 GiB container holds it and the request's other
/// buffers comfortably (the shared writer's own limit is the desktop app's 512 MB).
pub const MAX_DOCUMENT_BYTES: u64 = 256 * 1024 * 1024;

/// Reads the document the converter wrote, unless it's over `max` bytes. A document that
/// can't be read after a clean exit is the server's fault, not the file's.
fn read_document(path: &Path, max: u64) -> Result<Vec<u8>, ConvError> {
    let size = std::fs::metadata(path)
        .map_err(|_| ConvError::server("the Word converter wrote no document"))?
        .len();
    if size > max {
        return Err(ConvError::failed(Some(Detail::OutputTooLarge)));
    }
    std::fs::read(path).map_err(ConvError::internal)
}

/// Converts a PDF to a Word or OpenDocument file. `program` is this server's own executable.
pub async fn to_word(
    program: &Path,
    format: WordFormat,
    pdf: Vec<u8>,
    limit: Duration,
) -> Result<Vec<u8>, ConvError> {
    let dir = JobDir::new().map_err(ConvError::internal)?;
    let input = dir.file("input.pdf");
    let output = dir.file(&format!("document.{}", format.extension()));
    std::fs::write(&input, &pdf).map_err(ConvError::internal)?;
    drop(pdf);
    let mut command = Command::new(program);
    command
        .arg("pdf-to-word")
        .arg(&input)
        .arg(&output)
        .arg(format.extension())
        .env("TMPDIR", dir.path());
    let status = match job::run(command, limit).await {
        Err(RunError::Timeout) => return Err(ConvError::timeout()),
        Err(RunError::Start(_)) => {
            return Err(ConvError::server("the Word converter didn't start"))
        }
        Ok(status) => status,
    };
    outcome(status.code())?;
    read_document(&output, MAX_DOCUMENT_BYTES)
    // `dir` (the PDF and the document) is deleted here.
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_document_is_read_only_if_its_size_is_allowed() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("document.docx");
        std::fs::write(&path, b"PK\x03\x04 0123456789").unwrap();
        assert_eq!(
            read_document(&path, 10),
            Err(ConvError::failed(Some(Detail::OutputTooLarge)))
        );
        assert_eq!(
            read_document(&path, 1024).unwrap(),
            b"PK\x03\x04 0123456789"
        );
        // None after a clean exit: the server's fault, handed back by the Worker.
        assert_eq!(
            read_document(&dir.path().join("none.docx"), 1024),
            Err(ConvError::failed(Some(Detail::Server)))
        );
        assert_eq!(MAX_DOCUMENT_BYTES, 256 * 1024 * 1024);
    }

    #[test]
    fn exit_codes_become_the_apis_details() {
        assert_eq!(outcome(Some(0)), Ok(()));
        assert_eq!(
            outcome(Some(10)),
            Err(ConvError::failed(Some(Detail::Corrupt)))
        );
        assert_eq!(
            outcome(Some(11)),
            Err(ConvError::failed(Some(Detail::Password)))
        );
        assert_eq!(
            outcome(Some(12)),
            Err(ConvError::failed(Some(Detail::NoPages)))
        );
        assert_eq!(
            outcome(Some(13)),
            Err(ConvError::failed(Some(Detail::OutputTooLarge)))
        );
        assert_eq!(outcome(Some(1)), Err(ConvError::failed(None)));
        // Killed by a signal (a crash in MuPDF).
        assert_eq!(outcome(None), Err(ConvError::failed(None)));
    }

    #[test]
    fn the_child_refuses_bad_arguments() {
        assert_eq!(child(&[]), ExitCode::from(2));
        assert_eq!(
            child(&["a".into(), "b".into(), "rtf".into()]),
            ExitCode::from(2)
        );
    }
}
