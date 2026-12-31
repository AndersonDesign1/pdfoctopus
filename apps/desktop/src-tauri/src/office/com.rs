// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Driving Word, Excel and PowerPoint through COM automation (Windows only).
//
// Late binding through IDispatch, the way VBScript or PowerShell drive Office, with the
// `windows` crate (Microsoft's own bindings, already in the app through Tauri and WebView2).
// Late binding needs no Office type libraries at build time, works with every Office version
// from 2010 on (32- or 64-bit, Click-to-Run or MSI), and the calls below are Office's
// documented object model, called with named arguments so each one says what it sets.
//
// Office runs invisibly and must never show a dialog nobody can answer: alerts are off,
// macros are disabled (AutomationSecurity = msoAutomationSecurityForceDisable), files are
// opened read-only without updating links (Word's own "update links" options are turned off
// for the conversion and put back afterwards), and a password prompt is answered with a dummy
// password, which makes Office fail instead of asking. Whatever happens, the document is
// closed without saving and Office is quit (`Session`'s Drop), and every COM object is
// released before COM is shut down on this thread (`Apartment`).
//
// This file has the steps of a conversion. Below it: calling Office's objects
// (`com/automation.rs`), its processes and windows (`com/processes.rs`) and where it's
// registered (`com/registry.rs`).
//
// Office is only ever started fresh and stopped by us: the Office process this conversion
// started is known before any call is made to it (the processes running before and after
// starting it), so a call that never returns can always be ended (`run_with_limit` in mod.rs
// calls `end_process`). A conversion that can't tell which process it started stops there.
// An Office the user is using is never quit or ended: PowerPoint runs only once, so it isn't
// used at all while it's running, and nothing is quit or ended once a main window of the
// process is showing (the user opened something in it meanwhile) other than the conversion's
// own (PowerPoint can't hide its windows, so those it shows are recorded), or when Office
// can't say whether it's in use.

#![allow(
    clippy::cast_possible_truncation,
    reason = "the lengths and sizes passed to Windows are small, and window handles fit in 32 bits"
)]

mod automation;
mod processes;
mod registry;

use std::path::Path;
use std::time::{Duration, Instant};

use windows::core::HSTRING;
use windows::Win32::System::Com::{
    CLSIDFromProgID, CoCreateInstance, IDispatch, CLSCTX_LOCAL_SERVER,
};

use super::{leave_running, someone_elses_window, Job, OfficeApp, OfficeError, Stage, Usage};
use automation::{Apartment, ComError, Object, Var};
pub use processes::end_process;
use processes::{office_processes, process_of, shown_windows};
pub use registry::read_class_value;

pub const SUPPORTED: bool = true;
/// Given wherever Office would otherwise ask for a password: a file without one ignores it, a
/// file with one fails to open instead of showing a prompt.
const NO_PASSWORD: &str = "pdfoctopus-no-password";
/// How long closing and quitting get, after a conversion is over.
const CLEANUP_TIME: Duration = Duration::from_secs(30);

// Office's constants.
const MSO_AUTOMATION_SECURITY_FORCE_DISABLE: i32 = 3;
const WD_ALERTS_NONE: i32 = 0;
const WD_DO_NOT_SAVE_CHANGES: i32 = 0;
const WD_EXPORT_FORMAT_PDF: i32 = 17;
const WD_EXPORT_OPTIMIZE_FOR_PRINT: i32 = 0;
const WD_EXPORT_ALL_DOCUMENT: i32 = 0;
const WD_EXPORT_DOCUMENT_CONTENT: i32 = 0;
const WD_EXPORT_CREATE_HEADING_BOOKMARKS: i32 = 1;
const XL_TYPE_PDF: i32 = 0;
const XL_QUALITY_STANDARD: i32 = 0;
const XL_UPDATE_LINKS_NEVER: i32 = 0;
const XL_NORMAL_LOAD: i32 = 0;
const PP_ALERTS_NONE: i32 = 1;
const PP_SAVE_AS_PDF: i32 = 32;
const MSO_TRUE: i32 = -1;
const MSO_FALSE: i32 = 0;

