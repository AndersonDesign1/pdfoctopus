// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

/// A new folder for one test.
pub fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "pdfoctopus-test-files-{}-{name}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn a_record_says_what_is_on_disk() {
    let dir = scratch("record");
    let path = dir.join("contract.pdf");
    std::fs::write(&path, b"%PDF-1.7").unwrap();
    let record = FileRecord::read(&path).unwrap();
    assert_eq!(record.path, path.to_str().unwrap());
    assert_eq!(record.name, "contract.pdf");
    assert_eq!(record.size, 8);
    let age = milliseconds(SystemTime::now()).saturating_sub(record.modified);
    assert!(age < 60_000, "{age}");
    assert_eq!(
        FileRecord::read(&dir.join("gone.pdf")),
        Err(FileError::Missing)
    );
    // A folder isn't a file, and neither is something inside a file.
    assert_eq!(FileRecord::read(&dir), Err(FileError::Missing));
    assert_eq!(
        FileRecord::read(&path.join("x.pdf")),
        Err(FileError::Missing)
    );
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_path_is_written_one_way() {
    let dir = dunce::canonicalize(scratch("tidy")).unwrap();
    std::fs::create_dir(dir.join("sub")).unwrap();
    std::fs::write(dir.join("a.pdf"), b"x").unwrap();
    let file = dir.join("a.pdf");
    assert_eq!(tidy(&dir.join(".").join("a.pdf")).as_os_str(), &file);
    assert_eq!(
        tidy(&dir.join("sub").join("..").join("a.pdf")).as_os_str(),
        &file
    );
    // Not there: left for opening it to say so.
    let gone = dir.join("sub").join("..").join("gone.pdf");
    assert_eq!(tidy(&gone).as_os_str(), &gone);
    // Windows takes `..` off the path before it looks at the disk, so this opens a.pdf there.
    let past_nothing = dir.join("no-such-folder").join("..").join("a.pdf");
    let expected = if cfg!(windows) { &file } else { &past_nothing };
    assert_eq!(tidy(&past_nothing).as_os_str(), expected);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn case_matters_except_on_windows() {
    assert!(same_path("/home/me/a.pdf", "/home/me/a.pdf"));
    assert!(!same_path("/home/me/a.pdf", "/home/me/b.pdf"));
    assert_eq!(same_path("C:\\Me\\Ä.pdf", "c:\\me\\ä.PDF"), cfg!(windows));
}

#[test]
fn errors_have_a_code_and_a_message() {
    let json = serde_json::to_value(FileError::Missing).unwrap();
    assert_eq!(json["code"], "missing");
    assert!(json["message"].as_str().unwrap().contains("isn't there"));
    let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
    let json = serde_json::to_value(FileError::from(denied)).unwrap();
    assert_eq!(json["code"], "failed");
    assert_eq!(FileError::NotAllowed.code(), "not-allowed");
}
