// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Office processes running on the PC and their windows: finding the one a conversion
// started, and ending it.

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use windows::core::{BOOL, HSTRING, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, TerminateProcess, PROCESS_ACCESS_RIGHTS,
    PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, FindWindowW, GetClassNameW, GetWindowThreadProcessId, IsWindowVisible,
};

use super::super::{someone_elses_window, OfficeApp};
use super::automation::{Object, Var};

/// The ids of the running processes of `app` (WINWORD.EXE and so on).
pub(super) fn office_processes(app: OfficeApp) -> Vec<u32> {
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
pub(super) fn shown_windows(app: OfficeApp, pid: u32) -> Vec<isize> {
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
pub(super) fn process_of(app: OfficeApp, application: &Object) -> Option<u32> {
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
