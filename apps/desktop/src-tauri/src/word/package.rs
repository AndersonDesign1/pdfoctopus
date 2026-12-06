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

use std::io::{Cursor, Read, Write};

use zip::result::{ZipError, ZipResult};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use super::{WordFormat, MAX_OUTPUT_BYTES};

/// The fixed package. Fails if it isn't a readable ZIP with the format's text part.
pub fn tidy(package: &[u8], format: WordFormat) -> ZipResult<Vec<u8>> {
    let mut archive = ZipArchive::new(Cursor::new(package))?;
    let main = read_part(&mut archive, format.main_part())?;
    let mut writer = ZipWriter::new(Cursor::new(Vec::with_capacity(package.len())));
    let deflated = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    match format {
        WordFormat::Odt => {
            let mimetype = read_part(&mut archive, "mimetype")?;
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

/// A part, read in full (which checks it isn't cut short), up to `MAX_OUTPUT_BYTES`.
fn read_part(archive: &mut ZipArchive<Cursor<&[u8]>>, name: &str) -> ZipResult<Vec<u8>> {
    let mut data = Vec::new();
    archive
        .by_name(name)?
        .take(MAX_OUTPUT_BYTES as u64)
        .read_to_end(&mut data)?;
    Ok(data)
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
