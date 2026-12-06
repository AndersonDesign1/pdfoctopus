// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Cleaning the temporary copy of a Word, Excel or PowerPoint 2007+ file (an OOXML package: a
// ZIP of XML parts) before Office opens it, so that Office doesn't reach another file or the
// network while converting it. Only the copy in the conversion's own folder is changed; the
// user's file is never touched. Plain Rust, built and tested on every platform.
//
// What is changed, and nothing else:
// - Relationships (`*.rels`) that point outside the package (`TargetMode="External"`): linked
//   pictures, linked OLE objects, attached templates, frames, subdocuments, links to other
//   workbooks, linked audio and video, mail merge data sources. Their target is replaced by
//   `REMOVED_TARGET`, a relative name that doesn't exist in the conversion's own folder, so
//   Office finds nothing to fetch. The relationship itself is kept, so every `r:id` still
//   resolves and Office has no reason to offer a repair. Hyperlinks are kept unchanged: Office
//   doesn't follow them while converting, and they stay links in the PDF.
// - Excel: data connections (`xl/connections.xml`) don't refresh on open or on a timer, the
//   workbook's "refresh all connections on open" is off, and pivot caches and query tables
//   don't refresh on load. Their saved data is used.
// - Linked objects set to update automatically (PowerPoint `p:link`, Word `w:objectLink` and
//   VML `o:OLEObject`, Excel `oleObject`, charts' `c:autoUpdate`) update only when asked, so
//   Office shows their saved picture.
//
// Parts are rewritten only where one of these is found, and only the start tags concerned
// are replaced: the rest of the part is copied as it was, and every other part is copied
// byte for byte (still compressed). Sizes are checked before anything is unpacked, and
// unpacking stops at the limits, so a ZIP bomb fails with an error instead of filling memory.

use std::io::{Cursor, Read, Seek, Write};

use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

/// What an external relationship's target becomes: a relative name, resolved next to the copy
/// in the conversion's own temporary folder, where no such file exists. Never a network path.
pub const REMOVED_TARGET: &str = "pdfoctopus-removed-link";

/// The OOXML formats (ZIP packages) by extension. `.xlsb` is one too, but its workbook,
/// connections and pivot caches are binary parts: only its relationships are cleaned.
const OOXML_EXTENSIONS: &[&str] = &[
    "docx", "docm", "dotx", "dotm", "xlsx", "xlsm", "xltx", "xltm", "xlsb", "xlam", "pptx", "pptm",
    "potx", "potm", "ppsx", "ppsm", "ppam",
];

/// How much a package may hold.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// Parts (ZIP entries) in the package.
    pub max_entries: usize,
    /// The unpacked size of all parts together, as the package declares it, and of the
    /// parts that are actually unpacked to be checked.
    pub max_total_bytes: u64,
    /// The unpacked size of one part that is checked.
    pub max_part_bytes: u64,
}

/// The limits used for conversions: generous for real documents (a large workbook has a few
/// thousand parts), far below what a ZIP bomb unpacks to.
pub const LIMITS: Limits = Limits {
    max_entries: 20_000,
    max_total_bytes: 4 * super::MAX_INPUT_BYTES as u64,
    max_part_bytes: super::MAX_INPUT_BYTES as u64,
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SanitizeError {
    /// Not a ZIP file that can be read, or a part that can't be unpacked or read as XML.
    Malformed(String),
    TooManyParts(usize),
    /// Unpacks to more than the limit.
    TooLarge,
}

impl SanitizeError {
    /// The reason, for the user (it follows "couldn't be checked for links").
    pub fn detail(&self) -> String {
        match self {
            SanitizeError::Malformed(detail) => {
                format!("It may be damaged ({detail})")
            }
            SanitizeError::TooManyParts(limit) => {
                format!("It holds more than {limit} parts")
            }
            SanitizeError::TooLarge => "It unpacks to more data than PDFoctopus allows".to_string(),
        }
    }
}

impl From<zip::result::ZipError> for SanitizeError {
    fn from(err: zip::result::ZipError) -> Self {
        SanitizeError::Malformed(err.to_string())
    }
}

impl From<std::io::Error> for SanitizeError {
    fn from(err: std::io::Error) -> Self {
        SanitizeError::Malformed(err.to_string())
    }
}

/// What was changed, for the tests and the log.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Cleaned {
    /// External relationships whose target was replaced.
    pub external_links: usize,
    /// Refresh settings turned off (connections, pivot caches, query tables, the workbook).
    pub refreshes: usize,
    /// Linked objects switched from automatic to manual update.
    pub automatic_updates: usize,
    /// Parts written anew (the rest were copied unchanged).
    pub parts_rewritten: usize,
}

