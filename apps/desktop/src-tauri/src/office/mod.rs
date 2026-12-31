// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Word, Excel and PowerPoint files to PDF with the Microsoft Office installed on the PC, fully
// offline. Windows only: Office is driven through COM automation in `com.rs`. Everything else
// (which app opens which file, the errors, the temporary folder, the time limit and
// cancelling) is plain Rust in this file, so it's built and tested on every platform; on
// other platforms `platform` is a stub that says conversion isn't supported.
//
// The web app sends the file's bytes (never a path), so a file opened from the Open dialog,
// dropped on the window or passed by "Open with" all go the same way, and Office only ever
// sees a copy in a folder of its own under the temporary folder: the original is never
// opened by Office, locked, or written to. The folder is deleted when the conversion ends.
// A Word, Excel or PowerPoint 2007+ copy is cleaned as it's written (`pdfoctopus_convert::ooxml`,
// in `crates/convert/src/ooxml.rs`), so Office doesn't follow its links to other files or the
// network.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::ser::SerializeStruct;
use serde::Serialize;

// Cleaning the copy of a 2007+ file of links, shared with the web app's conversion server
// (crates/convert), which does the same before LibreOffice opens a file.
pub use pdfoctopus_convert::ooxml as sanitize;
pub use pdfoctopus_convert::percent_decode;

#[cfg(windows)]
mod com;
pub mod commands;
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
/// How often the wait for Office looks at the clock and for a cancel.
const POLL: Duration = Duration::from_millis(100);
/// After a timeout or cancel, how long Office gets to close and the folder to be deleted
/// before the user is told. (The conversion still counts as running until it has.)
#[cfg(not(test))]
const CLEANUP_WAIT: Duration = Duration::from_secs(20);
#[cfg(test)]
const CLEANUP_WAIT: Duration = Duration::from_millis(300);
/// Temporary folders left by a conversion that never finished (the app was closed or
/// crashed) are deleted once they're this old.
const STALE_AFTER: Duration = Duration::from_hours(1);
/// Each conversion's temporary folder is named with this, the app's process id, and a
/// unique suffix.
const DIR_PREFIX: &str = "pdfoctopus-office-";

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

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OfficeError {
    /// Not Windows.
    NotSupported,
    /// Not a file Office converts, or the request didn't hold one.
    UnknownType,
    TooLarge,
    /// Another conversion is running.
    Busy,
    NotInstalled(OfficeApp),
    /// The user has the app open (PowerPoint runs only once, so its automation would be the
    /// user's own window). Left alone rather than changed under them.
    InUse(OfficeApp),
    PasswordProtected(OfficeApp),
    Corrupt(OfficeApp),
    Timeout(OfficeApp),
    Cancelled,
    /// Anything else Office reported, with its own words.
    Failed(OfficeApp, String),
    /// Something on our side (a temporary file couldn't be written, say).
    Internal(String),
}

impl OfficeError {
    /// What the web app checks for (apps/web/src/office/convert.ts).
    pub fn code(&self) -> &'static str {
        match self {
            OfficeError::NotSupported => "not-supported",
            OfficeError::UnknownType => "unknown-type",
            OfficeError::TooLarge => "too-large",
            OfficeError::Busy => "busy",
            OfficeError::NotInstalled(_) => "not-installed",
            OfficeError::InUse(_) => "in-use",
            OfficeError::PasswordProtected(_) => "password",
            OfficeError::Corrupt(_) => "corrupt",
            OfficeError::Timeout(_) => "timeout",
            OfficeError::Cancelled => "cancelled",
            OfficeError::Failed(..) | OfficeError::Internal(_) => "failed",
        }
    }

    fn app(&self) -> Option<OfficeApp> {
        match self {
            OfficeError::NotInstalled(app)
            | OfficeError::InUse(app)
            | OfficeError::PasswordProtected(app)
            | OfficeError::Corrupt(app)
            | OfficeError::Timeout(app)
            | OfficeError::Failed(app, _) => Some(*app),
            _ => None,
        }
    }

    /// What the user is told.
    pub fn message(&self) -> String {
        match self {
            OfficeError::NotSupported => {
                "Converting Word, Excel and PowerPoint files isn't available on this \
                platform yet. It works in the PDFoctopus desktop app on Windows with Microsoft \
                Office installed, and in the web app."
                    .to_string()
            }
            OfficeError::UnknownType => {
                "PDFoctopus can only convert Word, Excel and PowerPoint files.".to_string()
            }
            OfficeError::TooLarge => format!(
                "This file is too big to convert here (the limit is {} MB).",
                MAX_INPUT_BYTES / (1024 * 1024)
            ),
            OfficeError::Busy => "Another file is being converted, or Office is still stopping \
                after one. Wait for it to finish, or cancel it, then try again. If this keeps \
                happening, restart PDFoctopus."
                .to_string(),
            OfficeError::NotInstalled(app) => format!(
                "{} isn't installed on this PC, so PDFoctopus can't convert this {}. Open it in \
                 a program that can read it, and save or print it as a PDF there.",
                app.name(),
                app.kind()
            ),
            OfficeError::InUse(app) => format!(
                "{0} is open on this PC. Save your work and close {0}, then try again.",
                app.name()
            ),
            OfficeError::PasswordProtected(app) => format!(
                "This {} is protected with a password, so it can't be converted. Open it in {}, \
                 save a copy without the password, and convert that copy.",
                app.kind(),
                app.name()
            ),
            OfficeError::Corrupt(app) => format!(
                "{} couldn't open this file. It may be damaged, or not really a {}.",
                app.name(),
                app.kind()
            ),
            OfficeError::Timeout(app) => format!(
                "{} took longer than {}, so the conversion was stopped. Try again, or open the \
                 file in {} and save it as a PDF there.",
                app.name(),
                duration_text(TIME_LIMIT),
                app.name()
            ),
            OfficeError::Cancelled => "The conversion was cancelled.".to_string(),
            OfficeError::Failed(app, detail) => {
                format!(
                    "{} couldn't convert this file. {}",
                    app.name(),
                    sentence(detail)
                )
            }
            OfficeError::Internal(detail) => {
                format!("The file couldn't be converted. {}", sentence(detail))
            }
        }
    }
}

