// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

/// A minimal Compound File: the header sector, then one directory sector naming `streams`.
fn compound_file(streams: &[&str]) -> Vec<u8> {
    let mut bytes = CFB_MAGIC.to_vec();
    bytes.resize(512, 0);
    for name in ["Root Entry"].iter().chain(streams) {
        let mut entry: Vec<u8> = name.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let length = u16::try_from(entry.len() + 2).unwrap();
        entry.resize(64, 0);
        entry.extend(length.to_le_bytes());
        entry.resize(128, 0);
        bytes.extend(entry);
    }
    bytes
}

#[test]
fn password_protected_and_broken_files_are_seen_before_office_starts() {
    use OfficeApp::*;
    let encrypted = compound_file(&["EncryptionInfo", "EncryptedPackage"]);
    assert_eq!(
        inspect_input(Word, "docx", &encrypted),
        Err(OfficeError::PasswordProtected(Word))
    );
    assert_eq!(
        inspect_input(Excel, "xlsx", &encrypted),
        Err(OfficeError::PasswordProtected(Excel))
    );
    assert_eq!(
        inspect_input(PowerPoint, "ppt", &compound_file(&["EncryptedSummary"])),
        Err(OfficeError::PasswordProtected(PowerPoint))
    );
    // An ordinary old-style file.
    assert_eq!(
        inspect_input(Word, "doc", &compound_file(&["WordDocument", "1Table"])),
        Ok(())
    );
    // The name somewhere other than a directory entry (in the text, say) doesn't count.
    let mut text = compound_file(&["WordDocument"]);
    text.extend([0; 3]);
    text.extend("EncryptionInfo".encode_utf16().flat_map(u16::to_le_bytes));
    assert_eq!(inspect_input(Word, "doc", &text), Ok(()));
    // A ZIP-based file that isn't a ZIP, or is empty.
    assert_eq!(
        inspect_input(Word, "docx", b"<html>not a document</html>"),
        Err(OfficeError::Corrupt(Word))
    );
    assert_eq!(
        inspect_input(Excel, "xls", b""),
        Err(OfficeError::Corrupt(Excel))
    );
    assert_eq!(inspect_input(Word, "docx", b"PK\x03\x04rest"), Ok(()));
    // RTF and old formats are left to Office (Word opens an RTF saved as .doc).
    assert_eq!(inspect_input(Word, "doc", b"{\\rtf1 hello}"), Ok(()));
    assert_eq!(inspect_input(Word, "rtf", b"{\\rtf1 hello}"), Ok(()));
}
