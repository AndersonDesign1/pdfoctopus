// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Cleaning the temporary copy of a Word, Excel or PowerPoint 2007+ file (an OOXML package: a
// ZIP of XML parts) before Office opens it, so that Office doesn't reach another file or the
// network while converting it. Only the copy in the conversion's own folder is changed; the
// user's file is never touched. Plain Rust, built and tested on every platform. Used by the
// desktop app before Microsoft Office opens a file, and by the conversion server
// (services/convert) before LibreOffice does.
//
// What is changed, and nothing else:
// - Relationships (`*.rels`) that point outside the package (`TargetMode="External"`): linked
//   pictures, linked OLE objects, attached templates, frames, subdocuments, links to other
//   workbooks, linked audio and video, mail merge data sources. Their target is replaced by
//   `REMOVED_TARGET`, a relative name that doesn't exist in the conversion's own folder, so
//   Office finds nothing to fetch. The relationship itself is kept, so every `r:id` still
//   resolves and Office has no reason to offer a repair. Hyperlinks are kept unchanged: Office
//   doesn't follow them while converting, and they stay links in the PDF.
// - Excel: data connections don't refresh on open or on a timer, the workbook's "refresh all
//   connections on open" is off, and pivot caches and query tables don't refresh on load.
//   Their saved data is used.
// - Linked objects set to update automatically (PowerPoint `p:link`, Word `w:objectLink` and
//   VML `o:OLEObject`, Excel `oleObject`, charts' `c:autoUpdate`) update only when asked, so
//   Office shows their saved picture.
//
// Which parts are checked doesn't depend on their names alone: every relationships part,
// every part named `.xml`, every part `[Content_Types].xml` says is XML, and every part an
// internal relationship points at (other than pictures, media and embedded objects). Each is
// first scanned as it's unpacked, without keeping it in memory; only a part that mentions one
// of the settings above is unpacked into memory (at most `max_part_bytes`) and parsed. Only
// the start tags that change are replaced: the rest of the part is copied as it was, and every
// other part is copied byte for byte (still compressed). Sizes are checked before anything is
// unpacked, and unpacking stops at the limits, so a ZIP bomb fails instead of filling memory.
// Attribute values are compared with their character and entity references decoded.
//
// Here: going through the package and its limits. `parts.rs` says which parts are checked,
// `edits.rs` what changes in them; `tags.rs` and `encoding.rs` read the XML for both.

mod edits;
mod encoding;
mod parts;
mod tags;
#[cfg(test)]
mod tests;

use std::collections::HashSet;
use std::io::{Cursor, ErrorKind, Read, Seek, Write};

use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use edits::clean_part;
use parts::{internal_targets, keywords, mentions, part_kind, ContentTypes};

/// What an external relationship's target becomes: a relative name, resolved next to the copy
/// in the conversion's own temporary folder, where no such file exists. Never a network path.
pub const REMOVED_TARGET: &str = "pdfoctopus-removed-link";

/// The OOXML formats (ZIP packages) by extension. `.xlsb` is one too, but its workbook,
/// connections and pivot caches are binary parts: only its relationships are cleaned.
const OOXML_EXTENSIONS: &[&str] = &[
    "docx", "docm", "dotx", "dotm", "xlsx", "xlsm", "xltx", "xltm", "xlsb", "xlam", "pptx", "pptm",
    "potx", "potm", "ppsx", "ppsm", "ppam",
];

const MB: u64 = 1024 * 1024;

/// How much a package may hold.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// Parts (ZIP entries) in the package.
    pub max_entries: usize,
    /// The unpacked size of all parts together, as the package declares it, and of what is
    /// actually unpacked to be checked.
    pub max_total_bytes: u64,
    /// The unpacked size of one part that has to be held in memory to be cleaned (or read:
    /// relationships and `[Content_Types].xml`).
    pub max_part_bytes: u64,
}

