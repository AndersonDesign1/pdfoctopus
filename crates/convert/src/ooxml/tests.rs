// SPDX-License-Identifier: AGPL-3.0-or-later

use super::edits::rewrite;
use super::encoding::{decode, TextEncoding};
use super::parts::PartKind;
use super::*;

const R: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/// A package with these parts, deflated (or stored, for names ending in ".png").
fn package(parts: &[(&str, &[u8])]) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, data) in parts {
        let method = if name.ends_with(".png") {
            CompressionMethod::Stored
        } else {
            CompressionMethod::Deflated
        };
        writer
            .start_file(
                *name,
                SimpleFileOptions::default().compression_method(method),
            )
            .unwrap();
        writer.write_all(data).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

fn clean(bytes: &[u8]) -> Result<(Vec<u8>, Cleaned), SanitizeError> {
    sanitize(bytes, Cursor::new(Vec::new()), &LIMITS, &|| false)
        .map(|(out, cleaned)| (out.into_inner(), cleaned))
}

/// Every part's name and unpacked bytes, in order.
fn parts(bytes: &[u8]) -> Vec<(String, Vec<u8>)> {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
    (0..archive.len())
        .map(|index| {
            let mut entry = archive.by_index(index).unwrap();
            let mut data = Vec::new();
            entry.read_to_end(&mut data).unwrap();
            (entry.name().unwrap().into_owned(), data)
        })
        .collect()
}

fn part(bytes: &[u8], name: &str) -> String {
    let (_, data) = parts(bytes)
        .into_iter()
        .find(|(part, _)| part == name)
        .unwrap_or_else(|| panic!("no part {name}"));
    String::from_utf8(data).unwrap()
}

/// A part as stored in the ZIP (still compressed), with its compression method.
fn raw(bytes: &[u8], name: &str) -> (CompressionMethod, Vec<u8>) {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
    let index = archive.index_for_name(name).unwrap();
    let mut entry = archive.by_index_raw(index).unwrap();
    let mut data = Vec::new();
    entry.read_to_end(&mut data).unwrap();
    (entry.compression(), data)
}

const CONTENT_TYPES: &[u8] = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/></Types>"#;

const DOCUMENT: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:o="urn:schemas-microsoft-com:office:office"><w:body><w:p><w:hyperlink r:id="rId4"><w:r><w:t>An update interval &amp; a link</w:t></w:r></w:hyperlink></w:p><w:p><w:r><w:object><o:OLEObject Type="Link" ProgID="Excel.Sheet.12" ShapeID="_x0000_i1025" DrawAspect="Content" r:id="rId5" UpdateMode="Always"><o:LinkType>EnhancedMetaFile</o:LinkType></o:OLEObject></w:object></w:r></w:p><w:p><w:r><w:object><w:objectLink r:id="rId5" w:progId="Excel.Sheet.12" w:updateMode="always"/></w:object></w:r></w:p></w:body></w:document>"#;

fn docx() -> Vec<u8> {
    let document_rels = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{R}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="{R}/image" Target="media/image1.png"/><Relationship Id="rId3" Type="{R}/image" Target="http://tracker.example/pixel.png" TargetMode="External"/><Relationship Id="rId4" Type="{R}/hyperlink" Target="https://example.com/?a=1&amp;b=2" TargetMode="External"/><Relationship Id="rId5" Type="{R}/oleObject" Target="file:///\\server\share\book.xlsx!Sheet1!R1C1" TargetMode="External"/><Relationship Id="rId6" Type="{R}/subDocument" Target='\\server\share\part "two".docx' TargetMode='External'/></Relationships>"#
    );
    let settings_rels = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{R}/attachedTemplate" Target="https://attacker.example/template.dotm" TargetMode="External"/></Relationships>"#
    );
    package(&[
            ("[Content_Types].xml", CONTENT_TYPES),
            (
                "_rels/.rels",
                br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#,
            ),
            ("word/document.xml", DOCUMENT.as_bytes()),
            ("word/styles.xml", b"<w:styles xmlns:w=\"x\"/>"),
            ("word/_rels/document.xml.rels", document_rels.as_bytes()),
            ("word/_rels/settings.xml.rels", settings_rels.as_bytes()),
            ("word/media/image1.png", b"\x89PNG\r\n\x1a\nnot really a picture"),
        ])
}

