// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Small fixes to the package MuPDF's writer makes, and the check that it's complete:
//
// - Word: font sizes are written with decimals (`<w:sz w:val="39.980000"/>`, in half points),
//   but the format only allows whole numbers there, and a strict reader (Word among them) can
//   refuse the whole document. They're rounded to the nearest half point.
// - OpenDocument: the `mimetype` part must come first, uncompressed, so programs can tell what
//   the file is from its first bytes; MuPDF writes it fourth. It's moved to the front.
//
// Every other part is copied as it is, still compressed. Reading the package (and the text part
// in full) is also the check that the writer finished: it reports nothing when writing fails.

use std::io::{Cursor, Read, Seek, Write};

use zip::result::{ZipError, ZipResult};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use super::{WordFormat, MAX_OUTPUT_BYTES};

/// The error for a part larger than `MAX_OUTPUT_BYTES` once unpacked: the document is too
/// large, rather than broken.
pub const PART_TOO_LARGE: &str = "a part of the document is too large";

/// The fixed package. Fails if it isn't a readable ZIP with the format's text part, or with
/// `PART_TOO_LARGE` if a part it reads is over `MAX_OUTPUT_BYTES` unpacked.
pub fn tidy(package: &[u8], format: WordFormat) -> ZipResult<Vec<u8>> {
    tidy_within(
        Cursor::new(package),
        package.len(),
        format,
        MAX_OUTPUT_BYTES,
    )
}

/// `tidy`, reading the package from a file instead of memory, so only the fixed copy is held
/// in full (near the size limit, two copies at once would need twice the memory).
pub fn tidy_file(path: &std::path::Path, format: WordFormat) -> ZipResult<Vec<u8>> {
    let file = std::fs::File::open(path)?;
    let size = file.metadata()?.len() as usize;
    tidy_within(
        std::io::BufReader::new(file),
        size,
        format,
        MAX_OUTPUT_BYTES,
    )
}

fn tidy_within<R: Read + Seek>(
    package: R,
    size: usize,
    format: WordFormat,
    limit: usize,
) -> ZipResult<Vec<u8>> {
    let mut archive = ZipArchive::new(package)?;
    let main = read_part(&mut archive, format.main_part(), limit)?;
    let mut writer = ZipWriter::new(Cursor::new(Vec::with_capacity(size)));
    let deflated = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    match format {
        WordFormat::Odt => {
            let mimetype = read_part(&mut archive, "mimetype", limit)?;
            writer.start_file(
                "mimetype",
                SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
            )?;
            writer.write_all(&mimetype)?;
            for index in 0..archive.len() {
                let part = archive.by_index_raw(index)?;
                if part.name_raw() != b"mimetype" {
                    writer.raw_copy_file(part)?;
                }
            }
        }
        WordFormat::Docx => {
            let text =
                String::from_utf8(main).map_err(|_| ZipError::InvalidArchive("text".into()))?;
            for index in 0..archive.len() {
                let part = archive.by_index_raw(index)?;
                if part.name_raw() == format.main_part().as_bytes() {
                    drop(part);
                    writer.start_file(format.main_part(), deflated)?;
                    writer.write_all(whole_font_sizes(&text).as_bytes())?;
                } else {
                    writer.raw_copy_file(part)?;
                }
            }
        }
    }
    Ok(writer.finish()?.into_inner())
}

/// A part, read in full (which checks it isn't cut short). One larger than `limit` is refused
/// (`PART_TOO_LARGE`), never cut short.
fn read_part<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
    limit: usize,
) -> ZipResult<Vec<u8>> {
    let mut data = Vec::new();
    archive
        .by_name(name)?
        .take(limit as u64 + 1)
        .read_to_end(&mut data)?;
    if data.len() > limit {
        return Err(ZipError::InvalidArchive(PART_TOO_LARGE.into()));
    }
    Ok(data)
}

/// Whether `tidy` failed because a part was too large.
pub fn is_too_large(error: &ZipError) -> bool {
    matches!(error, ZipError::InvalidArchive(message) if message == PART_TOO_LARGE)
}