/// Whether the file is an OOXML package this module cleans: one of the OOXML extensions,
/// and a ZIP file. (An encrypted OOXML file is a Compound File instead; those are refused
/// before this, in `inspect_input`.)
pub fn is_ooxml(ext: &str, bytes: &[u8]) -> bool {
    OOXML_EXTENSIONS
        .iter()
        .any(|known| known.eq_ignore_ascii_case(ext))
        && bytes.starts_with(b"PK\x03\x04")
}

/// Writes a cleaned copy of the package `bytes` to `out`.
pub fn sanitize<W: Write + Seek>(
    bytes: &[u8],
    out: W,
    limits: &Limits,
) -> Result<(W, Cleaned), SanitizeError> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))?;
    let count = archive.len();
    if count > limits.max_entries {
        return Err(SanitizeError::TooManyParts(limits.max_entries));
    }
    let mut declared: u64 = 0;
    for index in 0..count {
        declared = declared.saturating_add(archive.by_index_raw(index)?.size());
    }
    if declared > limits.max_total_bytes {
        return Err(SanitizeError::TooLarge);
    }

    let mut cleaned = Cleaned::default();
    let mut unpacked: u64 = 0;
    let mut writer = ZipWriter::new(out);
    for index in 0..count {
        let (name, kind) = {
            let entry = archive.by_index_raw(index)?;
            let name = entry.name()?.into_owned();
            let kind = if entry.is_dir() {
                None
            } else {
                part_kind(&name)
            };
            (name, kind)
        };
        let mut rewritten = None;
        if let Some(kind) = kind {
            let mut entry = archive.by_index(index)?;
            let allowed = limits
                .max_part_bytes
                .min(limits.max_total_bytes.saturating_sub(unpacked));
            let mut data = Vec::new();
            // Reading to the end also checks the part's CRC.
            (&mut entry)
                .take(allowed.saturating_add(1))
                .read_to_end(&mut data)?;
            if data.len() as u64 > allowed {
                return Err(SanitizeError::TooLarge);
            }
            unpacked += data.len() as u64;
            if let Some(new) = clean_part(kind, &data, &mut cleaned)
                .map_err(|detail| SanitizeError::Malformed(format!("{name}: {detail}")))?
            {
                rewritten = Some((new, entry.last_modified()));
            }
        }
        match rewritten {
            Some((data, modified)) => {
                let mut options = SimpleFileOptions::default()
                    .compression_method(CompressionMethod::Deflated)
                    .large_file(data.len() as u64 >= u64::from(u32::MAX));
                if let Some(modified) = modified {
                    options = options.last_modified_time(modified);
                }
                writer.start_file(name, options)?;
                writer.write_all(&data)?;
                cleaned.parts_rewritten += 1;
            }
            None => writer.raw_copy_file(archive.by_index_raw(index)?)?,
        }
    }
    Ok((writer.finish()?, cleaned))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PartKind {
    Relationships,
    Xml,
}

/// Which parts are checked: relationships, and XML parts outside `customXml/` (data the
/// document carries, in whatever encoding, that Office doesn't act on).
fn part_kind(name: &str) -> Option<PartKind> {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".rels") {
        Some(PartKind::Relationships)
    } else if lower.ends_with(".xml") && !lower.starts_with("customxml/") {
        Some(PartKind::Xml)
    } else {
        None
    }
}

