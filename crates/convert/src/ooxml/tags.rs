// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reading a part's start tags and their attributes.

use quick_xml::escape::unescape;
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;

/// One attribute of a start tag.
#[derive(Debug)]
pub(super) struct Attr {
    /// Its name as written.
    pub(super) key: String,
    /// Its value as written (still escaped).
    pub(super) raw: String,
    /// Its value with character and entity references decoded, for comparing.
    pub(super) value: String,
    /// Set by an edit: `value` is to be written instead of `raw`.
    pub(super) changed: bool,
}

/// The attributes of a start tag, with their values decoded.
pub(super) fn attributes(tag: &BytesStart<'_>) -> Result<Vec<Attr>, String> {
    let mut attrs = Vec::new();
    for attr in tag.attributes() {
        let attr = attr.map_err(|err| err.to_string())?;
        let raw = attr.value.into_owned();
        let value = unescape(&raw).map_err(|err| err.to_string())?.into_owned();
        attrs.push(Attr {
            key: attr.key.as_ref().to_string(),
            raw,
            value,
            changed: false,
        });
    }
    Ok(attrs)
}

/// Calls `visit` with the local name and attributes of every start tag.
pub(super) fn for_each_tag(text: &str, mut visit: impl FnMut(&str, &[Attr])) -> Result<(), String> {
    let mut reader = Reader::from_str(text);
    loop {
        match reader.read_event().map_err(|err| err.to_string())? {
            Event::Eof => return Ok(()),
            Event::Start(tag) | Event::Empty(tag) => {
                let attrs = attributes(&tag)?;
                visit(local(tag.name().as_ref()), &attrs);
            }
            _ => {}
        }
    }
}

pub(super) fn position(reader: &Reader<&[u8]>) -> usize {
    usize::try_from(reader.buffer_position()).unwrap_or(usize::MAX)
}

/// The part of a name after its prefix.
pub(super) fn local(name: &str) -> &str {
    name.rsplit(':').next().unwrap_or(name)
}

/// The decoded value of attribute `name` (whatever its prefix).
pub(super) fn value<'a>(attrs: &'a [Attr], name: &str) -> Option<&'a str> {
    attrs
        .iter()
        .find(|attr| local(&attr.key) == name)
        .map(|attr| attr.value.as_str())
}