/// `<w:sz w:val="39.980000"/>` → `<w:sz w:val="40"/>`, and the same for `w:szCs`. Anything
/// else, and a value that isn't a number, is left as it is.
pub fn whole_font_sizes(xml: &str) -> String {
    let mut out = String::with_capacity(xml.len());
    let mut rest = xml;
    while let Some(at) = rest.find("<w:sz") {
        let after = &rest[at..];
        let Some(prefix) = ["<w:sz w:val=\"", "<w:szCs w:val=\""]
            .into_iter()
            .find(|prefix| after.starts_with(prefix))
        else {
            out.push_str(&rest[..at + 5]);
            rest = &rest[at + 5..];
            continue;
        };
        let start = at + prefix.len();
        out.push_str(&rest[..start]);
        rest = &rest[start..];
        let Some(end) = rest.find('"') else {
            break;
        };
        let value = &rest[..end];
        match value.parse::<f64>() {
            Ok(size) if size.is_finite() && value.contains('.') => {
                out.push_str(&(size.round().clamp(1.0, 3276.0) as u32).to_string());
            }
            _ => out.push_str(value),
        }
        rest = &rest[end..];
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A Word package whose text part is `text`.
    fn docx(text: &str) -> Vec<u8> {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        writer
            .start_file("word/document.xml", SimpleFileOptions::default())
            .unwrap();
        writer.write_all(text.as_bytes()).unwrap();
        writer.finish().unwrap().into_inner()
    }

    #[test]
    fn tidying_from_a_file_gives_the_same_document() {
        let package = docx(r#"<w:sz w:val="39.980000"/>"#);
        let dir = tempfile_dir();
        let path = dir.join("document.docx");
        std::fs::write(&path, &package).unwrap();
        assert_eq!(
            tidy_file(&path, WordFormat::Docx).unwrap(),
            tidy(&package, WordFormat::Docx).unwrap()
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn tempfile_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "pdfoctopus-tidy-test-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_part_over_the_limit_is_refused_not_cut_short() {
        let text = r#"<w:t>0123456789</w:t>"#;
        let package = docx(text);
        // Exactly at the limit: kept whole.
        let tidied = tidy_within(
            Cursor::new(&package),
            package.len(),
            WordFormat::Docx,
            text.len(),
        )
        .unwrap();
        let mut archive = ZipArchive::new(Cursor::new(tidied.as_slice())).unwrap();
        let mut back = String::new();
        archive
            .by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut back)
            .unwrap();
        assert_eq!(back, text);
        // One byte over: refused, and reported as too large.
        let error = tidy_within(
            Cursor::new(&package),
            package.len(),
            WordFormat::Docx,
            text.len() - 1,
        )
        .unwrap_err();
        assert!(is_too_large(&error), "{error:?}");
        // Anything else that's wrong isn't "too large".
        let error = tidy(b"not a zip", WordFormat::Docx).unwrap_err();
        assert!(!is_too_large(&error), "{error:?}");
    }

    #[test]
    fn font_sizes_become_whole_half_points() {
        assert_eq!(
            whole_font_sizes(
                r#"<w:rPr><w:sz w:val="39.980000"/><w:szCs w:val="20.500000"/></w:rPr>"#
            ),
            r#"<w:rPr><w:sz w:val="40"/><w:szCs w:val="21"/></w:rPr>"#
        );
        // Left alone: whole numbers, other elements and attributes, and what isn't a number.
        for xml in [
            r#"<w:sz w:val="22"/>"#,
            r#"<w:top w:val="double" w:sz="2"/>"#,
            r#"<w:szX w:val="1.5"/>"#,
            r#"<w:sz w:val="big"/>"#,
            r#"<w:t>w:sz w:val="1.5" is text</w:t>"#,
            "",
            "<w:sz",
            r#"<w:sz w:val="1.5"#,
        ] {
            assert_eq!(whole_font_sizes(xml), xml);
        }
        // Tiny and huge sizes stay in what Word allows (1 to 1638 points).
        assert_eq!(
            whole_font_sizes(r#"<w:sz w:val="0.200000"/><w:sz w:val="9999.5"/>"#),
            r#"<w:sz w:val="1"/><w:sz w:val="3276"/>"#
        );
        // Text that isn't ASCII around it is kept.
        assert_eq!(
            whole_font_sizes(r#"Ünïcode <w:sz w:val="9.6"/> 日本"#),
            r#"Ünïcode <w:sz w:val="10"/> 日本"#
        );
    }
}