/// Words one of the edits needs to see in a part; parts without any are copied unchanged
/// without being parsed.
fn keywords(kind: PartKind) -> &'static [&'static str] {
    match kind {
        PartKind::Relationships => &["TargetMode"],
        PartKind::Xml => &[
            "refreshOnLoad",
            "refreshAllConnections",
            "interval",
            "updateAutomatic",
            "updateMode",
            "UpdateMode",
            "oleUpdate",
            "autoUpdate",
        ],
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TextEncoding {
    Utf8,
    Utf8Bom,
    Utf16Le,
    Utf16Be,
}

/// A part's text, from its byte order mark (XML parts are UTF-8 or, with a BOM, UTF-16).
fn decode(data: &[u8]) -> Option<(String, TextEncoding)> {
    let utf16 = |rest: &[u8], from: fn([u8; 2]) -> u16| {
        if !rest.len().is_multiple_of(2) {
            return None;
        }
        let units: Vec<u16> = rest
            .chunks_exact(2)
            .map(|pair| from([pair[0], pair[1]]))
            .collect();
        String::from_utf16(&units).ok()
    };
    if let Some(rest) = data.strip_prefix(b"\xEF\xBB\xBF") {
        let text = std::str::from_utf8(rest).ok()?;
        Some((text.to_string(), TextEncoding::Utf8Bom))
    } else if let Some(rest) = data.strip_prefix(b"\xFF\xFE") {
        Some((utf16(rest, u16::from_le_bytes)?, TextEncoding::Utf16Le))
    } else if let Some(rest) = data.strip_prefix(b"\xFE\xFF") {
        Some((utf16(rest, u16::from_be_bytes)?, TextEncoding::Utf16Be))
    } else {
        let text = std::str::from_utf8(data).ok()?;
        Some((text.to_string(), TextEncoding::Utf8))
    }
}

fn encode(text: &str, encoding: TextEncoding) -> Vec<u8> {
    match encoding {
        TextEncoding::Utf8 => text.as_bytes().to_vec(),
        TextEncoding::Utf8Bom => [b"\xEF\xBB\xBF".as_slice(), text.as_bytes()].concat(),
        TextEncoding::Utf16Le => [0xFF, 0xFE]
            .into_iter()
            .chain(text.encode_utf16().flat_map(u16::to_le_bytes))
            .collect(),
        TextEncoding::Utf16Be => [0xFE, 0xFF]
            .into_iter()
            .chain(text.encode_utf16().flat_map(u16::to_be_bytes))
            .collect(),
    }
}

/// The part cleaned, or `None` if nothing in it needed to change.
fn clean_part(
    kind: PartKind,
    data: &[u8],
    cleaned: &mut Cleaned,
) -> Result<Option<Vec<u8>>, String> {
    let words = keywords(kind);
    let Some((text, encoding)) = decode(data) else {
        // Not UTF-8 or UTF-16, so not a part Office reads as XML. Refused only if it may hold
        // something that would need changing.
        let suspicious = words.iter().any(|word| {
            data.windows(word.len())
                .any(|window| window == word.as_bytes())
        });
        return if suspicious {
            Err("not readable as UTF-8 or UTF-16 XML".to_string())
        } else {
            Ok(None)
        };
    };
    if !words.iter().any(|word| text.contains(word)) {
        return Ok(None);
    }
    let mut counts = Cleaned::default();
    let new = rewrite(&text, kind, &mut counts).map_err(|err| err.to_string())?;
    Ok(new.map(|new| {
        cleaned.external_links += counts.external_links;
        cleaned.refreshes += counts.refreshes;
        cleaned.automatic_updates += counts.automatic_updates;
        encode(&new, encoding)
    }))
}

/// One attribute of a start tag: its name as written and its raw (still escaped) value.
type Attr = (String, String);

/// Goes through the XML and replaces the start tags an edit changes, copying everything
/// between them as it is. `None` if nothing changed.
fn rewrite(
    text: &str,
    kind: PartKind,
    counts: &mut Cleaned,
) -> Result<Option<String>, quick_xml::Error> {
    let mut reader = Reader::from_str(text);
    reader.config_mut().trim_text(false);
    let mut out = String::new();
    let mut copied = 0usize;
    loop {
        let start = position(&reader);
        let (tag, empty) = match reader.read_event()? {
            Event::Eof => break,
            Event::Start(tag) => (tag, false),
            Event::Empty(tag) => (tag, true),
            _ => continue,
        };
        let Some(mut attrs) = interesting(kind, &tag)? else {
            continue;
        };
        if !edit(kind, local(tag.name().as_ref()), &mut attrs, counts) {
            continue;
        }
        let end = position(&reader);
        out.push_str(&text[copied..start]);
        out.push('<');
        out.push_str(tag.name().as_ref());
        for (key, value) in &attrs {
            out.push(' ');
            out.push_str(key);
            out.push_str("=\"");
            // A value that was in single quotes may hold a double quote.
            out.push_str(&value.replace('"', "&quot;"));
            out.push('"');
        }
        out.push_str(if empty { "/>" } else { ">" });
        copied = end;
    }
    if copied == 0 {
        return Ok(None);
    }
    out.push_str(&text[copied..]);
    Ok(Some(out))
}

fn position(reader: &Reader<&[u8]>) -> usize {
    usize::try_from(reader.buffer_position()).unwrap_or(usize::MAX)
}

/// The part of a name after its prefix.
fn local(name: &str) -> &str {
    name.rsplit(':').next().unwrap_or(name)
}

/// The elements an edit may change.
const ELEMENTS: &[&str] = &[
    "connection",
    "pivotCacheDefinition",
    "queryTable",
    "workbookPr",
    "link",
    "objectLink",
    "OLEObject",
    "oleObject",
    "autoUpdate",
];

/// The attributes of a start tag an edit may change, or `None` for any other tag.
fn interesting(
    kind: PartKind,
    tag: &BytesStart<'_>,
) -> Result<Option<Vec<Attr>>, quick_xml::Error> {
    let name = tag.name();
    let name = local(name.as_ref());
    let wanted = match kind {
        PartKind::Relationships => name == "Relationship",
        PartKind::Xml => ELEMENTS.contains(&name),
    };
    if !wanted {
        return Ok(None);
    }
    let mut attrs = Vec::new();
    for attr in tag.attributes() {
        let attr = attr.map_err(quick_xml::Error::from)?;
        attrs.push((attr.key.as_ref().to_string(), attr.value.into_owned()));
    }
    Ok(Some(attrs))
}

fn value<'a>(attrs: &'a [Attr], name: &str) -> Option<&'a str> {
    attrs
        .iter()
        .find(|(key, _)| local(key) == name)
        .map(|(_, value)| value.as_str())
}