/// "5 minutes", "1 minute", "30 seconds".
fn duration_text(duration: Duration) -> String {
    let seconds = duration.as_secs();
    let (count, unit) = if seconds >= 60 && seconds.is_multiple_of(60) {
        (seconds / 60, "minute")
    } else {
        (seconds, "second")
    };
    format!("{count} {unit}{}", if count == 1 { "" } else { "s" })
}

/// `text`, trimmed and ending with a full stop.
fn sentence(text: &str) -> String {
    let text = text.trim();
    if text.ends_with(['.', '!', '?']) {
        text.to_string()
    } else {
        format!("{text}.")
    }
}

impl std::fmt::Display for OfficeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message())
    }
}

/// Sent to the web app as `{ code, message, app }`.
impl Serialize for OfficeError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut error = serializer.serialize_struct("OfficeError", 3)?;
        error.serialize_field("code", self.code())?;
        error.serialize_field("message", &self.message())?;
        error.serialize_field("app", &self.app())?;
        error.end()
    }
}

/// Where in a conversion a COM call failed, which says what an unknown error most likely is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    /// Starting Office and setting it up.
    Start,
    /// Opening the file.
    Open,
    /// Writing the PDF, closing, quitting.
    Export,
}

// HRESULTs, as u32 so they can be matched on every platform.
const REGDB_E_CLASSNOTREG: u32 = 0x8004_0154;
const CO_E_CLASSSTRING: u32 = 0x8004_01F3;
const CO_E_APPNOTFOUND: u32 = 0x8004_01F5;
const CO_E_SERVER_EXEC_FAILURE: u32 = 0x8008_0005;
const RPC_E_SERVERFAULT: u32 = 0x8001_0105;
const RPC_E_DISCONNECTED: u32 = 0x8001_0108;
const RPC_S_SERVER_UNAVAILABLE: u32 = 0x8007_06BA;
const RPC_S_CALL_FAILED: u32 = 0x8007_06BE;
const RPC_S_CALL_FAILED_DNE: u32 = 0x8007_06BF;
/// Word's own errors come as 0x800A0000 plus the error number: 5408, "The password is
/// incorrect", and 5792, "The file appears to be corrupted".
const WORD_BAD_PASSWORD: u32 = 0x800A_0000 + 5408;
const WORD_CORRUPT: u32 = 0x800A_0000 + 5792;

/// Words in Office's (English) error messages that say a password stopped it. Office in other
/// languages is caught by the error numbers, by checking the file first (`inspect_input`),
/// and by an unknown error while opening being reported as a damaged file.
const PASSWORD_WORDS: &[&str] = &["password", "encrypted"];
const CORRUPT_WORDS: &[&str] = &[
    "corrupt",
    "damaged",
    "unreadable",
    "not valid",
    "recognizable format",
    "can't read",
    "cannot read",
    "trying to open",
];

/// What a failed COM call means for the user: `code` is its HRESULT (or the code in Office's
/// exception), `description` Office's own message.
pub fn classify_failure(app: OfficeApp, stage: Stage, code: u32, description: &str) -> OfficeError {
    match code {
        REGDB_E_CLASSNOTREG | CO_E_CLASSSTRING | CO_E_APPNOTFOUND => {
            return OfficeError::NotInstalled(app)
        }
        CO_E_SERVER_EXEC_FAILURE => {
            return OfficeError::Failed(app, format!("{} could not be started.", app.name()))
        }
        RPC_E_SERVERFAULT
        | RPC_E_DISCONNECTED
        | RPC_S_SERVER_UNAVAILABLE
        | RPC_S_CALL_FAILED
        | RPC_S_CALL_FAILED_DNE => {
            return OfficeError::Failed(app, format!("{} stopped unexpectedly.", app.name()))
        }
        WORD_BAD_PASSWORD if app == OfficeApp::Word => return OfficeError::PasswordProtected(app),
        WORD_CORRUPT if app == OfficeApp::Word => return OfficeError::Corrupt(app),
        _ => {}
    }
    let text = description.to_lowercase();
    if stage == Stage::Open && PASSWORD_WORDS.iter().any(|word| text.contains(word)) {
        return OfficeError::PasswordProtected(app);
    }
    if stage == Stage::Open || CORRUPT_WORDS.iter().any(|word| text.contains(word)) {
        return OfficeError::Corrupt(app);
    }
    let detail = description.trim();
    if detail.is_empty() {
        OfficeError::Failed(app, format!("Error 0x{code:08X}"))
    } else {
        OfficeError::Failed(app, detail.to_string())
    }
}

/// Compound File (OLE2) files: the old binary formats, and Office's encrypted files.
const CFB_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const ZIP_MAGIC: [u8; 4] = *b"PK\x03\x04";

/// Formats that are ZIP files when they aren't encrypted.
fn zip_based(ext: &str) -> bool {
    matches!(
        ext,
        "docx"
            | "docm"
            | "xlsx"
            | "xlsm"
            | "xlsb"
            | "pptx"
            | "pptm"
            | "ppsx"
            | "odt"
            | "ods"
            | "odp"
    )
}

/// Whether a Compound File has a stream or storage called `name`: its directory entry (128
/// bytes, starting on a 128-byte boundary) begins with the name in UTF-16 and holds the
/// name's length in bytes, with its terminating zero, at offset 64.
fn has_cfb_entry(bytes: &[u8], name: &str) -> bool {
    let pattern: Vec<u8> = name
        .encode_utf16()
        .chain([0])
        .flat_map(u16::to_le_bytes)
        .collect();
    let Ok(length) = u16::try_from(pattern.len()) else {
        return false;
    };
    bytes
        .as_chunks::<128>()
        .0
        .iter()
        .any(|entry| entry.starts_with(&pattern) && entry[64..66] == length.to_le_bytes())
}

