// SPDX-License-Identifier: AGPL-3.0-or-later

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
    let dir = std::env::temp_dir().join(format!("pdfoctopus-sanitize-test-{}", std::process::id()));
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