#[test]
fn word_links_to_files_and_websites_are_cut_and_hyperlinks_kept() {
    let input = docx();
    let (output, cleaned) = clean(&input).unwrap();
    let rels = part(&output, "word/_rels/document.xml.rels");
    // Internal parts and the hyperlink are as they were.
    for kept in [
        format!(r#"<Relationship Id="rId1" Type="{R}/styles" Target="styles.xml"/>"#),
        format!(r#"<Relationship Id="rId2" Type="{R}/image" Target="media/image1.png"/>"#),
        format!(
            r#"<Relationship Id="rId4" Type="{R}/hyperlink" Target="https://example.com/?a=1&amp;b=2" TargetMode="External"/>"#
        ),
    ] {
        assert!(rels.contains(&kept), "{kept}");
    }
    // The linked picture, OLE object and subdocument point nowhere, and stay external.
    for (id, kind) in [
        ("rId3", "image"),
        ("rId5", "oleObject"),
        ("rId6", "subDocument"),
    ] {
        let cut = format!(
            r#"<Relationship Id="{id}" Type="{R}/{kind}" Target="{REMOVED_TARGET}" TargetMode="External"/>"#
        );
        assert!(rels.contains(&cut), "{cut}");
    }
    assert!(!rels.contains("tracker.example") && !rels.contains("server"));
    let settings = part(&output, "word/_rels/settings.xml.rels");
    assert!(settings.contains(&format!(
        r#"Target="{REMOVED_TARGET}" TargetMode="External""#
    )));
    assert!(!settings.contains("attacker"));
    // Linked objects update only when asked; everything else in the part is unchanged.
    let document = part(&output, "word/document.xml");
    assert!(document.contains(r#"r:id="rId5" UpdateMode="OnCall">"#));
    assert!(document.contains(
        r#"<w:objectLink r:id="rId5" w:progId="Excel.Sheet.12" w:updateMode="onCall"/>"#
    ));
    assert_eq!(
        document
            .replace("OnCall", "Always")
            .replace("onCall", "always"),
        DOCUMENT
    );
    assert_eq!(
        cleaned,
        Cleaned {
            external_links: 4,
            refreshes: 0,
            automatic_updates: 2,
            parts_rewritten: 3,
        }
    );
    // Every other part is copied as it was, still compressed the same way, in order.
    for name in [
        "[Content_Types].xml",
        "_rels/.rels",
        "word/styles.xml",
        "word/media/image1.png",
    ] {
        assert_eq!(raw(&output, name), raw(&input, name), "{name}");
    }
    let names =
        |bytes: &[u8]| -> Vec<String> { parts(bytes).into_iter().map(|(name, _)| name).collect() };
    assert_eq!(names(&output), names(&input));
}

#[test]
fn cleaning_twice_changes_nothing_more() {
    let (once, _) = clean(&docx()).unwrap();
    let (twice, cleaned) = clean(&once).unwrap();
    assert_eq!(cleaned, Cleaned::default());
    assert_eq!(parts(&twice), parts(&once));
}

#[test]
fn excel_connections_and_caches_dont_refresh() {
    let connections = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<connections xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><connection id="1" name="Web" type="4" refreshedVersion="8" background="1" refreshOnLoad="1" interval="5" saveData="1"><webPr url="https://data.example/feed" htmlTables="1"/></connection><connection id="2" name="Db" type="1" refreshOnLoad="0"><dbPr connection="DSN=x" command="SELECT 1"/></connection><connection id="3" name="Q" type="5" refreshOnLoad="true"/></connections>"#;
    let workbook = br#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><workbookPr refreshAllConnections="1" defaultThemeVersion="166925"/><sheets/></workbook>"#;
    let pivot = br#"<pivotCacheDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="x" r:id="rId1" refreshOnLoad="1" recordCount="3"><cacheSource type="external" connectionId="1"/></pivotCacheDefinition>"#;
    let query = br#"<queryTable xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" name="q" connectionId="1" refreshOnLoad="1" autoFormatId="16"/>"#;
    let sheet = br#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/><oleObjects><oleObject progId="Word.Document.12" link="[1]!''''" oleUpdate="OLEUPDATE_ALWAYS" shapeId="1025"/></oleObjects></worksheet>"#;
    let chart = br#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="x"><c:externalData r:id="rId1"><c:autoUpdate val="1"/></c:externalData></c:chartSpace>"#;
    let link_rels = format!(
        r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{R}/externalLinkPath" Target="https://share.example/Book2.xlsx" TargetMode="External"/></Relationships>"#
    );
    let link = br#"<externalLink xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="x"><externalBook r:id="rId1"><sheetDataSet><sheetData sheetId="0"><row r="1"><cell r="A1"><v>42</v></cell></row></sheetData></sheetDataSet></externalBook></externalLink>"#;
    let shared = br#"<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>refreshOnLoad="1" is only text here</t></si></sst>"#;
    let input = package(&[
        ("[Content_Types].xml", CONTENT_TYPES),
        ("xl/workbook.xml", workbook),
        ("xl/connections.xml", connections.as_bytes()),
        ("xl/pivotCache/pivotCacheDefinition1.xml", pivot),
        ("xl/queryTables/queryTable1.xml", query),
        ("xl/worksheets/sheet1.xml", sheet),
        ("xl/charts/chart1.xml", chart),
        ("xl/externalLinks/externalLink1.xml", link),
        (
            "xl/externalLinks/_rels/externalLink1.xml.rels",
            link_rels.as_bytes(),
        ),
        ("xl/sharedStrings.xml", shared),
    ]);
    let (output, cleaned) = clean(&input).unwrap();
    assert_eq!(
        part(&output, "xl/connections.xml"),
        connections
            .replace(
                r#"refreshOnLoad="1" interval="5""#,
                r#"refreshOnLoad="0" interval="0""#
            )
            .replace(r#"refreshOnLoad="true""#, r#"refreshOnLoad="0""#)
    );
    let expect = [
        (
            "xl/workbook.xml",
            r#"<workbookPr refreshAllConnections="0" defaultThemeVersion="166925"/>"#,
        ),
        (
            "xl/pivotCache/pivotCacheDefinition1.xml",
            r#"refreshOnLoad="0" recordCount="3">"#,
        ),
        ("xl/queryTables/queryTable1.xml", r#"refreshOnLoad="0""#),
        (
            "xl/worksheets/sheet1.xml",
            r#"link="[1]!''''" oleUpdate="OLEUPDATE_ONCALL""#,
        ),
        ("xl/charts/chart1.xml", r#"<c:autoUpdate val="0"/>"#),
    ];
    for (name, text) in expect {
        assert!(part(&output, name).contains(text), "{name}");
    }
    let rels = part(&output, "xl/externalLinks/_rels/externalLink1.xml.rels");
    assert!(rels.contains(&format!(
        r#"Target="{REMOVED_TARGET}" TargetMode="External""#
    )));
    // The other workbook's saved values, and text that only mentions a setting, stay.
    for name in [
        "xl/externalLinks/externalLink1.xml",
        "xl/sharedStrings.xml",
        "[Content_Types].xml",
    ] {
        assert_eq!(raw(&output, name), raw(&input, name), "{name}");
    }
    assert_eq!(
        cleaned,
        Cleaned {
            external_links: 1,
            refreshes: 5,
            automatic_updates: 2,
            parts_rewritten: 7,
        }
    );
}

#[test]
fn powerpoint_linked_objects_use_their_saved_picture() {
    let slide = r#"<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="x"><p:cSld><p:spTree><p:graphicFrame><a:graphic xmlns:a="y"><a:graphicData><p:oleObj name="Worksheet" r:id="rId2" imgW="1" imgH="1" progId="Excel.Sheet.12"><p:link updateAutomatic="1"/><p:pic><p:blipFill><a:blip r:embed="rId3"/></p:blipFill></p:pic></p:oleObj></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>"#;
    let slide_rels = format!(
        r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{R}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="{R}/oleObject" Target="file:///C:\Users\me\Book1.xlsx" TargetMode="External"/><Relationship Id="rId3" Type="{R}/image" Target="../media/image1.emf"/><Relationship Id="rId4" Type="{R}/hyperlink" Target="https://example.com" TargetMode="External"/><Relationship Id="rId5" Type="http://schemas.microsoft.com/office/2007/relationships/media" Target="https://cdn.example/clip.mp4" TargetMode="External"/></Relationships>"#
    );
    let input = package(&[
        ("[Content_Types].xml", CONTENT_TYPES),
        ("ppt/slides/slide1.xml", slide.as_bytes()),
        ("ppt/slides/_rels/slide1.xml.rels", slide_rels.as_bytes()),
    ]);
    let (output, cleaned) = clean(&input).unwrap();
    assert_eq!(
        part(&output, "ppt/slides/slide1.xml"),
        slide.replace(r#"updateAutomatic="1""#, r#"updateAutomatic="0""#)
    );
    let rels = part(&output, "ppt/slides/_rels/slide1.xml.rels");
    assert!(rels.contains(&format!(
        r#"Id="rId2" Type="{R}/oleObject" Target="{REMOVED_TARGET}""#
    )));
    assert!(rels.contains(r#"Target="../media/image1.emf"/>"#));
    assert!(rels.contains(r#"Target="https://example.com" TargetMode="External""#));
    assert!(!rels.contains("cdn.example"));
    assert_eq!(cleaned.external_links, 2);
    assert_eq!(cleaned.automatic_updates, 1);
}

#[test]
fn a_package_without_links_is_copied_unchanged() {
    let input = package(&[
            ("[Content_Types].xml", CONTENT_TYPES),
            (
                "word/document.xml",
                b"<w:document xmlns:w=\"x\"><w:body/></w:document>",
            ),
            (
                "word/_rels/document.xml.rels",
                br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="t" Target="styles.xml"/></Relationships>"#,
            ),
            (
                "customXml/item1.xml",
                b"<?xml version=\"1.0\" encoding=\"ISO-8859-1\"?><a>caf\xE9</a>",
            ),
        ]);
    let (output, cleaned) = clean(&input).unwrap();
    assert_eq!(cleaned, Cleaned::default());
    for (name, _) in parts(&input) {
        assert_eq!(raw(&output, &name), raw(&input, &name), "{name}");
    }
}

#[test]
fn utf16_parts_are_cleaned_too() {
    let rels = format!(
        r#"<?xml version="1.0" encoding="UTF-16"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{R}/image" Target="http://example.com/a.png" TargetMode="External"/></Relationships>"#
    );
    let utf16: Vec<u8> = [0xFF, 0xFE]
        .into_iter()
        .chain(rels.encode_utf16().flat_map(u16::to_le_bytes))
        .collect();
    let input = package(&[("word/_rels/document.xml.rels", &utf16)]);
    let (output, cleaned) = clean(&input).unwrap();
    assert_eq!(cleaned.external_links, 1);
    let output_parts = parts(&output);
    let (text, encoding) = decode(&output_parts[0].1).unwrap();
    assert_eq!(encoding, TextEncoding::Utf16Le);
    assert_eq!(
        text,
        rels.replace("http://example.com/a.png", REMOVED_TARGET)
    );
}

#[test]
fn a_rewritten_tag_keeps_its_other_attributes_and_their_escapes() {
    let xml = r#"<connections><connection id='1' name='Sales "EU" &amp; more' refreshOnLoad = '1'/><x refreshOnLoad="1"/></connections>"#;
    let mut counts = Cleaned::default();
    let out = rewrite(xml, PartKind::Xml, &mut counts).unwrap().unwrap();
    assert_eq!(
        out,
        r#"<connections><connection id="1" name="Sales &quot;EU&quot; &amp; more" refreshOnLoad="0"/><x refreshOnLoad="1"/></connections>"#
    );
    assert_eq!(counts.refreshes, 1);
}

#[test]
fn damaged_packages_are_refused() {
    assert!(matches!(
        clean(b"PK\x03\x04 not really a zip"),
        Err(SanitizeError::Malformed(_))
    ));
    // A relationships part that isn't XML, where a link may hide.
    let broken = package(&[(
        "word/_rels/document.xml.rels",
        br#"<Relationships><Relationship Target="http://x" TargetMode="External"></Relationships>"#,
    )]);
    let Err(SanitizeError::Malformed(detail)) = clean(&broken) else {
        panic!("broken XML accepted");
    };
    assert!(
        detail.starts_with("word/_rels/document.xml.rels:"),
        "{detail}"
    );
    // Not UTF-8, and mentions a setting.
    let latin1 = package(&[(
        "xl/connections.xml",
        b"<connections><connection refreshOnLoad=\"1\" name=\"\xE9\"/></connections>",
    )]);
    assert!(matches!(clean(&latin1), Err(SanitizeError::Malformed(_))));
    // The same attribute twice.
    let twice = package(&[(
        "xl/connections.xml",
        b"<connections><connection refreshOnLoad=\"0\" refreshOnLoad=\"1\"/></connections>",
    )]);
    assert!(matches!(clean(&twice), Err(SanitizeError::Malformed(_))));
}

#[test]
fn limits_stop_zip_bombs() {
    let limits = Limits {
        max_entries: 3,
        max_total_bytes: 1024 * 1024,
        max_part_bytes: 64 * 1024,
    };
    let run =
        |bytes: &[u8]| sanitize(bytes, Cursor::new(Vec::new()), &limits, &|| false).map(|_| ());

    let empty: &[u8] = &[];
    let many = package(&[
        ("a.bin", empty),
        ("b.bin", empty),
        ("c.bin", empty),
        ("d.bin", empty),
    ]);
    assert_eq!(run(&many), Err(SanitizeError::TooManyParts(3)));

    // 2 MB of zeros packs to a few KB: refused from the sizes the package declares.
    let zeros = vec![0u8; 2 * 1024 * 1024];
    let bomb = package(&[("media/a.bin", &zeros)]);
    assert!(bomb.len() < 64 * 1024);
    assert_eq!(run(&bomb), Err(SanitizeError::TooLarge));

    // A part to clean that is bigger than one part held in memory may be.
    let big = format!("<a TargetMode=\"External\">{}</a>", " ".repeat(100 * 1024));
    assert_eq!(
        run(&package(&[("_rels/.rels", big.as_bytes())])),
        Err(SanitizeError::PartTooLarge {
            part: "_rels/.rels".to_string(),
            limit: 64 * 1024
        })
    );
    // A big part with nothing to clean is only scanned, never held in memory: fine.
    let sheet = format!("<sheetData>{}</sheetData>", "<row/>".repeat(100 * 1024));
    assert_eq!(
        run(&package(&[("xl/worksheets/sheet1.xml", sheet.as_bytes())])),
        Ok(())
    );
    // What is scanned counts against the total too (whatever the package declares).
    let tight = Limits {
        max_total_bytes: 600 * 1024,
        ..limits
    };
    assert_eq!(
        sanitize(
            &package(&[("a.xml", sheet.as_bytes())]),
            Cursor::new(Vec::new()),
            &tight,
            &|| false
        )
        .map(|_| ()),
        Err(SanitizeError::TooLarge)
    );

    // Within the limits: fine.
    assert_eq!(
        run(&package(&[("_rels/.rels", b"<Relationships/>")])),
        Ok(())
    );
}

#[test]
fn ooxml_is_told_by_its_content_not_only_its_extension() {
    let docx = docx();
    for ext in [
        "docx", "DOCM", "xlsx", "xlsm", "xlsb", "pptx", "pptm", "ppsx", "dotx", "potx",
    ] {
        assert!(is_ooxml(ext, &docx), "{ext}");
    }
    // A .docx renamed .doc (or .xls, .ppt, .pps, .rtf, .odt): Office opens it as what it is.
    for ext in ["doc", "xls", "ppt", "pps", "rtf", "odt"] {
        assert!(is_ooxml(ext, &docx), "{ext}");
    }
    // A damaged ZIP is cleaned too, which refuses it.
    assert!(is_ooxml("doc", b"PK\x03\x04 not really a zip"));
    // OpenDocument: a ZIP without [Content_Types].xml.
    let odt = package(&[
        ("mimetype", b"application/vnd.oasis.opendocument.text"),
        ("content.xml", b"<office:document-content/>"),
    ]);
    for ext in ["odt", "ods", "odp", "doc"] {
        assert!(!is_ooxml(ext, &odt), "{ext}");
    }
    // Not a ZIP: the old binary formats, RTF, and an encrypted .docx (a Compound File).
    assert!(!is_ooxml("rtf", br"{\rtf1}"));
    assert!(!is_ooxml(
        "docx",
        &[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]
    ));
}

#[test]
fn parts_are_found_by_relationship_and_content_type_not_by_name() {
    let connections = br#"<connections><connection id="1" refreshOnLoad="1"/></connections>"#;
    let workbook_rels = format!(
        r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{R}/connections" Target="../customXml/conn.bin"/><Relationship Id="rId2" Type="{R}/image" Target="../media/a.png"/></Relationships>"#
    );
    let types = br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="dat" ContentType="application/xml"/><Override PartName="/customXml/Pivot%20cache.bin" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheDefinition+xml"/></Types>"#;
    let pivot = br#"<pivotCacheDefinition refreshOnLoad="1"/>"#;
    let media = b"refreshOnLoad=\"1\" in a picture";
    let input = package(&[
        ("[Content_Types].xml", types),
        ("xl/workbook.xml", b"<workbook/>"),
        ("xl/_rels/workbook.xml.rels", workbook_rels.as_bytes()),
        ("customXml/conn.bin", connections),
        ("customXml/Pivot cache.bin", pivot),
        ("xl/query.dat", br#"<queryTable refreshOnLoad="1"/>"#),
        ("media/a.png", media),
    ]);
    let (output, cleaned) = clean(&input).unwrap();
    assert!(part(&output, "customXml/conn.bin").contains(r#"refreshOnLoad="0""#));
    assert!(part(&output, "customXml/Pivot cache.bin").contains(r#"refreshOnLoad="0""#));
    assert!(part(&output, "xl/query.dat").contains(r#"refreshOnLoad="0""#));
    assert_eq!(raw(&output, "media/a.png"), raw(&input, "media/a.png"));
    assert_eq!(cleaned.refreshes, 3);
}

#[test]
fn a_target_with_a_signed_escape_still_finds_its_part() {
    // "%+4" isn't an escape: the target is the part's literal name, which is checked.
    let connections = br#"<connections><connection id="1" refreshOnLoad="1"/></connections>"#;
    let rels = format!(
        r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{R}/connections" Target="../customXml/conn%+41.bin"/></Relationships>"#
    );
    let input = package(&[
        (
            "[Content_Types].xml",
            br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>"#,
        ),
        ("xl/workbook.xml", b"<workbook/>"),
        ("xl/_rels/workbook.xml.rels", rels.as_bytes()),
        ("customXml/conn%+41.bin", connections),
    ]);
    let (output, cleaned) = clean(&input).unwrap();
    assert!(part(&output, "customXml/conn%+41.bin").contains(r#"refreshOnLoad="0""#));
    assert_eq!(cleaned.refreshes, 1);
}

#[test]
fn values_are_compared_with_their_references_decoded() {
    let rels = format!(
        r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{R}/styles" Target="styles.xml" TargetMode="&#73;nternal"/><Relationship Id="rId2" Type="{R}/hyperlin&#107;" Target="https://example.com/" TargetMode="External"/><Relationship Id="rId3" Type="{R}/image" Target="http://example.com/a.png" TargetMode="E&#x78;ternal"/></Relationships>"#
    );
    let document = br#"<w:document xmlns:w="x" xmlns:o="y"><o:OLEObject Type="Link" UpdateMode="&#65;lways"/><w:objectLink w:updateMode="alway&#115;"/></w:document>"#;
    let input = package(&[
        ("word/_rels/document.xml.rels", rels.as_bytes()),
        ("word/document.xml", document),
    ]);
    let (output, cleaned) = clean(&input).unwrap();
    let rels_out = part(&output, "word/_rels/document.xml.rels");
    assert!(rels_out.contains(r#"Target="styles.xml" TargetMode="&#73;nternal"/>"#));
    assert!(rels_out.contains(&format!(
        r#"Type="{R}/hyperlin&#107;" Target="https://example.com/" TargetMode="External"/>"#
    )));
    // The changed tag keeps its other attributes as written.
    assert!(rels_out.contains(&format!(
            r#"<Relationship Id="rId3" Type="{R}/image" Target="{REMOVED_TARGET}" TargetMode="E&#x78;ternal"/>"#
        )));
    let document_out = part(&output, "word/document.xml");
    assert!(document_out.contains(r#"UpdateMode="OnCall""#));
    assert!(document_out.contains(r#"w:updateMode="onCall""#));
    assert_eq!(cleaned.external_links, 1);
    assert_eq!(cleaned.automatic_updates, 2);
}

#[test]
fn utf16_parts_without_a_byte_order_mark_are_cleaned_too() {
    let rels = format!(
        r#"<?xml version="1.0" encoding="UTF-16"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{R}/image" Target="http://example.com/a.png" TargetMode="External"/></Relationships>"#
    );
    for little in [true, false] {
        let bytes: Vec<u8> = rels
            .encode_utf16()
            .flat_map(|unit| {
                if little {
                    unit.to_le_bytes()
                } else {
                    unit.to_be_bytes()
                }
            })
            .collect();
        let input = package(&[("word/_rels/document.xml.rels", &bytes)]);
        let (output, cleaned) = clean(&input).unwrap();
        assert_eq!(cleaned.external_links, 1);
        let data = &parts(&output)[0].1;
        let expected: Vec<u8> = rels
            .replace("http://example.com/a.png", REMOVED_TARGET)
            .encode_utf16()
            .flat_map(|unit| {
                if little {
                    unit.to_le_bytes()
                } else {
                    unit.to_be_bytes()
                }
            })
            .collect();
        assert_eq!(data, &expected, "little endian: {little}");
    }
}

#[test]
fn cleaning_stops_when_the_conversion_is_cancelled() {
    let stopped = sanitize(&docx(), Cursor::new(Vec::new()), &LIMITS, &|| true);
    assert_eq!(stopped.map(|_| ()), Err(SanitizeError::Stopped));
}