/// Checks the file before Office is started, for the problems that can be seen from its first
/// bytes: an empty or obviously broken file, and the ways Office stores password-protected
/// files (a Word, Excel or PowerPoint 2007+ file with an open password is a Compound File
/// with an `EncryptionInfo` stream instead of a ZIP; PowerPoint 97-2003 adds
/// `EncryptedSummary`). Other encrypted files are caught when Office refuses to open them.
pub fn inspect_input(app: OfficeApp, ext: &str, bytes: &[u8]) -> Result<(), OfficeError> {
    if bytes.is_empty() {
        return Err(OfficeError::Corrupt(app));
    }
    let compound = bytes.starts_with(&CFB_MAGIC);
    if compound
        && (has_cfb_entry(bytes, "EncryptionInfo") || has_cfb_entry(bytes, "EncryptedSummary"))
    {
        return Err(OfficeError::PasswordProtected(app));
    }
    if zip_based(ext) && !compound && !bytes.starts_with(&ZIP_MAGIC) {
        return Err(OfficeError::Corrupt(app));
    }
    Ok(())
}

/// A file name Office can save under on Windows, from the name the user's file had (so the PDF
/// Office makes carries it where it uses the file name): no folders, no characters Windows
/// refuses, no reserved device name, at most 80 characters, and never empty.
pub fn safe_stem(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let stem = match base.rfind('.') {
        Some(dot) if dot > 0 => &base[..dot],
        _ => base,
    };
    let cleaned: String = stem
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .take(80)
        .collect();
    let cleaned = cleaned.trim().trim_end_matches(['.', ' ']).to_string();
    if cleaned.is_empty() {
        return "document".to_string();
    }
    let device = cleaned.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((device.starts_with("COM") || device.starts_with("LPT"))
            && device.len() == 4
            && device.as_bytes()[3].is_ascii_digit());
    if reserved {
        format!("_{cleaned}")
    } else {
        cleaned
    }
}

static DIR_COUNTER: AtomicU64 = AtomicU64::new(0);

/// A conversion's own folder under the temporary folder, deleted (with everything in it)
/// when dropped.
pub struct JobDir {
    path: PathBuf,
}

impl JobDir {
    pub fn create(base: &Path) -> io::Result<Self> {
        Self::create_named(base, DIR_PREFIX)
    }

    /// A folder named `prefix`, the app's process id and a unique suffix (`remove_stale_dirs_named`
    /// finds those another run left behind).
    pub fn create_named(base: &Path, prefix: &str) -> io::Result<Self> {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |time| time.as_nanos());
        let count = DIR_COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = base.join(format!("{prefix}{}-{nanos:x}-{count}", std::process::id()));
        // Fails if it exists: the folder is always a new, empty one.
        std::fs::create_dir(&path)?;
        Ok(Self { path })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn file(&self, stem: &str, ext: &str) -> PathBuf {
        self.path.join(format!("{stem}.{ext}"))
    }
}

impl Drop for JobDir {
    fn drop(&mut self) {
        // Office can hold the files for a moment after it has closed them.
        for _ in 0..10 {
            match std::fs::remove_dir_all(&self.path) {
                Ok(()) => return,
                Err(err) if err.kind() == io::ErrorKind::NotFound => return,
                Err(_) => std::thread::sleep(Duration::from_millis(200)),
            }
        }
    }
}

/// Deletes the folders conversions left in `base` when the app was closed or crashed during
/// one: only folders named by `JobDir`, not this process's own, and only once they're older
/// than `older_than` (another copy of the app may be converting).
pub fn remove_stale_dirs(base: &Path, older_than: Duration) {
    remove_stale_dirs_named(base, DIR_PREFIX, older_than);
}

/// `remove_stale_dirs` for the folders `JobDir::create_named` made with `prefix`.
pub fn remove_stale_dirs_named(base: &Path, prefix: &str, older_than: Duration) {
    let Ok(entries) = std::fs::read_dir(base) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(rest) = name.to_str().and_then(|name| name.strip_prefix(prefix)) else {
            continue;
        };
        if rest
            .split('-')
            .next()
            .and_then(|pid| pid.parse::<u32>().ok())
            == Some(std::process::id())
        {
            continue;
        }
        // A folder, not a link to one (`file_type` doesn't follow links).
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let old = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age >= older_than);
        if old {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// One conversion: whether it has been cancelled (or timed out), and the Office process it
/// started, if any, so a call that never returns (a dialog nobody can see) can be ended.
#[derive(Default)]
pub struct Job {
    cancelled: AtomicBool,
    process: Mutex<Option<u32>>,
    /// The main windows of that process that the conversion itself showed (PowerPoint can't
    /// hide its own), told apart from a window the user opened in it.
    own_windows: Mutex<Vec<isize>>,
}

impl Job {
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    pub fn cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    /// Only set for an Office process this conversion started itself.
    pub fn set_process(&self, pid: u32) {
        if let Ok(mut process) = self.process.lock() {
            *process = Some(pid);
        }
    }

    fn process(&self) -> Option<u32> {
        self.process.lock().ok().and_then(|process| *process)
    }

    pub fn add_own_windows(&self, windows: &[isize]) {
        if let Ok(mut own) = self.own_windows.lock() {
            for window in windows {
                if !own.contains(window) {
                    own.push(*window);
                }
            }
        }
    }

    pub fn own_windows(&self) -> Vec<isize> {
        self.own_windows.lock().map_or_default(|own| own.clone())
    }
}

/// Whether a main Office window is showing that isn't one of the conversion's own: someone is
/// using that Office, so it's left running.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn someone_elses_window(shown: &[isize], own: &[isize]) -> bool {
    shown.iter().any(|window| !own.contains(window))
}

/// What Office says about itself once the conversion's file is closed.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Clone, Copy, Debug)]
pub struct Usage {
    pub visible: bool,
    pub open_files: i64,
}

/// Whether to leave Office running at the end instead of quitting it: someone else's window is
/// showing, files are still open, it's visible and the conversion didn't make it so, or it
/// can't say (`None`: unknown counts as in use).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn leave_running(others_window: bool, usage: Option<Usage>, made_visible: bool) -> bool {
    match usage {
        None => true,
        Some(usage) => others_window || usage.open_files > 0 || (usage.visible && !made_visible),
    }
}

/// The conversion running, if any (one at a time: Office is slow enough with one). A
/// conversion counts as running until its worker thread has finished, even after a timeout or
/// cancel has been reported: a new one can't start while Office may still be stopping.
#[derive(Default)]
pub struct Conversions {
    current: Arc<Mutex<Option<Arc<Job>>>>,
}

