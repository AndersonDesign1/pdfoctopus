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

use std::mem::ManuallyDrop;
use std::path::Path;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use windows::core::BOOL;
use windows::core::{BSTR, GUID, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    CloseHandle, DISP_E_EXCEPTION, ERROR_SUCCESS, HWND, LPARAM, RPC_E_CALL_REJECTED,
    RPC_E_SERVERCALL_RETRYLATER, VARIANT_FALSE, VARIANT_TRUE,
};
use windows::Win32::System::Com::{
    CLSIDFromProgID, CoCreateInstance, CoInitializeEx, CoUninitialize, IDispatch,
    CLSCTX_LOCAL_SERVER, COINIT, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, DISPATCH_FLAGS,
    DISPATCH_METHOD, DISPATCH_PROPERTYGET, DISPATCH_PROPERTYPUT, DISPPARAMS, EXCEPINFO,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Ole::DISPID_PROPERTYPUT;
use windows::Win32::System::Registry::{
    RegGetValueW, HKEY_CLASSES_ROOT, REG_ROUTINE_FLAGS, RRF_RT_REG_SZ, RRF_SUBKEY_WOW6432KEY,
    RRF_SUBKEY_WOW6464KEY,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, TerminateProcess, PROCESS_ACCESS_RIGHTS,
    PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
};
use windows::Win32::System::Variant::{
    VariantClear, VARENUM, VARIANT, VARIANT_0_0_0, VT_BOOL, VT_BSTR, VT_DISPATCH, VT_I2, VT_I4,
    VT_I8, VT_INT, VT_UI4,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, FindWindowW, GetClassNameW, GetWindowThreadProcessId, IsWindowVisible,
};

use super::{
    classify_failure, leave_running, someone_elses_window, Job, OfficeApp, OfficeError, Stage,
    Usage,
};

pub const SUPPORTED: bool = true;

const LOCALE_USER_DEFAULT: u32 = 0x0400;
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

/// A failed COM call: its HRESULT (or the code in Office's exception) and Office's message.
struct ComError {
    code: u32,
    description: String,
}

impl ComError {
    fn from_windows(err: &windows::core::Error) -> Self {
        Self {
            code: err.code().0.cast_unsigned(),
            description: err.message(),
        }
    }

    fn at(self, app: OfficeApp, stage: Stage) -> OfficeError {
        classify_failure(app, stage, self.code, &self.description)
    }
}

/// COM on this thread, as a single-threaded apartment (what Office expects), shut down when
/// dropped: after every object made on it has been released.
struct Apartment;

impl Apartment {
    fn enter() -> Result<Self, ComError> {
        let init = COINIT(COINIT_APARTMENTTHREADED.0 | COINIT_DISABLE_OLE1DDE.0);
        unsafe { CoInitializeEx(None, init) }
            .ok()
            .map_err(|err| ComError::from_windows(&err))?;
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

/// A VARIANT that is cleared (its string freed, its object released) when dropped.
#[repr(transparent)]
struct Var(VARIANT);

impl Drop for Var {
    fn drop(&mut self) {
        unsafe {
            let _ = VariantClear(&raw mut self.0);
        }
    }
}

impl Var {
    fn empty() -> Self {
        Self(VARIANT::default())
    }

    fn with(vt: VARENUM, fill: impl FnOnce(&mut VARIANT_0_0_0)) -> Self {
        let mut value = VARIANT::default();
        unsafe {
            let inner = &mut *value.Anonymous.Anonymous;
            inner.vt = vt;
            fill(&mut inner.Anonymous);
        }
        Self(value)
    }

    fn text(text: &str) -> Self {
        Self::with(VT_BSTR, |v| v.bstrVal = ManuallyDrop::new(BSTR::from(text)))
    }

    fn path(path: &Path) -> Self {
        Self::text(&path.to_string_lossy())
    }

    fn bool(value: bool) -> Self {
        Self::with(VT_BOOL, |v| {
            v.boolVal = if value { VARIANT_TRUE } else { VARIANT_FALSE }
        })
    }

    fn int(value: i32) -> Self {
        Self::with(VT_I4, |v| v.lVal = value)
    }

    fn vt(&self) -> VARENUM {
        unsafe { self.0.Anonymous.Anonymous.vt }
    }

    fn object(&self) -> Option<IDispatch> {
        if self.vt() != VT_DISPATCH {
            return None;
        }
        unsafe { (*self.0.Anonymous.Anonymous.Anonymous.pdispVal).clone() }
    }

    fn number(&self) -> Option<i64> {
        let vt = self.vt();
        unsafe {
            let v = &self.0.Anonymous.Anonymous.Anonymous;
            match vt {
                VT_I4 => Some(i64::from(v.lVal)),
                VT_I2 => Some(i64::from(v.iVal)),
                VT_BOOL => Some(i64::from(v.boolVal.0)),
                VT_INT => Some(i64::from(v.intVal)),
                VT_UI4 => Some(i64::from(v.ulVal)),
                VT_I8 => Some(v.llVal),
                _ => None,
            }
        }
    }
}

/// An Office object, called by name. A call Office turns away because it's busy is tried
/// again until `deadline`.
struct Object {
    dispatch: IDispatch,
    deadline: Instant,
}

impl Object {
    fn ids(&self, member: &str, arguments: &[&str]) -> Result<Vec<i32>, ComError> {
        let names: Vec<HSTRING> = std::iter::once(member)
            .chain(arguments.iter().copied())
            .map(HSTRING::from)
            .collect();
        let pointers: Vec<PCWSTR> = names.iter().map(|name| PCWSTR(name.as_ptr())).collect();
        let mut ids = vec![0i32; pointers.len()];
        unsafe {
            self.dispatch.GetIDsOfNames(
                &GUID::zeroed(),
                pointers.as_ptr(),
                pointers.len() as u32,
                LOCALE_USER_DEFAULT,
                ids.as_mut_ptr(),
            )
        }
        .map_err(|err| ComError {
            code: err.code().0.cast_unsigned(),
            description: format!("{member}: {}", err.message()),
        })?;
        Ok(ids)
    }

    fn invoke(
        &self,
        id: i32,
        flags: DISPATCH_FLAGS,
        mut values: Vec<Var>,
        mut ids: Vec<i32>,
    ) -> Result<Var, ComError> {
        // Every argument is named, so the order of `values` is the order of `ids`.
        let params = DISPPARAMS {
            rgvarg: values.as_mut_ptr().cast::<VARIANT>(),
            rgdispidNamedArgs: ids.as_mut_ptr(),
            cArgs: values.len() as u32,
            cNamedArgs: ids.len() as u32,
        };
        loop {
            let mut result = Var::empty();
            let mut exception = EXCEPINFO::default();
            let outcome = unsafe {
                self.dispatch.Invoke(
                    id,
                    &GUID::zeroed(),
                    LOCALE_USER_DEFAULT,
                    flags,
                    &raw const params,
                    Some(&raw mut result.0),
                    Some(&raw mut exception),
                    None,
                )
            };
            let error = take_exception(&mut exception);
            let err = match outcome {
                Ok(()) => return Ok(result),
                Err(err) => err,
            };
            let error = match error {
                Some(error) if err.code() == DISP_E_EXCEPTION => error,
                _ => ComError::from_windows(&err),
            };
            let busy = error.code == RPC_E_CALL_REJECTED.0.cast_unsigned()
                || error.code == RPC_E_SERVERCALL_RETRYLATER.0.cast_unsigned();
            if busy && Instant::now() < self.deadline {
                std::thread::sleep(Duration::from_millis(250));
                continue;
            }
            return Err(error);
        }
    }

    /// Calls a method with named arguments.
    fn call(&self, method: &str, arguments: Vec<(&str, Var)>) -> Result<Var, ComError> {
        let names: Vec<&str> = arguments.iter().map(|(name, _)| *name).collect();
        let ids = self.ids(method, &names)?;
        let values = arguments.into_iter().map(|(_, value)| value).collect();
        self.invoke(ids[0], DISPATCH_METHOD, values, ids[1..].to_vec())
    }

    fn get(&self, property: &str) -> Result<Var, ComError> {
        let ids = self.ids(property, &[])?;
        let flags = DISPATCH_FLAGS(DISPATCH_PROPERTYGET.0 | DISPATCH_METHOD.0);
        self.invoke(ids[0], flags, Vec::new(), Vec::new())
    }

    fn put(&self, property: &str, value: Var) -> Result<(), ComError> {
        let ids = self.ids(property, &[])?;
        self.invoke(
            ids[0],
            DISPATCH_PROPERTYPUT,
            vec![value],
            vec![DISPID_PROPERTYPUT],
        )?;
        Ok(())
    }

    fn object(&self, value: Var, what: &str) -> Result<Object, ComError> {
        let dispatch = value.object().ok_or_else(|| ComError {
            code: 0x8000_4005,
            description: format!("{what} gave no object"),
        })?;
        Ok(Object {
            dispatch,
            deadline: self.deadline,
        })
    }

    fn get_object(&self, property: &str) -> Result<Object, ComError> {
        let value = self.get(property)?;
        self.object(value, property)
    }

    fn number(&self, property: &str) -> Result<i64, ComError> {
        self.get(property)?.number().ok_or_else(|| ComError {
            code: 0x8000_4005,
            description: format!("{property} isn't a number"),
        })
    }
}

/// Office's exception, if it filled one in, with its strings freed.
fn take_exception(exception: &mut EXCEPINFO) -> Option<ComError> {
    if let Some(fill_in) = exception.pfnDeferredFillIn {
        let _ = unsafe { fill_in(exception) };
    }
    let description = exception.bstrDescription.to_string();
    let code = if exception.scode != 0 {
        exception.scode.cast_unsigned()
    } else if exception.wCode != 0 {
        0x800A_0000 | u32::from(exception.wCode)
    } else {
        0
    };
    unsafe {
        ManuallyDrop::drop(&mut exception.bstrSource);
        ManuallyDrop::drop(&mut exception.bstrDescription);
        ManuallyDrop::drop(&mut exception.bstrHelpFile);
    }
    (code != 0 || !description.is_empty()).then_some(ComError { code, description })
}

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

/// The ids of the running processes of `app` (WINWORD.EXE and so on).
fn office_processes(app: OfficeApp) -> Vec<u32> {
    let mut found = Vec::new();
    let Ok(snapshot) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else {
        return found;
    };
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut more = unsafe { Process32FirstW(snapshot, &raw mut entry) }.is_ok();
    while more {
        let end = entry
            .szExeFile
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(entry.szExeFile.len());
        let name = String::from_utf16_lossy(&entry.szExeFile[..end]);
        if name.eq_ignore_ascii_case(app.executable()) {
            found.push(entry.th32ProcessID);
        }
        more = unsafe { Process32NextW(snapshot, &raw mut entry) }.is_ok();
    }
    unsafe {
        let _ = CloseHandle(snapshot);
    }
    found
}

/// The main window's class of each app.
fn main_window_class(app: OfficeApp) -> &'static str {
    match app {
        OfficeApp::Word => "OpusApp",
        OfficeApp::Excel => "XLMAIN",
        OfficeApp::PowerPoint => "PPTFrameClass",
    }
}

struct WindowSearch {
    pid: u32,
    class: Vec<u16>,
    found: Vec<isize>,
}

unsafe extern "system" fn find_shown_window(window: HWND, search: LPARAM) -> BOOL {
    let search = unsafe { &mut *(search.0 as *mut WindowSearch) };
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(window, Some(&raw mut pid)) };
    if pid == search.pid && unsafe { IsWindowVisible(window) }.as_bool() {
        let mut class = [0u16; 64];
        let length = unsafe { GetClassNameW(window, &mut class) };
        if usize::try_from(length).is_ok_and(|length| class[..length] == search.class[..]) {
            search.found.push(window.0 as isize);
        }
    }
    BOOL(1)
}

/// The main Office windows of process `pid` that are showing. Word's and Excel's for the
/// conversion are hidden; PowerPoint's may not be, so those are recorded as its own (see
/// `someone_elses_window`). A stuck dialog isn't a main window.
fn shown_windows(app: OfficeApp, pid: u32) -> Vec<isize> {
    let mut search = WindowSearch {
        pid,
        class: main_window_class(app).encode_utf16().collect(),
        found: Vec::new(),
    };
    unsafe {
        let _ = EnumWindows(Some(find_shown_window), LPARAM(&raw mut search as isize));
    }
    search.found
}

/// The id of the Office process behind `application`, from its main window (hidden, but there).
fn process_of(app: OfficeApp, application: &Object) -> Option<u32> {
    let window = match app {
        OfficeApp::Word => {
            // Word doesn't say which window is its own; give it a caption no other window has.
            // (Only called for a Word this conversion started.)
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |time| time.as_nanos());
            let caption = format!("PDFoctopus conversion {} {nanos}", std::process::id());
            application.put("Caption", Var::text(&caption)).ok()?;
            unsafe { FindWindowW(&HSTRING::from("OpusApp"), &HSTRING::from(caption)) }.ok()?
        }
        OfficeApp::Excel => HWND(application.number("Hwnd").ok()? as isize as *mut _),
        OfficeApp::PowerPoint => HWND(application.number("HWND").ok()? as isize as *mut _),
    };
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(window, Some(&raw mut pid)) };
    (pid != 0).then_some(pid)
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

