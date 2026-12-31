// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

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

pub(in crate::office) fn scratch(name: &str) -> PathBuf {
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