/// The limits used for conversions: generous for real documents (a large workbook has a few
/// thousand parts; the parts that hold links or refresh settings are small), far below what a
/// ZIP bomb unpacks to, and a bounded amount of memory.
pub const LIMITS: Limits = Limits {
    max_entries: 20_000,
    max_total_bytes: 4 * crate::MAX_INPUT_BYTES as u64,
    max_part_bytes: 64 * MB,
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SanitizeError {
    /// Not a ZIP file that can be read, or a part that can't be unpacked or read as XML.
    Malformed(String),
    TooManyParts(usize),
    /// Unpacks to more than the limit.
    TooLarge,
    /// A part that has to be cleaned is bigger than `max_part_bytes`.
    PartTooLarge {
        part: String,
        limit: u64,
    },
    /// The conversion was cancelled or ran out of time.
    Stopped,
}

impl SanitizeError {
    /// The reason, for the user (it follows "couldn't be checked for links").
    pub fn detail(&self) -> String {
        match self {
            SanitizeError::Malformed(detail) => format!("It may be damaged ({detail})"),
            SanitizeError::TooManyParts(limit) => format!("It holds more than {limit} parts"),
            SanitizeError::TooLarge => "It unpacks to more data than PDFoctopus allows".to_string(),
            SanitizeError::PartTooLarge { part, limit } => format!(
                "Its part {part} has links or refresh settings and is bigger than {} MB",
                limit / MB
            ),
            SanitizeError::Stopped => "The conversion was stopped".to_string(),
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

/// Whether the file is to be cleaned as an OOXML package: a ZIP file that has one of the
/// OOXML extensions or, whatever its extension, a `[Content_Types].xml` (Office goes by the
/// content, so a `.docx` renamed `.doc` is still opened as one). A ZIP whose directory can't
/// be read counts too, so the cleaning refuses it rather than Office opening it uncleaned.
/// An encrypted OOXML file is a Compound File instead; those are refused before this, in
/// `inspect_input`. OpenDocument files are ZIPs without `[Content_Types].xml`.
pub fn is_ooxml(ext: &str, bytes: &[u8]) -> bool {
    if !bytes.starts_with(b"PK\x03\x04") {
        return false;
    }
    if OOXML_EXTENSIONS
        .iter()
        .any(|known| known.eq_ignore_ascii_case(ext))
    {
        return true;
    }
    match ZipArchive::new(Cursor::new(bytes)) {
        Ok(archive) => archive
            .file_names()
            .any(|name| name.is_ok_and(|name| name.eq_ignore_ascii_case("[Content_Types].xml"))),
        Err(_) => true,
    }
}

/// Writes a cleaned copy of the package `bytes` to `out`. `stop` is asked between parts and
/// while unpacking; when it says so, the cleaning ends with `Stopped`.
pub fn sanitize<W: Write + Seek>(
    bytes: &[u8],
    out: W,
    limits: &Limits,
    stop: &dyn Fn() -> bool,
) -> Result<(W, Cleaned), SanitizeError> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))?;
    let count = archive.len();
    if count > limits.max_entries {
        return Err(SanitizeError::TooManyParts(limits.max_entries));
    }
    let mut declared: u64 = 0;
    let mut names = Vec::with_capacity(count);
    let mut dirs = Vec::with_capacity(count);
    for index in 0..count {
        let entry = archive.by_index_raw(index)?;
        declared = declared.saturating_add(entry.size());
        names.push(entry.name()?.into_owned());
        dirs.push(entry.is_dir());
    }
    if declared > limits.max_total_bytes {
        return Err(SanitizeError::TooLarge);
    }

    // What the package says about its parts: their content types, and which parts its
    // relationships point at.
    let mut content_types = ContentTypes::default();
    let mut targets = HashSet::new();
    for index in 0..count {
        let lower = names[index].to_ascii_lowercase();
        if dirs[index] {
            continue;
        }
        if lower == "[content_types].xml" {
            let data = read_part(&mut archive, index, &names[index], limits)?;
            content_types = ContentTypes::parse(&data).map_err(|detail| {
                SanitizeError::Malformed(format!("{}: {detail}", names[index]))
            })?;
        } else if lower.ends_with(".rels") {
            let data = read_part(&mut archive, index, &names[index], limits)?;
            internal_targets(&names[index], &data, &mut targets).map_err(|detail| {
                SanitizeError::Malformed(format!("{}: {detail}", names[index]))
            })?;
        }
        if stop() {
            return Err(SanitizeError::Stopped);
        }
    }

    let mut cleaned = Cleaned::default();
    let mut unpacked: u64 = 0;
    let mut writer = ZipWriter::new(out);
    for index in 0..count {
        if stop() {
            return Err(SanitizeError::Stopped);
        }
        let name = &names[index];
        let kind = if dirs[index] {
            None
        } else {
            part_kind(name, &content_types, &targets)
        };
        let mut rewritten = None;
        if let Some(kind) = kind {
            let mentions = {
                let mut entry = archive.by_index(index)?;
                scan(&mut entry, keywords(kind), &mut unpacked, limits, stop)?
            };
            if mentions {
                let data = read_part(&mut archive, index, name, limits)?;
                if let Some(new) = clean_part(kind, &data, &mut cleaned)
                    .map_err(|detail| SanitizeError::Malformed(format!("{name}: {detail}")))?
                {
                    rewritten = Some(new);
                }
            }
        }
        match rewritten {
            Some(data) => {
                let modified = archive.by_index_raw(index)?.last_modified();
                let mut options = SimpleFileOptions::default()
                    .compression_method(CompressionMethod::Deflated)
                    .large_file(data.len() as u64 >= u64::from(u32::MAX));
                if let Some(modified) = modified {
                    options = options.last_modified_time(modified);
                }
                writer.start_file(name.as_str(), options)?;
                writer.write_all(&data)?;
                cleaned.parts_rewritten += 1;
            }
            None => writer.raw_copy_file(archive.by_index_raw(index)?)?,
        }
    }
    Ok((writer.finish()?, cleaned))
}

/// A part unpacked into memory, at most `max_part_bytes` of it. Reading to the end also
/// checks its CRC.
fn read_part<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    index: usize,
    name: &str,
    limits: &Limits,
) -> Result<Vec<u8>, SanitizeError> {
    let mut entry = archive.by_index(index)?;
    let mut data = Vec::new();
    (&mut entry)
        .take(limits.max_part_bytes.saturating_add(1))
        .read_to_end(&mut data)?;
    if data.len() as u64 > limits.max_part_bytes {
        return Err(SanitizeError::PartTooLarge {
            part: name.to_string(),
            limit: limits.max_part_bytes,
        });
    }
    Ok(data)
}

