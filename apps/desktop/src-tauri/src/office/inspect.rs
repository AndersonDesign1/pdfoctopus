// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Checking a file before Office is started.

use super::{OfficeApp, OfficeError};

/// Compound File (OLE2) files: the old binary formats, and Office's encrypted files.
const CFB_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const ZIP_MAGIC: [u8; 4] = *b"PK\x03\x04";

/// Formats that are ZIP files when they aren't encrypted.
fn zip_based(ext: &str) -> bool {
    matches!(
        ext,
        "docx"
            | "docm"
            | "xlsx"
            | "xlsm"
            | "xlsb"
            | "pptx"
            | "pptm"
            | "ppsx"
            | "odt"
            | "ods"
            | "odp"
    )
}

/// Whether a Compound File has a stream or storage called `name`: its directory entry (128
/// bytes, starting on a 128-byte boundary) begins with the name in UTF-16 and holds the
/// name's length in bytes, with its terminating zero, at offset 64.
fn has_cfb_entry(bytes: &[u8], name: &str) -> bool {
    let pattern: Vec<u8> = name
        .encode_utf16()
        .chain([0])
        .flat_map(u16::to_le_bytes)
        .collect();
    let Ok(length) = u16::try_from(pattern.len()) else {
        return false;
    };
    bytes
        .as_chunks::<128>()
        .0
        .iter()
        .any(|entry| entry.starts_with(&pattern) && entry[64..66] == length.to_le_bytes())
}

/// Checks the file before Office is started, for the problems that can be seen from its first
/// bytes: an empty or obviously broken file, and the ways Office stores password-protected
/// files (a Word, Excel or PowerPoint 2007+ file with an open password is a Compound File
/// with an `EncryptionInfo` stream instead of a ZIP; PowerPoint 97-2003 adds
/// `EncryptedSummary`). Other encrypted files are caught when Office refuses to open them.
pub fn inspect_input(app: OfficeApp, ext: &str, bytes: &[u8]) -> Result<(), OfficeError> {
    if bytes.is_empty() {
        return Err(OfficeError::Corrupt(app));
    }
    let compound = bytes.starts_with(&CFB_MAGIC);
    if compound
        && (has_cfb_entry(bytes, "EncryptionInfo") || has_cfb_entry(bytes, "EncryptedSummary"))
    {
        return Err(OfficeError::PasswordProtected(app));
    }
    if zip_based(ext) && !compound && !bytes.starts_with(&ZIP_MAGIC) {
        return Err(OfficeError::Corrupt(app));
    }
    Ok(())
}

#[cfg(test)]
mod tests;
