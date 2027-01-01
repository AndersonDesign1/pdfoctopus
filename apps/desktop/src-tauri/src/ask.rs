// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Yes-or-no questions, with "No" chosen until the user picks. The questions are about losing or
// replacing work, so pressing Enter too soon must not agree. The dialog plugin can't say which
// button to start on: with it, GTK starts on "No" but Windows on "Yes", so Windows has a dialog
// of its own here.

use tauri::Window;

const TITLE: &str = "PDFoctopus";

/// Ask `question` over the app's window. True only if the user chose "Yes".
#[tauri::command]
pub async fn ask_user(window: Window, question: String) -> Result<bool, String> {
    // Off the main thread, which the app's window needs while the question is open.
    tauri::async_runtime::spawn_blocking(move || ask(&window, &question))
        .await
        .map_err(|err| err.to_string())?
}

#[cfg(not(windows))]
#[expect(clippy::unnecessary_wraps, reason = "the one for Windows can fail")]
fn ask(window: &Window, question: &str) -> Result<bool, String> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

    Ok(window
        .dialog()
        .message(question)
        .title(TITLE)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::YesNo)
        .parent(window)
        .blocking_show())
}

/// The same dialog as the plugin's (a task dialog, which Esc closes as "No"), but for the button
/// it starts on.
#[cfg(windows)]
fn ask(window: &Window, question: &str) -> Result<bool, String> {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Controls::{
        TaskDialogIndirect, TASKDIALOGCONFIG, TASKDIALOGCONFIG_0, TDCBF_NO_BUTTON,
        TDCBF_YES_BUTTON, TDF_ALLOW_DIALOG_CANCELLATION, TDF_SIZE_TO_CONTENT, TD_WARNING_ICON,
    };
    use windows::Win32::UI::WindowsAndMessaging::{IDNO, IDYES};

    let owner = window.hwnd().map_err(|err| err.to_string())?;
    let title = HSTRING::from(TITLE);
    let text = HSTRING::from(question);
    let config = TASKDIALOGCONFIG {
        cbSize: u32::try_from(size_of::<TASKDIALOGCONFIG>()).map_err(|err| err.to_string())?,
        // Through its address: Tauri may use another version of the `windows` crate.
        hwndParent: HWND(owner.0),
        dwFlags: TDF_ALLOW_DIALOG_CANCELLATION | TDF_SIZE_TO_CONTENT,
        dwCommonButtons: TDCBF_YES_BUTTON | TDCBF_NO_BUTTON,
        nDefaultButton: IDNO.0,
        pszWindowTitle: PCWSTR(title.as_ptr()),
        pszContent: PCWSTR(text.as_ptr()),
        Anonymous1: TASKDIALOGCONFIG_0 {
            pszMainIcon: TD_WARNING_ICON,
        },
        ..Default::default()
    };
    let mut pressed = 0;
    // SAFETY: the strings `config` points to live until the dialog has closed, and what it
    // leaves out is zero, which means "not used".
    unsafe { TaskDialogIndirect(&raw const config, Some(&raw mut pressed), None, None) }
        .map_err(|err| err.to_string())?;
    Ok(pressed == IDYES.0)
}