/// Marks a conversion as running until dropped. `run_with_limit` hands it to the worker
/// thread, which drops it when it ends.
pub struct Running {
    current: Arc<Mutex<Option<Arc<Job>>>>,
    job: Arc<Job>,
}

impl Drop for Running {
    fn drop(&mut self) {
        if let Ok(mut current) = self.current.lock() {
            if current
                .as_ref()
                .is_some_and(|job| Arc::ptr_eq(job, &self.job))
            {
                *current = None;
            }
        }
    }
}

impl Conversions {
    /// Registers a new conversion, or fails with `Busy` while one is running.
    pub fn start(&self) -> Result<Running, OfficeError> {
        let mut current = self
            .current
            .lock()
            .map_err(|_| OfficeError::Internal("state lock poisoned".to_string()))?;
        if current.is_some() {
            return Err(OfficeError::Busy);
        }
        let job = Arc::new(Job::default());
        *current = Some(job.clone());
        Ok(Running {
            current: self.current.clone(),
            job,
        })
    }

    /// Cancels the conversion running, if there is one.
    pub fn cancel(&self) -> bool {
        match self.current.lock().ok().and_then(|current| current.clone()) {
            Some(job) => {
                job.cancel();
                true
            }
            None => false,
        }
    }
}

/// Why `run_job` stopped waiting for the work.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Halt {
    Cancelled,
    Timeout,
    /// The worker ended without an answer (it panicked).
    Vanished,
    /// The worker thread couldn't be started, with the system's reason. Nothing ran.
    NotStarted(String),
}

/// The worker thread's stack. MuPDF (PDF to Word, `crate::word`) can recurse deeply through
/// nested drawings; 8 MB is what a main thread gets on Linux.
const WORKER_STACK: usize = 8 * 1024 * 1024;

/// Runs `work` on a thread of its own named `name` and waits for it for at most `limit`, or
/// until the job is cancelled. Then the work is told to stop (`Job::cancelled`), `stop` ends
/// the process the job started (which ends a call that would never return), the work gets a
/// little longer to clean up, and the answer is `halted` with the reason. The job stays
/// `running` until the work has really ended, however long that takes.
pub fn run_job<T: Send + 'static, E: Send + 'static>(
    name: &str,
    running: Running,
    limit: Duration,
    work: impl FnOnce(Arc<Job>) -> Result<T, E> + Send + 'static,
    stop: impl Fn(u32, &[isize]),
    halted: impl Fn(Halt) -> E,
) -> Result<T, E> {
    let (sender, receiver) = mpsc::channel();
    let job = running.job.clone();
    let worker_job = job.clone();
    let spawned = std::thread::Builder::new()
        .name(name.to_string())
        .stack_size(WORKER_STACK)
        .spawn(move || {
            let result = work(worker_job);
            // Free the slot before answering, so the next conversion can start at once.
            drop(running);
            let _ = sender.send(result);
        });
    if let Err(err) = spawned {
        return Err(halted(Halt::NotStarted(err.to_string())));
    }
    let deadline = Instant::now() + limit;
    let reason = loop {
        match receiver.recv_timeout(POLL) {
            Ok(result) => return result,
            Err(RecvTimeoutError::Disconnected) => return Err(halted(Halt::Vanished)),
            Err(RecvTimeoutError::Timeout) => {}
        }
        if job.cancelled() {
            break Halt::Cancelled;
        }
        if Instant::now() >= deadline {
            break Halt::Timeout;
        }
    };
    job.cancel();
    if let Some(pid) = job.process() {
        stop(pid, &job.own_windows());
    }
    let _ = receiver.recv_timeout(CLEANUP_WAIT);
    Err(halted(reason))
}

/// Runs `work` on a thread of its own (COM objects belong to the thread that made them) and
/// waits for it for at most `limit`, or until the job is cancelled. Then the work is told to
/// stop, `stop` ends the Office process the job started (which ends a call that would never
/// return), and the work gets a little longer to close Office and delete its files. The
/// conversion stays `running` until the work has really ended, however long that takes.
pub fn run_with_limit<T: Send + 'static>(
    app: OfficeApp,
    running: Running,
    limit: Duration,
    work: impl FnOnce(Arc<Job>) -> Result<T, OfficeError> + Send + 'static,
    stop: impl Fn(u32, &[isize]),
) -> Result<T, OfficeError> {
    run_job(
        "office-to-pdf",
        running,
        limit,
        work,
        stop,
        |halt| match halt {
            Halt::Cancelled => OfficeError::Cancelled,
            Halt::Timeout => OfficeError::Timeout(app),
            Halt::Vanished => {
                OfficeError::Failed(app, "The conversion stopped unexpectedly.".to_string())
            }
            // As before run_job: the thread's error, as an internal one.
            Halt::NotStarted(err) => OfficeError::Internal(err),
        },
    )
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

/// Which Office apps can convert on this PC, for the web app to offer only those.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "one answer for each app, in the shape the web app reads"
)]
pub struct Availability {
    pub supported: bool,
    pub word: bool,
    pub excel: bool,
    pub powerpoint: bool,
}

pub fn availability() -> Availability {
    let installed = |app| installed_with(app, platform::read_class_value);
    Availability {
        supported: platform::SUPPORTED,
        word: installed(OfficeApp::Word),
        excel: installed(OfficeApp::Excel),
        powerpoint: installed(OfficeApp::PowerPoint),
    }
}

/// Whether `app` is installed, from the registry (without starting it): its `ProgID` names a
/// class whose `LocalServer32`, the program COM starts, is a file that exists. `read` returns
/// the default value of a key under `HKEY_CLASSES_ROOT`. A left-over registration from an
/// uninstalled Office points at a program that's gone.
pub fn installed_with(app: OfficeApp, read: impl Fn(&str) -> Option<String>) -> bool {
    let Some(clsid) = read(&format!("{}\\CLSID", app.prog_id())) else {
        return false;
    };
    let clsid = clsid.trim();
    let well_formed = clsid.len() == 38
        && clsid.starts_with('{')
        && clsid.ends_with('}')
        && clsid[1..37]
            .chars()
            .all(|c| c.is_ascii_hexdigit() || c == '-');
    if !well_formed {
        return false;
    }
    read(&format!("CLSID\\{clsid}\\LocalServer32"))
        .and_then(|command| server_exe(&command))
        .is_some_and(|exe| exe.is_file())
}

