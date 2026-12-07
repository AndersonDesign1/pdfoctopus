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
        Err(RunError::Start(_)) => return Err(ConvError::internal("the converter didn't start")),
        Ok(status) => status,
    };
    outcome(status.code())?;
    std::fs::read(&output).map_err(|_| ConvError::failed(None))
    // `dir` (the PDF and the document) is deleted here.
}

#[cfg(test)]
mod tests {
    use super::*;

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
