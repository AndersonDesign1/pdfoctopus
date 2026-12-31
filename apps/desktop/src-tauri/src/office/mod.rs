// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Word, Excel and PowerPoint files to PDF with the Microsoft Office installed on the PC, fully
// offline. Windows only: Office is driven through COM automation in `com.rs`. Everything else
// is plain Rust, so it's built and tested on every platform: the steps of a conversion and
// which app opens which file here, and the errors (`error.rs`, `failure.rs`), the check of the
// file (`inspect.rs`), the temporary folder (`job_dir.rs`), the time limit and cancelling
// (`job.rs`) and which apps are installed (`installed.rs`) in files of their own. On other
// platforms `platform` is a stub that says conversion isn't supported.
//
// The web app sends the file's bytes (never a path), so a file opened from the Open dialog,
// dropped on the window or passed by "Open with" all go the same way, and Office only ever
// sees a copy in a folder of its own under the temporary folder: the original is never
// opened by Office, locked, or written to. The folder is deleted when the conversion ends.
// A Word, Excel or PowerPoint 2007+ copy is cleaned as it's written (`pdfoctopus_convert::ooxml`,
// in `crates/convert/src/ooxml.rs`), so Office doesn't follow its links to other files or the
// network.

#[cfg(windows)]
mod com;
pub mod commands;
mod error;
mod failure;
mod inspect;
mod installed;
mod job;
mod job_dir;
#[cfg(test)]
mod tests;

use std::io;
use std::path::Path;
use std::time::{Duration, Instant};

use serde::Serialize;

// Cleaning the copy of a 2007+ file of links, shared with the web app's conversion server
// (crates/convert), which does the same before LibreOffice opens a file.
pub use pdfoctopus_convert::ooxml as sanitize;
pub use pdfoctopus_convert::percent_decode;

pub use error::OfficeError;
pub use failure::{classify_failure, Stage};
pub use inspect::inspect_input;
pub use installed::{availability, installed_with, server_exe, Availability};
pub use job::{
    leave_running, run_job, run_with_limit, someone_elses_window, Conversions, Halt, Job, Running,
    Usage,
};
pub use job_dir::{remove_stale_dirs, remove_stale_dirs_named, safe_stem, JobDir};

use error::sentence;

#[cfg(windows)]
use com as platform;

/// What the other platforms have instead of `com.rs`.
#[cfg(not(windows))]
mod platform {
    use super::{Job, OfficeApp, OfficeError};
    use std::path::Path;
    use std::time::Instant;

    pub const SUPPORTED: bool = false;

    pub fn export_pdf(
        _app: OfficeApp,
        _input: &Path,
        _output: &Path,
        _job: &Job,
        _deadline: Instant,
    ) -> Result<(), OfficeError> {
        Err(OfficeError::NotSupported)
    }

    pub fn end_process(_app: OfficeApp, _pid: u32, _own_windows: &[isize]) {}

    pub fn read_class_value(_subkey: &str) -> Option<String> {
        None
    }
}

/// The longest a conversion may take, from starting Office to the PDF being written.
pub const TIME_LIMIT: Duration = Duration::from_mins(5);
/// The biggest file accepted. It's held in memory twice on its way here, as the PDF is.
pub const MAX_INPUT_BYTES: usize = pdfoctopus_convert::MAX_INPUT_BYTES;
/// Temporary folders left by a conversion that never finished (the app was closed or
/// crashed) are deleted once they're this old.
const STALE_AFTER: Duration = Duration::from_hours(1);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum OfficeApp {
    Word,
    Excel,
    PowerPoint,
}

impl OfficeApp {
    pub fn name(self) -> &'static str {
        match self {
            OfficeApp::Word => "Microsoft Word",
            OfficeApp::Excel => "Microsoft Excel",
            OfficeApp::PowerPoint => "Microsoft PowerPoint",
        }
    }

    /// The name COM knows the app by.
    pub fn prog_id(self) -> &'static str {
        match self {
            OfficeApp::Word => "Word.Application",
            OfficeApp::Excel => "Excel.Application",
            OfficeApp::PowerPoint => "PowerPoint.Application",
        }
    }

    /// The program's file name, to make sure a process about to be ended is Office's.
    pub fn executable(self) -> &'static str {
        match self {
            OfficeApp::Word => "WINWORD.EXE",
            OfficeApp::Excel => "EXCEL.EXE",
            OfficeApp::PowerPoint => "POWERPNT.EXE",
        }
    }

    fn kind(self) -> &'static str {
        match self {
            OfficeApp::Word => "Word document",
            OfficeApp::Excel => "Excel workbook",
            OfficeApp::PowerPoint => "PowerPoint presentation",
        }
    }
}