/// Sets attribute `name` (whatever its prefix) to `new` where `wrong` says its value must
/// change. Whether it did.
fn set(attrs: &mut [Attr], name: &str, wrong: impl Fn(&str) -> bool, new: &str) -> bool {
    let mut changed = false;
    for (key, value) in attrs.iter_mut() {
        if local(key) == name && wrong(value.trim()) {
            *value = new.to_string();
            changed = true;
        }
    }
    changed
}

/// An `xsd:boolean` that is (or may be) true.
fn not_false(value: &str) -> bool {
    value != "0" && value != "false"
}

/// The edits. Whether `attrs` changed.
fn edit(kind: PartKind, element: &str, attrs: &mut [Attr], counts: &mut Cleaned) -> bool {
    if kind == PartKind::Relationships {
        let external = value(attrs, "TargetMode").is_some_and(|mode| mode.trim() != "Internal");
        let hyperlink =
            value(attrs, "Type").is_some_and(|kind| kind.trim().ends_with("/hyperlink"));
        if external
            && !hyperlink
            && set(
                attrs,
                "Target",
                |target| target != REMOVED_TARGET,
                REMOVED_TARGET,
            )
        {
            counts.external_links += 1;
            return true;
        }
        return false;
    }
    let (refresh, update) = match element {
        // Excel data connections: no refresh on open, none on a timer (minutes).
        "connection" => {
            let on_load = set(attrs, "refreshOnLoad", not_false, "0");
            let timer = set(attrs, "interval", |minutes| minutes != "0", "0");
            (on_load || timer, false)
        }
        "pivotCacheDefinition" | "queryTable" => {
            (set(attrs, "refreshOnLoad", not_false, "0"), false)
        }
        "workbookPr" => (set(attrs, "refreshAllConnections", not_false, "0"), false),
        // PowerPoint's linked OLE objects.
        "link" => (false, set(attrs, "updateAutomatic", not_false, "0")),
        // Word's linked OLE objects: OOXML and VML.
        "objectLink" => (
            false,
            set(attrs, "updateMode", |mode| mode == "always", "onCall"),
        ),
        "OLEObject" => (
            false,
            set(attrs, "UpdateMode", |mode| mode == "Always", "OnCall"),
        ),
        // Excel's linked OLE objects.
        "oleObject" => (
            false,
            set(
                attrs,
                "oleUpdate",
                |mode| mode == "OLEUPDATE_ALWAYS",
                "OLEUPDATE_ONCALL",
            ),
        ),
        // Charts linked to another workbook.
        "autoUpdate" => (false, set(attrs, "val", not_false, "0")),
        _ => (false, false),
    };
    counts.refreshes += usize::from(refresh);
    counts.automatic_updates += usize::from(update);
    refresh || update
}