/// The program in a `LocalServer32` command line: quoted, or (as Office writes it) unquoted
/// with spaces in the path and arguments after the ".exe".
pub fn server_exe(command: &str) -> Option<PathBuf> {
    let command = command.trim();
    if let Some(rest) = command.strip_prefix('"') {
        let end = rest.find('"')?;
        return Some(PathBuf::from(&rest[..end]));
    }
    let end = command.to_ascii_lowercase().find(".exe")? + 4;
    Some(PathBuf::from(&command[..end]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extensions_map_to_their_office_app() {
        assert_eq!(app_for_extension("docx"), Some(OfficeApp::Word));
        assert_eq!(app_for_extension("DOC"), Some(OfficeApp::Word));
        assert_eq!(app_for_extension("rtf"), Some(OfficeApp::Word));
        assert_eq!(app_for_extension("odt"), Some(OfficeApp::Word));
        assert_eq!(app_for_extension("xlsx"), Some(OfficeApp::Excel));
        assert_eq!(app_for_extension("ods"), Some(OfficeApp::Excel));
        assert_eq!(app_for_extension("pptx"), Some(OfficeApp::PowerPoint));
        assert_eq!(app_for_extension("odp"), Some(OfficeApp::PowerPoint));
        assert_eq!(app_for_extension("pdf"), None);
        assert_eq!(app_for_extension("csv"), None);
        assert_eq!(app_for_extension(""), None);
        // Every extension is listed once, in lower case.
        for (i, (ext, _)) in EXTENSIONS.iter().enumerate() {
            assert_eq!(*ext, ext.to_ascii_lowercase());
            assert!(EXTENSIONS[i + 1..].iter().all(|(other, _)| other != ext));
        }
    }

    #[test]
    fn extensions_come_from_the_file_name() {
        assert_eq!(office_extension("Report.DOCX"), Some("docx".to_string()));
        assert_eq!(
            office_extension("budget 2026.xlsx"),
            Some("xlsx".to_string())
        );
        assert_eq!(office_extension("a.b.pptx"), Some("pptx".to_string()));
        assert_eq!(office_extension("docx"), None);
        assert_eq!(office_extension("Report.pdf"), None);
        assert_eq!(office_extension("Report.docx.exe"), None);
    }

    #[test]
    fn errors_have_a_code_and_a_message() {
        let errors = [
            (OfficeError::NotSupported, "not-supported"),
            (OfficeError::UnknownType, "unknown-type"),
            (OfficeError::TooLarge, "too-large"),
            (OfficeError::Busy, "busy"),
            (OfficeError::NotInstalled(OfficeApp::Excel), "not-installed"),
            (OfficeError::InUse(OfficeApp::PowerPoint), "in-use"),
            (OfficeError::PasswordProtected(OfficeApp::Word), "password"),
            (OfficeError::Corrupt(OfficeApp::Word), "corrupt"),
            (OfficeError::Timeout(OfficeApp::Word), "timeout"),
            (OfficeError::Cancelled, "cancelled"),
            (OfficeError::Failed(OfficeApp::Word, "x".into()), "failed"),
            (OfficeError::Internal("x".into()), "failed"),
        ];
        for (error, code) in errors {
            assert_eq!(error.code(), code);
            let message = error.message();
            assert!(message.ends_with('.'), "{message}");
        }
        assert!(OfficeError::NotInstalled(OfficeApp::Excel)
            .message()
            .starts_with("Microsoft Excel isn't installed"));
        assert!(OfficeError::Timeout(OfficeApp::Word)
            .message()
            .contains("5 minutes"));
        let json =
            serde_json::to_value(OfficeError::PasswordProtected(OfficeApp::PowerPoint)).unwrap();
        assert_eq!(json["code"], "password");
        assert_eq!(json["app"], "powerpoint");
        assert!(json["message"]
            .as_str()
            .unwrap()
            .contains("PowerPoint presentation is protected with a password"));
        assert_eq!(
            serde_json::to_value(OfficeError::Busy).unwrap()["app"],
            serde_json::Value::Null
        );
        assert_eq!(
            OfficeError::Failed(OfficeApp::Excel, "  Out of memory ".into()).message(),
            "Microsoft Excel couldn't convert this file. Out of memory."
        );
    }

    #[test]
    fn office_failures_are_told_apart() {
        use OfficeApp::*;
        // Office isn't installed, or won't start.
        assert_eq!(
            classify_failure(Word, Stage::Start, REGDB_E_CLASSNOTREG, ""),
            OfficeError::NotInstalled(Word)
        );
        assert_eq!(
            classify_failure(
                Excel,
                Stage::Start,
                CO_E_CLASSSTRING,
                "Invalid class string"
            ),
            OfficeError::NotInstalled(Excel)
        );
        assert_eq!(
            classify_failure(Excel, Stage::Start, CO_E_SERVER_EXEC_FAILURE, ""),
            OfficeError::Failed(Excel, "Microsoft Excel could not be started.".into())
        );
        // Word's own error numbers, in any language.
        assert_eq!(
            classify_failure(
                Word,
                Stage::Open,
                WORD_BAD_PASSWORD,
                "Das Kennwort ist falsch."
            ),
            OfficeError::PasswordProtected(Word)
        );
        assert_eq!(
            classify_failure(Word, Stage::Open, WORD_CORRUPT, ""),
            OfficeError::Corrupt(Word)
        );
        // Excel says both with error 1004; its words tell them apart.
        let excel_1004 = 0x800A_03EC;
        assert_eq!(
            classify_failure(
                Excel,
                Stage::Open,
                excel_1004,
                "The password you supplied is not correct."
            ),
            OfficeError::PasswordProtected(Excel)
        );
        assert_eq!(
            classify_failure(
                Excel,
                Stage::Open,
                excel_1004,
                "Excel cannot open the file because the file format or file extension is not valid."
            ),
            OfficeError::Corrupt(Excel)
        );
        // Anything else while opening: most likely the file.
        assert_eq!(
            classify_failure(
                PowerPoint,
                Stage::Open,
                0x8004_8004,
                "Presentations.Open : Fehler"
            ),
            OfficeError::Corrupt(PowerPoint)
        );
        // Office crashed, or was ended.
        assert_eq!(
            classify_failure(PowerPoint, Stage::Open, RPC_S_SERVER_UNAVAILABLE, ""),
            OfficeError::Failed(
                PowerPoint,
                "Microsoft PowerPoint stopped unexpectedly.".into()
            )
        );
        // While exporting, Office's words are passed on.
        assert_eq!(
            classify_failure(Excel, Stage::Export, excel_1004, "Document not saved."),
            OfficeError::Failed(Excel, "Document not saved.".into())
        );
        assert_eq!(
            classify_failure(Word, Stage::Export, 0x8000_4005, " "),
            OfficeError::Failed(Word, "Error 0x80004005".into())
        );
        // "password" in an export error isn't a protected file.
        assert!(matches!(
            classify_failure(Word, Stage::Export, 0x8000_4005, "password"),
            OfficeError::Failed(..)
        ));
    }

    /// A minimal Compound File: the header sector, then one directory sector naming `streams`.
    fn compound_file(streams: &[&str]) -> Vec<u8> {
        let mut bytes = CFB_MAGIC.to_vec();
        bytes.resize(512, 0);
        for name in ["Root Entry"].iter().chain(streams) {
            let mut entry: Vec<u8> = name.encode_utf16().flat_map(u16::to_le_bytes).collect();
            let length = u16::try_from(entry.len() + 2).unwrap();
            entry.resize(64, 0);
            entry.extend(length.to_le_bytes());
            entry.resize(128, 0);
            bytes.extend(entry);
        }
        bytes
    }

    #[test]
    fn password_protected_and_broken_files_are_seen_before_office_starts() {
        use OfficeApp::*;
        let encrypted = compound_file(&["EncryptionInfo", "EncryptedPackage"]);
        assert_eq!(
            inspect_input(Word, "docx", &encrypted),
            Err(OfficeError::PasswordProtected(Word))
        );
        assert_eq!(
            inspect_input(Excel, "xlsx", &encrypted),
            Err(OfficeError::PasswordProtected(Excel))
        );
        assert_eq!(
            inspect_input(PowerPoint, "ppt", &compound_file(&["EncryptedSummary"])),
            Err(OfficeError::PasswordProtected(PowerPoint))
        );
        // An ordinary old-style file.
        assert_eq!(
            inspect_input(Word, "doc", &compound_file(&["WordDocument", "1Table"])),
            Ok(())
        );
        // The name somewhere other than a directory entry (in the text, say) doesn't count.
        let mut text = compound_file(&["WordDocument"]);
        text.extend([0; 3]);
        text.extend("EncryptionInfo".encode_utf16().flat_map(u16::to_le_bytes));
        assert_eq!(inspect_input(Word, "doc", &text), Ok(()));
        // A ZIP-based file that isn't a ZIP, or is empty.
        assert_eq!(
            inspect_input(Word, "docx", b"<html>not a document</html>"),
            Err(OfficeError::Corrupt(Word))
        );
        assert_eq!(
            inspect_input(Excel, "xls", b""),
            Err(OfficeError::Corrupt(Excel))
        );
        assert_eq!(inspect_input(Word, "docx", b"PK\x03\x04rest"), Ok(()));
        // RTF and old formats are left to Office (Word opens an RTF saved as .doc).
        assert_eq!(inspect_input(Word, "doc", b"{\\rtf1 hello}"), Ok(()));
        assert_eq!(inspect_input(Word, "rtf", b"{\\rtf1 hello}"), Ok(()));
    }

    #[test]
    fn temporary_file_names_are_safe() {
        assert_eq!(safe_stem("Quarterly report.docx"), "Quarterly report");
        assert_eq!(
            safe_stem("Zürich – Präsentation.pptx"),
            "Zürich – Präsentation"
        );
        assert_eq!(safe_stem("C:\\Users\\me\\a.xlsx"), "a");
        assert_eq!(safe_stem("../../evil.docx"), "evil");
        assert_eq!(safe_stem("a<b>c:d\"e|f?g*h.docx"), "a_b_c_d_e_f_g_h");
        assert_eq!(safe_stem("tab\there.docx"), "tab_here");
        assert_eq!(safe_stem("trailing. .docx"), "trailing");
        assert_eq!(safe_stem(".docx"), ".docx");
        assert_eq!(safe_stem("..docx"), "document");
        assert_eq!(safe_stem(""), "document");
        assert_eq!(safe_stem("CON.docx"), "_CON");
        assert_eq!(safe_stem("com1.xlsx"), "_com1");
        assert_eq!(safe_stem("nul.tar.docx"), "_nul.tar");
        assert_eq!(safe_stem("COMMENTS.docx"), "COMMENTS");
        assert_eq!(safe_stem(&format!("{}.docx", "x".repeat(300))).len(), 80);
    }

    #[test]
    fn file_names_are_percent_decoded() {
        assert_eq!(
            percent_decode("Z%C3%BCrich%20report.docx").as_deref(),
            Some("Zürich report.docx")
        );
        assert_eq!(percent_decode("plain.xlsx").as_deref(), Some("plain.xlsx"));
        assert_eq!(percent_decode("bad%2"), None);
        assert_eq!(percent_decode("bad%zz"), None);
        assert_eq!(percent_decode("%FF"), None);
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "pdfoctopus-test-office-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn each_conversion_gets_a_new_folder_that_is_deleted_afterwards() {
        let base = scratch("jobdir");
        let first = JobDir::create(&base).unwrap();
        let second = JobDir::create(&base).unwrap();
        assert_ne!(first.path(), second.path());
        assert!(first.path().starts_with(&base));
        let input = first.file("Report", "docx");
        assert_eq!(input.parent(), Some(first.path()));
        assert_eq!(input.file_name().unwrap(), "Report.docx");
        std::fs::write(&input, b"x").unwrap();
        std::fs::write(first.file("Report", "pdf"), b"%PDF-").unwrap();
        let path = first.path().to_path_buf();
        drop(first);
        assert!(!path.exists());
        drop(second);
        assert_eq!(std::fs::read_dir(&base).unwrap().count(), 0);
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn only_old_folders_of_other_runs_are_cleaned_up() {
        let base = scratch("stale");
        let other_run = base.join(format!("{DIR_PREFIX}1-abc-0"));
        let this_run = base.join(format!("{DIR_PREFIX}{}-abc-0", std::process::id()));
        let not_ours = base.join("something-else");
        for dir in [&other_run, &this_run, &not_ours] {
            std::fs::create_dir(dir).unwrap();
            std::fs::write(dir.join("file"), b"x").unwrap();
        }
        let a_file = base.join(format!("{DIR_PREFIX}2-abc-0"));
        std::fs::write(&a_file, b"x").unwrap();
        // Too new to be touched.
        remove_stale_dirs(&base, Duration::from_secs(3600));
        assert!(other_run.exists());
        remove_stale_dirs(&base, Duration::ZERO);
        assert!(!other_run.exists());
        assert!(this_run.exists());
        assert!(not_ours.exists());
        assert!(a_file.exists());
        std::fs::remove_dir_all(&base).unwrap();
    }

    /// A conversion slot of its own, for a test.
    fn slot() -> (Arc<Conversions>, Running, Arc<Job>) {
        let conversions = Arc::new(Conversions::default());
        let running = conversions.start().unwrap();
        let job = running.job.clone();
        (conversions, running, job)
    }

    #[test]
    fn a_conversion_returns_what_the_work_returns() {
        let (conversions, running, _) = slot();
        let result = run_with_limit(
            OfficeApp::Word,
            running,
            Duration::from_secs(10),
            |_| Ok(vec![1, 2, 3]),
            |_, _| panic!("nothing to stop"),
        );
        assert_eq!(result, Ok(vec![1, 2, 3]));
        // Free again as soon as the answer is in.
        let running = conversions.start().unwrap();
        let result: Result<(), _> = run_with_limit(
            OfficeApp::Word,
            running,
            Duration::from_secs(10),
            |_| Err(OfficeError::Corrupt(OfficeApp::Word)),
            |_, _| {},
        );
        assert_eq!(result, Err(OfficeError::Corrupt(OfficeApp::Word)));
        let running = conversions.start().unwrap();
        let result: Result<(), _> = run_with_limit(
            OfficeApp::Word,
            running,
            Duration::from_secs(10),
            |_| panic!("Office went away"),
            |_, _| {},
        );
        assert!(matches!(
            result,
            Err(OfficeError::Failed(OfficeApp::Word, _))
        ));
        assert!(conversions.start().is_ok());
    }

    /// Work that hangs like a COM call stuck behind an invisible dialog: it returns only once
    /// its "Office process" is ended.
    fn hanging_work(
        ended: Arc<AtomicBool>,
    ) -> impl FnOnce(Arc<Job>) -> Result<(), OfficeError> + Send + 'static {
        move |job: Arc<Job>| {
            job.set_process(4242);
            job.add_own_windows(&[7, 8]);
            job.add_own_windows(&[8]);
            while !ended.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(OfficeError::Failed(OfficeApp::Excel, "disconnected".into()))
        }
    }

    #[test]
    fn a_conversion_that_takes_too_long_is_stopped() {
        let (_conversions, running, job) = slot();
        let ended = Arc::new(AtomicBool::new(false));
        let stopped = Arc::new(Mutex::new(Vec::new()));
        let start = Instant::now();
        let result = run_with_limit(
            OfficeApp::Excel,
            running,
            Duration::from_millis(300),
            hanging_work(ended.clone()),
            {
                let (ended, stopped) = (ended.clone(), stopped.clone());
                move |pid, own: &[isize]| {
                    assert_eq!(own, [7, 8]);
                    stopped.lock().unwrap().push(pid);
                    ended.store(true, Ordering::SeqCst);
                }
            },
        );
        assert_eq!(result, Err(OfficeError::Timeout(OfficeApp::Excel)));
        assert_eq!(*stopped.lock().unwrap(), vec![4242]);
        assert!(job.cancelled());
        assert!(start.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn a_conversion_can_be_cancelled() {
        let conversions = Arc::new(Conversions::default());
        assert!(!conversions.cancel());
        let running = conversions.start().unwrap();
        // One at a time.
        assert_eq!(conversions.start().err(), Some(OfficeError::Busy));
        let ended = Arc::new(AtomicBool::new(false));
        let canceller = {
            let conversions = conversions.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(200));
                assert!(conversions.cancel());
            })
        };
        let result = run_with_limit(
            OfficeApp::Word,
            running,
            Duration::from_secs(60),
            hanging_work(ended.clone()),
            {
                let ended = ended.clone();
                move |_, _: &[isize]| ended.store(true, Ordering::SeqCst)
            },
        );
        canceller.join().unwrap();
        assert_eq!(result, Err(OfficeError::Cancelled));
        assert!(ended.load(Ordering::SeqCst));
        // The work has ended (within the cleanup wait): the next one can start.
        assert!(conversions.start().is_ok());
    }

    #[test]
    fn a_stuck_conversion_keeps_new_ones_out_until_it_ends() {
        // No Office process to end (it couldn't be stopped), and the work doesn't notice the
        // cancel: the wait still ends, but the slot stays taken until the work really ends.
        let (conversions, running, _) = slot();
        let release = Arc::new(AtomicBool::new(false));
        let result: Result<(), _> = run_with_limit(
            OfficeApp::PowerPoint,
            running,
            Duration::from_millis(100),
            {
                let release = release.clone();
                move |_| {
                    while !release.load(Ordering::SeqCst) {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(OfficeError::Cancelled)
                }
            },
            |_, _| panic!("no process to end"),
        );
        assert_eq!(result, Err(OfficeError::Timeout(OfficeApp::PowerPoint)));
        assert_eq!(conversions.start().err(), Some(OfficeError::Busy));
        release.store(true, Ordering::SeqCst);
        let start = Instant::now();
        while conversions.start().is_err() {
            assert!(start.elapsed() < Duration::from_secs(5));
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn only_someone_elses_window_counts() {
        // PowerPoint shows the conversion's own window: that one doesn't keep it running.
        assert!(!someone_elses_window(&[], &[]));
        assert!(!someone_elses_window(&[11], &[11, 12]));
        assert!(someone_elses_window(&[11, 13], &[11, 12]));
        assert!(someone_elses_window(&[13], &[]));
    }

    #[test]
    fn office_is_left_running_only_for_someone_else() {
        let idle = Usage {
            visible: false,
            open_files: 0,
        };
        let open = Usage {
            visible: false,
            open_files: 1,
        };
        let visible = Usage {
            visible: true,
            open_files: 0,
        };
        assert!(!leave_running(false, Some(idle), false));
        assert!(leave_running(true, Some(idle), false));
        assert!(leave_running(false, Some(open), true));
        assert!(leave_running(false, Some(visible), false));
        // Visible only because the conversion made it so (PowerPoint): quit.
        assert!(!leave_running(false, Some(visible), true));
        // Office can't say: unknown counts as in use.
        assert!(leave_running(false, None, false));
        assert!(leave_running(false, None, true));
    }

    #[test]
    fn durations_read_naturally() {
        assert_eq!(duration_text(Duration::from_secs(300)), "5 minutes");
        assert_eq!(duration_text(Duration::from_secs(60)), "1 minute");
        assert_eq!(duration_text(Duration::from_secs(30)), "30 seconds");
        assert_eq!(duration_text(Duration::from_secs(90)), "90 seconds");
        assert_eq!(duration_text(Duration::from_secs(1)), "1 second");
    }

    #[test]
    fn conversion_checks_come_first() {
        let conversions = Conversions::default();
        assert_eq!(
            convert(&conversions, b"x".to_vec(), "notes.txt"),
            Err(OfficeError::UnknownType)
        );
        if !platform::SUPPORTED {
            assert_eq!(
                convert(&conversions, b"PK\x03\x04".to_vec(), "Report.docx"),
                Err(OfficeError::NotSupported)
            );
        }
    }

    #[test]
    fn office_is_found_from_its_registration() {
        let dir = scratch("registry");
        let exe = dir.join("WINWORD.EXE");
        std::fs::write(&exe, b"MZ").unwrap();
        let exe = exe.to_str().unwrap().to_string();
        let clsid = "{000209FF-0000-0000-C000-000000000046}";
        let registry = |exe: String| {
            move |key: &str| match key {
                "Word.Application\\CLSID" => Some(clsid.to_string()),
                "CLSID\\{000209FF-0000-0000-C000-000000000046}\\LocalServer32" => {
                    Some(format!("{exe} /Automation"))
                }
                _ => None,
            }
        };
        assert!(installed_with(OfficeApp::Word, registry(exe.clone())));
        assert!(!installed_with(OfficeApp::Excel, registry(exe.clone())));
        // Registered, but the program is gone (Office was uninstalled).
        assert!(!installed_with(
            OfficeApp::Word,
            registry("/nowhere/WINWORD.EXE".to_string())
        ));
        // Not a class id.
        assert!(!installed_with(OfficeApp::Word, |_| Some(
            "nonsense".to_string()
        )));
        assert!(!installed_with(OfficeApp::Word, |_| None));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_program_is_read_from_the_command_line() {
        assert_eq!(
            server_exe(
                "C:\\Program Files\\Microsoft Office\\Root\\Office16\\WINWORD.EXE /Automation"
            ),
            Some(PathBuf::from(
                "C:\\Program Files\\Microsoft Office\\Root\\Office16\\WINWORD.EXE"
            ))
        );
        assert_eq!(
            server_exe("\"C:\\Program Files (x86)\\Office\\EXCEL.EXE\" /automation -Embedding"),
            Some(PathBuf::from("C:\\Program Files (x86)\\Office\\EXCEL.EXE"))
        );
        assert_eq!(
            server_exe("  C:\\Office\\POWERPNT.exe"),
            Some(PathBuf::from("C:\\Office\\POWERPNT.exe"))
        );
        assert_eq!(server_exe("\"unterminated"), None);
        assert_eq!(server_exe("no program here"), None);
    }

    /// A small .docx with a picture linked from a website, as Office would save it.
    fn linked_docx() -> Vec<u8> {
        use std::io::Write;
        let mut writer = zip::ZipWriter::new(io::Cursor::new(Vec::new()));
        let parts: [(&str, &str); 3] = [
            (
                "[Content_Types].xml",
                r#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>"#,
            ),
            (
                "word/document.xml",
                r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>"#,
            ),
            (
                "word/_rels/document.xml.rels",
                r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="http://tracker.example/pixel.png" TargetMode="External"/></Relationships>"#,
            ),
        ];
        for (name, data) in parts {
            writer
                .start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            writer.write_all(data.as_bytes()).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    #[test]
    fn cleaning_the_copy_stops_when_the_conversion_is_cancelled() {
        let path = std::env::temp_dir().join(format!(
            "pdfoctopus-sanitize-cancel-{}.docx",
            std::process::id()
        ));
        let err = write_copy(&path, "docx", &linked_docx(), &|| true).unwrap_err();
        assert_eq!(err, OfficeError::Cancelled);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn the_copy_office_opens_is_cleaned_and_other_formats_are_left_alone() {
        use std::io::Read;
        let dir =
            std::env::temp_dir().join(format!("pdfoctopus-sanitize-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        let docx_path = dir.join("a.docx");
        write_copy(&docx_path, "docx", &linked_docx(), &|| false).unwrap();
        let written = std::fs::read(&docx_path).unwrap();
        let mut archive = zip::ZipArchive::new(io::Cursor::new(written)).unwrap();
        let mut rels = String::new();
        archive
            .by_name("word/_rels/document.xml.rels")
            .unwrap()
            .read_to_string(&mut rels)
            .unwrap();
        assert!(rels.contains(sanitize::REMOVED_TARGET), "{rels}");
        assert!(!rels.contains("tracker.example"), "{rels}");

        let rtf = br"{\rtf1 {\field{\*\fldinst INCLUDEPICTURE http://example.com/a.png}}}";
        let rtf_path = dir.join("a.rtf");
        write_copy(&rtf_path, "rtf", rtf, &|| false).unwrap();
        assert_eq!(std::fs::read(&rtf_path).unwrap(), rtf);

        let bad_path = dir.join("b.docx");
        let err = write_copy(&bad_path, "docx", b"PK\x03\x04broken", &|| false).unwrap_err();
        assert_eq!(err.code(), "failed");
        assert!(
            err.message().contains("couldn't check this one"),
            "{}",
            err.message()
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