/// Which Office app converts which kind of file: the formats each one opens itself, Microsoft's
/// own and OpenDocument. Templates, CSV and plain text are left out. Keep in step with
/// `OFFICE_EXTENSIONS` in apps/web/src/office/convert.ts (a test there compares the two).
pub const EXTENSIONS: &[(&str, OfficeApp)] = &[
    ("doc", OfficeApp::Word),
    ("docx", OfficeApp::Word),
    ("docm", OfficeApp::Word),
    ("rtf", OfficeApp::Word),
    ("odt", OfficeApp::Word),
    ("xls", OfficeApp::Excel),
    ("xlsx", OfficeApp::Excel),
    ("xlsm", OfficeApp::Excel),
    ("xlsb", OfficeApp::Excel),
    ("ods", OfficeApp::Excel),
    ("ppt", OfficeApp::PowerPoint),
    ("pptx", OfficeApp::PowerPoint),
    ("pptm", OfficeApp::PowerPoint),
    ("pps", OfficeApp::PowerPoint),
    ("ppsx", OfficeApp::PowerPoint),
    ("odp", OfficeApp::PowerPoint),
];

pub fn app_for_extension(ext: &str) -> Option<OfficeApp> {
    EXTENSIONS
        .iter()
        .find(|(known, _)| known.eq_ignore_ascii_case(ext))
        .map(|&(_, app)| app)
}

/// The extension of a file name (lower case), if it's one of `EXTENSIONS`.
pub fn office_extension(name: &str) -> Option<String> {
    let ext = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    app_for_extension(&ext).map(|_| ext)
}

/// Writes the copy Office opens to `path`. A Word, Excel or PowerPoint 2007+ file (OOXML) is
/// cleaned on the way (`sanitize`): links to other files and the network are cut, so Office
/// uses what the file has saved. A package that can't be cleaned isn't converted: falling
/// back to the file as it was would let Office follow those links. Other formats (the old
/// binary ones, RTF, OpenDocument) are written as they are. `stop` says when the conversion
/// was cancelled or ran out of time, which ends the cleaning.
pub fn write_copy(
    path: &Path,
    ext: &str,
    bytes: &[u8],
    stop: &dyn Fn() -> bool,
) -> Result<(), OfficeError> {
    let write_failed = |err: io::Error| {
        OfficeError::Internal(format!("A temporary copy couldn't be written ({err})"))
    };
    if !sanitize::is_ooxml(ext, bytes) {
        return std::fs::write(path, bytes).map_err(write_failed);
    }
    let file = std::fs::File::create(path).map_err(write_failed)?;
    let (writer, _cleaned) =
        sanitize::sanitize(bytes, io::BufWriter::new(file), &sanitize::LIMITS, stop).map_err(
            |err| match err {
                sanitize::SanitizeError::Stopped => OfficeError::Cancelled,
                err => OfficeError::Internal(format!(
                    "PDFoctopus checks Office files for links to other files and websites before \
                 Office opens them, and couldn't check this one. {}",
                    sentence(&err.detail())
                )),
            },
        )?;
    writer
        .into_inner()
        .map_err(|err| write_failed(err.into_error()))?;
    Ok(())
}

/// Converts an Office file (its bytes, and the name it had) to PDF. Blocking: run it off the
/// main thread.
pub fn convert(
    conversions: &Conversions,
    bytes: Vec<u8>,
    name: &str,
) -> Result<Vec<u8>, OfficeError> {
    let ext = office_extension(name).ok_or(OfficeError::UnknownType)?;
    let app = app_for_extension(&ext).ok_or(OfficeError::UnknownType)?;
    if !platform::SUPPORTED {
        return Err(OfficeError::NotSupported);
    }
    if bytes.len() > MAX_INPUT_BYTES {
        return Err(OfficeError::TooLarge);
    }
    inspect_input(app, &ext, &bytes)?;
    let running = conversions.start()?;

    let base = std::env::temp_dir();
    remove_stale_dirs(&base, STALE_AFTER);
    let dir = JobDir::create(&base).map_err(|err| {
        OfficeError::Internal(format!("A temporary folder couldn't be made ({err})"))
    })?;
    let stem = safe_stem(name);
    let input = dir.file(&stem, &ext);
    let output = dir.file(&stem, "pdf");

    let pdf = run_with_limit(
        app,
        running,
        TIME_LIMIT,
        move |job| {
            let deadline = Instant::now() + TIME_LIMIT;
            // Written (and cleaned) here, under the time limit, where Cancel reaches it.
            write_copy(&input, &ext, &bytes, &|| job.cancelled())?;
            drop(bytes);
            platform::export_pdf(app, &input, &output, &job, deadline)?;
            let pdf = std::fs::read(&output)
                .map_err(|_| OfficeError::Failed(app, "It didn't write a PDF.".to_string()))?;
            // The folder (the copy and the PDF) is deleted here, once Office has quit.
            drop(dir);
            Ok(pdf)
        },
        |pid, own_windows| platform::end_process(app, pid, own_windows),
    )?;
    if !pdf.starts_with(b"%PDF-") {
        return Err(OfficeError::Failed(
            app,
            "What it wrote isn't a PDF.".to_string(),
        ));
    }
    Ok(pdf)
}