/// Ends an Office process this app started, if it's still Office (a process id can be reused)
/// and nobody is using it (no main window showing other than the conversion's own).
pub fn end_process(app: OfficeApp, pid: u32, own_windows: &[isize]) {
    if someone_elses_window(&shown_windows(app, pid), own_windows) {
        return;
    }
    let access = PROCESS_ACCESS_RIGHTS(PROCESS_TERMINATE.0 | PROCESS_QUERY_LIMITED_INFORMATION.0);
    let Ok(handle) = (unsafe { OpenProcess(access, false, pid) }) else {
        return;
    };
    let mut name = [0u16; 1024];
    let mut length = name.len() as u32;
    let found = unsafe {
        QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(name.as_mut_ptr()),
            &raw mut length,
        )
    }
    .is_ok();
    let program = String::from_utf16_lossy(&name[..length as usize]);
    let is_office = found
        && Path::new(&program)
            .file_name()
            .is_some_and(|file| file.eq_ignore_ascii_case(app.executable()));
    unsafe {
        if is_office {
            let _ = TerminateProcess(handle, 1);
        }
        let _ = CloseHandle(handle);
    }
}

/// The default value of a key under `HKEY_CLASSES_ROOT`, in the 64-bit registry or the 32-bit
/// one (32-bit Office on 64-bit Windows registers there, and COM still starts it).
pub fn read_class_value(subkey: &str) -> Option<String> {
    [RRF_SUBKEY_WOW6464KEY, RRF_SUBKEY_WOW6432KEY]
        .into_iter()
        .find_map(|view| read_string(subkey, REG_ROUTINE_FLAGS(RRF_RT_REG_SZ.0 | view.0)))
}

fn read_string(subkey: &str, flags: REG_ROUTINE_FLAGS) -> Option<String> {
    let key = HSTRING::from(subkey);
    let mut size = 0u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CLASSES_ROOT,
            &key,
            PCWSTR::null(),
            flags,
            None,
            None,
            Some(&raw mut size),
        )
    };
    if status != ERROR_SUCCESS || size == 0 {
        return None;
    }
    let mut buffer = vec![0u16; (size as usize).div_ceil(2)];
    let status = unsafe {
        RegGetValueW(
            HKEY_CLASSES_ROOT,
            &key,
            PCWSTR::null(),
            flags,
            None,
            Some(buffer.as_mut_ptr().cast()),
            Some(&raw mut size),
        )
    };
    if status != ERROR_SUCCESS {
        return None;
    }
    let end = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
    Some(String::from_utf16_lossy(&buffer[..end]))
}