/// Unpacks a part without keeping it, and says whether it mentions one of `words` (or may be
/// UTF-16, which a byte scan can't read). Counts what it unpacks against the total limit.
fn scan(
    reader: &mut impl Read,
    words: &[&str],
    unpacked: &mut u64,
    limits: &Limits,
    stop: &dyn Fn() -> bool,
) -> Result<bool, SanitizeError> {
    const CHUNK: usize = 256 * 1024;
    // Carried from one chunk to the next, so a word split between them is still found.
    const KEEP: usize = 128;
    let mut buffer: Vec<u8> = Vec::with_capacity(CHUNK + KEEP);
    let mut first = true;
    loop {
        let kept = buffer.len();
        buffer.resize(kept + CHUNK, 0);
        let read = loop {
            match reader.read(&mut buffer[kept..]) {
                Ok(read) => break read,
                Err(err) if err.kind() == ErrorKind::Interrupted => {}
                Err(err) => return Err(err.into()),
            }
        };
        buffer.truncate(kept + read);
        if read == 0 {
            return Ok(false);
        }
        *unpacked += read as u64;
        if *unpacked > limits.max_total_bytes {
            return Err(SanitizeError::TooLarge);
        }
        if stop() {
            return Err(SanitizeError::Stopped);
        }
        // XML never holds a NUL byte unless it's UTF-16 (with or without a BOM).
        let utf16 = first && (buffer.starts_with(b"\xFF\xFE") || buffer.starts_with(b"\xFE\xFF"));
        if utf16 || buffer[kept..].contains(&0) || mentions(&buffer, words) {
            return Ok(true);
        }
        first = false;
        if buffer.len() > KEEP {
            buffer.drain(..buffer.len() - KEEP);
        }
    }
}