#[cfg(test)]
mod tests {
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
        sanitize(bytes, Cursor::new(Vec::new()), &LIMITS)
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
        let names = |bytes: &[u8]| -> Vec<String> {
            parts(bytes).into_iter().map(|(name, _)| name).collect()
        };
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
        let (text, encoding) = decode(&parts(&output)[0].1).unwrap();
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
        let run = |bytes: &[u8]| sanitize(bytes, Cursor::new(Vec::new()), &limits).map(|_| ());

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

        // A part to check that is bigger than one part may be.
        let big = format!("<a TargetMode=\"External\">{}</a>", " ".repeat(100 * 1024));
        assert_eq!(
            run(&package(&[("_rels/.rels", big.as_bytes())])),
            Err(SanitizeError::TooLarge)
        );

        // Within the limits: fine.
        assert_eq!(
            run(&package(&[("_rels/.rels", b"<Relationships/>")])),
            Ok(())
        );
    }

    #[test]
    fn only_ooxml_zip_files_are_cleaned() {
        for ext in [
            "docx", "DOCM", "xlsx", "xlsm", "xlsb", "pptx", "pptm", "ppsx", "dotx", "potx",
        ] {
            assert!(is_ooxml(ext, b"PK\x03\x04rest"), "{ext}");
        }
        for ext in [
            "doc", "xls", "ppt", "pps", "rtf", "odt", "ods", "odp", "csv",
        ] {
            assert!(!is_ooxml(ext, b"PK\x03\x04rest"), "{ext}");
        }
        // An encrypted .docx is a Compound File, not a ZIP.
        assert!(!is_ooxml(
            "docx",
            &[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]
        ));
    }

    #[test]
    fn the_copy_office_opens_is_cleaned_and_other_formats_are_left_alone() {
        let dir =
            std::env::temp_dir().join(format!("pdfoctopus-sanitize-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        let docx_path = dir.join("a.docx");
        super::super::write_copy(&docx_path, "docx", &docx()).unwrap();
        let written = std::fs::read(&docx_path).unwrap();
        assert!(part(&written, "word/_rels/document.xml.rels").contains(REMOVED_TARGET));

        let rtf = br"{\rtf1 {\field{\*\fldinst INCLUDEPICTURE http://example.com/a.png}}}";
        let rtf_path = dir.join("a.rtf");
        super::super::write_copy(&rtf_path, "rtf", rtf).unwrap();
        assert_eq!(std::fs::read(&rtf_path).unwrap(), rtf);

        let bad_path = dir.join("b.docx");
        let err = super::super::write_copy(&bad_path, "docx", b"PK\x03\x04broken").unwrap_err();
        assert_eq!(err.code(), "failed");
        assert!(
            err.message().contains("couldn't check this one"),
            "{}",
            err.message()
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
