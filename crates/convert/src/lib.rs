// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Conversion code shared by the desktop app and the web app's conversion server
// (services/convert), so a document converted on either comes out the same. Only the
// conversions themselves live here: how a job is started, limited, cancelled and reported is
// up to each side.

pub mod ooxml;
#[cfg(feature = "word")]
pub mod word;

/// The MuPDF binding `word` is built on, for callers' tests that open what it reads.
#[cfg(feature = "word")]
pub use mupdf;

/// The biggest input the desktop app accepts. The OOXML cleaning's limits are based on it
/// (`ooxml::LIMITS`); the server has a much lower limit of its own in front.
pub const MAX_INPUT_BYTES: usize = 512 * 1024 * 1024;

/// Decodes `encodeURIComponent`'s output (HTTP headers are ASCII, file names aren't), and the
/// percent-encoded part names of an OOXML package.
pub fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            // Exactly two hex digits: `from_str_radix` alone would also take a sign ("%+2").
            let hex = bytes.get(i + 1..i + 3)?;
            if !hex.iter().all(u8::is_ascii_hexdigit) {
                return None;
            }
            let hex = std::str::from_utf8(hex).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod tests {
    use super::percent_decode;

    #[test]
    fn percent_escapes_are_exactly_two_hex_digits() {
        assert_eq!(percent_decode("a%20b%C3%A9").as_deref(), Some("a bé"));
        assert_eq!(percent_decode("%2f").as_deref(), Some("/"));
        // A sign, a space or a missing digit isn't an escape.
        for bad in ["%+2", "%-2", "% 2", "%2", "%", "%g0", "%+41.bin"] {
            assert_eq!(percent_decode(bad), None, "{bad}");
        }
    }
}