/// The Office application and the document it opened. Dropping it closes the document without
/// saving and quits Office, unless the user had it open already; if Office doesn't quit, the
/// process this conversion started is ended.
struct Session {
    app: OfficeApp,
    application: Object,
    document: Option<Object>,
    /// The Office process this conversion started.
    process: u32,
    /// Its main windows that the conversion showed itself (PowerPoint's can't be hidden).
    own_windows: Vec<isize>,
    /// Whether opening the file made Office visible (PowerPoint can't be hidden either).
    made_visible: bool,
    /// Word's saved options turned off for the conversion, to turn back on: the Options
    /// object and the names of the options that were on.
    restore: Option<(Object, Vec<&'static str>)>,
}

impl Drop for Session {
    fn drop(&mut self) {
        let deadline = Instant::now() + CLEANUP_TIME;
        if let Some(mut document) = self.document.take() {
            document.deadline = deadline;
            let arguments = match self.app {
                OfficeApp::Word => vec![("SaveChanges", Var::int(WD_DO_NOT_SAVE_CHANGES))],
                OfficeApp::Excel => vec![("SaveChanges", Var::bool(false))],
                OfficeApp::PowerPoint => Vec::new(),
            };
            let _ = document.call("Close", arguments);
        }
        if let Some((mut options, names)) = self.restore.take() {
            options.deadline = deadline;
            for name in names {
                let _ = options.put(name, Var::bool(true));
            }
        }
        self.application.deadline = deadline;
        // The user may have opened something in it meanwhile (PowerPoint, if they started it
        // during the conversion): then it's theirs, and stays open. The conversion's own
        // windows don't count, and if Office can't say whether it's in use, it's left alone.
        let others_window =
            someone_elses_window(&shown_windows(self.app, self.process), &self.own_windows);
        let usage = usage(self.app, &self.application).ok();
        if leave_running(others_window, usage, self.made_visible) {
            return;
        }
        let arguments = match self.app {
            OfficeApp::Word => vec![("SaveChanges", Var::int(WD_DO_NOT_SAVE_CHANGES))],
            _ => Vec::new(),
        };
        if self.application.call("Quit", arguments).is_err() {
            end_process(self.app, self.process, &self.own_windows);
        }
    }
}

/// Whether the user is using this Office instance: it's visible, or has files open.
/// PowerPoint runs only once, so automation gets the user's PowerPoint when it's open.
fn in_use(app: OfficeApp, application: &Object) -> Result<bool, ComError> {
    let usage = usage(app, application)?;
    Ok(usage.visible || usage.open_files > 0)
}

/// Whether this Office instance is visible, and how many files it has open.
fn usage(app: OfficeApp, application: &Object) -> Result<Usage, ComError> {
    let visible = application.number("Visible")? != 0;
    let collection = match app {
        OfficeApp::Word => "Documents",
        OfficeApp::Excel => "Workbooks",
        OfficeApp::PowerPoint => "Presentations",
    };
    let open_files = application.get_object(collection)?.number("Count")?;
    Ok(Usage {
        visible,
        open_files,
    })
}

/// Word's saved options that would update links or fields, which can reach the network (a
/// linked file or picture on a web server): off while converting, put back by `Session`.
const WORD_LINK_OPTIONS: [&str; 3] = [
    "UpdateLinksAtOpen",
    "UpdateLinksAtPrint",
    "UpdateFieldsAtPrint",
];

/// Invisible, quiet, with macros off and links not updated. Properties of this Office session
/// are set; Word's saved link options are turned off and put back when the session ends.
fn settle(session: &mut Session) -> Result<(), ComError> {
    let application = &session.application;
    let security = Var::int(MSO_AUTOMATION_SECURITY_FORCE_DISABLE);
    match session.app {
        OfficeApp::Word => {
            application.put("Visible", Var::bool(false))?;
            application.put("ScreenUpdating", Var::bool(false))?;
            application.put("DisplayAlerts", Var::int(WD_ALERTS_NONE))?;
            application.put("AutomationSecurity", security)?;
            let options = application.get_object("Options")?;
            let mut changed = Vec::new();
            let mut result = Ok(());
            for name in WORD_LINK_OPTIONS {
                match options.number(name) {
                    Ok(0) => {}
                    Ok(_) => match options.put(name, Var::bool(false)) {
                        Ok(()) => changed.push(name),
                        Err(err) => {
                            result = Err(err);
                            break;
                        }
                    },
                    Err(err) => {
                        result = Err(err);
                        break;
                    }
                }
            }
            session.restore = Some((options, changed));
            result?;
        }
        OfficeApp::Excel => {
            application.put("Visible", Var::bool(false))?;
            application.put("ScreenUpdating", Var::bool(false))?;
            application.put("DisplayAlerts", Var::bool(false))?;
            application.put("EnableEvents", Var::bool(false))?;
            application.put("AutomationSecurity", security)?;
        }
        OfficeApp::PowerPoint => {
            // PowerPoint can't be hidden; a presentation opened without a window isn't shown.
            application.put("DisplayAlerts", Var::int(PP_ALERTS_NONE))?;
            application.put("AutomationSecurity", security)?;
        }
    }
    Ok(())
}

fn open(app: OfficeApp, application: &Object, input: &Path) -> Result<Object, ComError> {
    let opened = match app {
        OfficeApp::Word => application.get_object("Documents")?.call(
            "Open",
            vec![
                ("FileName", Var::path(input)),
                ("ConfirmConversions", Var::bool(false)),
                ("ReadOnly", Var::bool(true)),
                ("AddToRecentFiles", Var::bool(false)),
                ("PasswordDocument", Var::text(NO_PASSWORD)),
                ("PasswordTemplate", Var::text(NO_PASSWORD)),
                ("Revert", Var::bool(false)),
                ("WritePasswordDocument", Var::text(NO_PASSWORD)),
                ("WritePasswordTemplate", Var::text(NO_PASSWORD)),
                ("Visible", Var::bool(false)),
                ("OpenAndRepair", Var::bool(false)),
                ("NoEncodingDialog", Var::bool(true)),
            ],
        )?,
        OfficeApp::Excel => application.get_object("Workbooks")?.call(
            "Open",
            vec![
                ("Filename", Var::path(input)),
                ("UpdateLinks", Var::int(XL_UPDATE_LINKS_NEVER)),
                ("ReadOnly", Var::bool(true)),
                ("Password", Var::text(NO_PASSWORD)),
                ("WriteResPassword", Var::text(NO_PASSWORD)),
                ("IgnoreReadOnlyRecommended", Var::bool(true)),
                ("Notify", Var::bool(false)),
                ("AddToMru", Var::bool(false)),
                ("CorruptLoad", Var::int(XL_NORMAL_LOAD)),
            ],
        )?,
        // A password-protected presentation was refused before Office started
        // (inspect_input): PowerPoint takes no password argument.
        OfficeApp::PowerPoint => application.get_object("Presentations")?.call(
            "Open",
            vec![
                ("FileName", Var::path(input)),
                ("ReadOnly", Var::int(MSO_TRUE)),
                ("Untitled", Var::int(MSO_FALSE)),
                ("WithWindow", Var::int(MSO_FALSE)),
            ],
        )?,
    };
    application.object(opened, "Open")
}

fn export(app: OfficeApp, document: &Object, output: &Path) -> Result<(), ComError> {
    match app {
        OfficeApp::Word => document.call(
            "ExportAsFixedFormat",
            vec![
                ("OutputFileName", Var::path(output)),
                ("ExportFormat", Var::int(WD_EXPORT_FORMAT_PDF)),
                ("OpenAfterExport", Var::bool(false)),
                ("OptimizeFor", Var::int(WD_EXPORT_OPTIMIZE_FOR_PRINT)),
                ("Range", Var::int(WD_EXPORT_ALL_DOCUMENT)),
                ("Item", Var::int(WD_EXPORT_DOCUMENT_CONTENT)),
                ("IncludeDocProps", Var::bool(true)),
                ("KeepIRM", Var::bool(true)),
                (
                    "CreateBookmarks",
                    Var::int(WD_EXPORT_CREATE_HEADING_BOOKMARKS),
                ),
                ("DocStructureTags", Var::bool(true)),
                ("BitmapMissingFonts", Var::bool(true)),
                ("UseISO19005_1", Var::bool(false)),
            ],
        )?,
        OfficeApp::Excel => document.call(
            "ExportAsFixedFormat",
            vec![
                ("Type", Var::int(XL_TYPE_PDF)),
                ("Filename", Var::path(output)),
                ("Quality", Var::int(XL_QUALITY_STANDARD)),
                ("IncludeDocProperties", Var::bool(true)),
                ("IgnorePrintAreas", Var::bool(false)),
                ("OpenAfterPublish", Var::bool(false)),
            ],
        )?,
        OfficeApp::PowerPoint => document.call(
            "SaveAs",
            vec![
                ("FileName", Var::path(output)),
                ("FileFormat", Var::int(PP_SAVE_AS_PDF)),
            ],
        )?,
    };
    Ok(())
}

fn stop_if_cancelled(job: &Job) -> Result<(), OfficeError> {
    if job.cancelled() {
        Err(OfficeError::Cancelled)
    } else {
        Ok(())
    }
}

/// Converts `input` to the PDF `output` with `app`, on this thread.
pub fn export_pdf(
    app: OfficeApp,
    input: &Path,
    output: &Path,
    job: &Job,
    deadline: Instant,
) -> Result<(), OfficeError> {
    let at = |stage| move |err: ComError| err.at(app, stage);
    // Declared first, so it's dropped last.
    let _apartment = Apartment::enter().map_err(at(Stage::Start))?;
    let class = unsafe { CLSIDFromProgID(&HSTRING::from(app.prog_id())) }
        .map_err(|err| ComError::from_windows(&err).at(app, Stage::Start))?;
    // PowerPoint runs only once: while the user has it running, automation would get theirs.
    let before = office_processes(app);
    if app == OfficeApp::PowerPoint && !before.is_empty() {
        return Err(OfficeError::InUse(app));
    }
    let dispatch: IDispatch =
        unsafe { CoCreateInstance(&raw const class, None, CLSCTX_LOCAL_SERVER) }
            .map_err(|err| ComError::from_windows(&err).at(app, Stage::Start))?;
    let application = Object { dispatch, deadline };
    // The process just started, known before any call is made to it, so a call that hangs can
    // be ended. If two started at once (the user opened Word just then), its main window says.
    let started: Vec<u32> = office_processes(app)
        .into_iter()
        .filter(|pid| !before.contains(pid))
        .collect();
    let process = match started[..] {
        [pid] => Some(pid),
        _ => process_of(app, &application).filter(|pid| !before.contains(pid)),
    };
    let Some(process) = process else {
        // Quit only if nobody is using it (hidden, nothing open), so a hidden copy isn't left
        // running; otherwise released as it is.
        if !in_use(app, &application).unwrap_or(true) {
            let _ = application.call("Quit", Vec::new());
        }
        return Err(OfficeError::Failed(
            app,
            format!(
                "PDFoctopus couldn't tell which {0} it started, so it couldn't be sure of \
                 stopping it. Close {0} and try again.",
                app.name()
            ),
        ));
    };
    job.set_process(process);
    if in_use(app, &application).map_err(at(Stage::Start))? {
        // Released without quitting: it's the user's.
        return Err(OfficeError::InUse(app));
    }
    // PowerPoint can't be hidden: any window it shows now, hidden and with nothing open, or
    // once it has opened the file, is the conversion's own.
    let record_own = |job: &Job| {
        if app == OfficeApp::PowerPoint {
            job.add_own_windows(&shown_windows(app, process));
        }
    };
    record_own(job);
    let mut session = Session {
        app,
        application,
        document: None,
        process,
        own_windows: job.own_windows(),
        made_visible: false,
        restore: None,
    };
    stop_if_cancelled(job)?;
    settle(&mut session).map_err(at(Stage::Start))?;
    stop_if_cancelled(job)?;
    session.document = Some(open(app, &session.application, input).map_err(at(Stage::Open))?);
    if app == OfficeApp::PowerPoint {
        record_own(job);
        session.own_windows = job.own_windows();
        // It was hidden before (`in_use` said so).
        session.made_visible = session
            .application
            .number("Visible")
            .is_ok_and(|visible| visible != 0);
    }
    stop_if_cancelled(job)?;
    if let Some(document) = &session.document {
        export(app, document, output).map_err(at(Stage::Export))?;
    }
    Ok(())
}
