// SPDX-License-Identifier: AGPL-3.0-or-later

use super::super::job_dir::tests::scratch;
use super::*;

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
        server_exe("C:\\Program Files\\Microsoft Office\\Root\\Office16\\WINWORD.EXE /Automation"),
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
