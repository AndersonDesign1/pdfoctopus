// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A part's text, read and written in the encoding it has.

use std::borrow::Cow;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum TextEncoding {
    Utf8,
    Utf8Bom,
    Utf16Le,
    Utf16Be,
    Utf16LeNoBom,
    Utf16BeNoBom,
}

/// A part's text. XML parts are UTF-8 or UTF-16, the latter normally with a byte order mark;
/// without one, the NUL bytes of its first characters say which byte order it has.
pub(super) fn decode(data: &[u8]) -> Option<(Cow<'_, str>, TextEncoding)> {
    fn utf16(rest: &[u8], from: fn([u8; 2]) -> u16) -> Option<Cow<'static, str>> {
        if !rest.len().is_multiple_of(2) {
            return None;
        }
        let units: Vec<u16> = rest
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&pair| from(pair))
            .collect();
        String::from_utf16(&units).ok().map(Cow::Owned)
    }
    if let Some(rest) = data.strip_prefix(b"\xEF\xBB\xBF") {
        let text = std::str::from_utf8(rest).ok()?;
        Some((Cow::Borrowed(text), TextEncoding::Utf8Bom))
    } else if let Some(rest) = data.strip_prefix(b"\xFF\xFE") {
        Some((utf16(rest, u16::from_le_bytes)?, TextEncoding::Utf16Le))
    } else if let Some(rest) = data.strip_prefix(b"\xFE\xFF") {
        Some((utf16(rest, u16::from_be_bytes)?, TextEncoding::Utf16Be))
    } else if data.len() >= 2 && data[1] == 0 {
        Some((utf16(data, u16::from_le_bytes)?, TextEncoding::Utf16LeNoBom))
    } else if data.len() >= 2 && data[0] == 0 {
        Some((utf16(data, u16::from_be_bytes)?, TextEncoding::Utf16BeNoBom))
    } else {
        let text = std::str::from_utf8(data).ok()?;
        Some((Cow::Borrowed(text), TextEncoding::Utf8))
    }
}

pub(super) fn encode(text: String, encoding: TextEncoding) -> Vec<u8> {
    let utf16 = |bom: &[u8], to: fn(u16) -> [u8; 2]| -> Vec<u8> {
        bom.iter()
            .copied()
            .chain(text.encode_utf16().flat_map(to))
            .collect()
    };
    match encoding {
        TextEncoding::Utf8 => text.into_bytes(),
        TextEncoding::Utf8Bom => [b"\xEF\xBB\xBF".as_slice(), text.as_bytes()].concat(),
        TextEncoding::Utf16Le => utf16(&[0xFF, 0xFE], u16::to_le_bytes),
        TextEncoding::Utf16Be => utf16(&[0xFE, 0xFF], u16::to_be_bytes),
        TextEncoding::Utf16LeNoBom => utf16(&[], u16::to_le_bytes),
        TextEncoding::Utf16BeNoBom => utf16(&[], u16::to_be_bytes),
    }
}
