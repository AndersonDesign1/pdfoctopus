// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What is changed in a part, and writing the part with those start tags replaced.

use quick_xml::events::Event;
use quick_xml::Reader;

use super::encoding::{decode, encode};
use super::parts::{keywords, mentions, PartKind};
use super::tags::{attributes, local, position, value, Attr};
use super::{Cleaned, REMOVED_TARGET};

/// The part cleaned, or `None` if nothing in it needed to change.
pub(super) fn clean_part(
    kind: PartKind,
    data: &[u8],
    cleaned: &mut Cleaned,
) -> Result<Option<Vec<u8>>, String> {
    let (text, encoding) = decode(data).ok_or("not readable as UTF-8 or UTF-16 XML")?;
    if !mentions(text.as_bytes(), keywords(kind)) {
        return Ok(None);
    }
    let mut counts = Cleaned::default();
    let new = rewrite(&text, kind, &mut counts)?;
    drop(text);
    Ok(new.map(|new| {
        cleaned.external_links += counts.external_links;
        cleaned.refreshes += counts.refreshes;
        cleaned.automatic_updates += counts.automatic_updates;
        encode(new, encoding)
    }))
}

/// Goes through the XML and replaces the start tags an edit changes, copying everything
/// between them as it is. `None` if nothing changed.
pub(super) fn rewrite(
    text: &str,
    kind: PartKind,
    counts: &mut Cleaned,
) -> Result<Option<String>, String> {
    let mut reader = Reader::from_str(text);
    reader.config_mut().trim_text(false);
    let mut out = String::new();
    let mut copied = 0usize;
    loop {
        let start = position(&reader);
        let (tag, empty) = match reader.read_event().map_err(|err| err.to_string())? {
            Event::Eof => break,
            Event::Start(tag) => (tag, false),
            Event::Empty(tag) => (tag, true),
            _ => continue,
        };
        let name = tag.name();
        let element = local(name.as_ref());
        let wanted = match kind {
            PartKind::Relationships => element == "Relationship",
            PartKind::Xml => ELEMENTS.contains(&element),
        };
        if !wanted {
            continue;
        }
        let mut attrs = attributes(&tag)?;
        if !edit(kind, element, &mut attrs, counts) {
            continue;
        }
        let end = position(&reader);
        out.push_str(&text[copied..start]);
        out.push('<');
        out.push_str(name.as_ref());
        for attr in &attrs {
            out.push(' ');
            out.push_str(&attr.key);
            out.push_str("=\"");
            if attr.changed {
                // The values edits write need no escaping.
                out.push_str(&attr.value);
            } else {
                // A value that was in single quotes may hold a double quote.
                out.push_str(&attr.raw.replace('"', "&quot;"));
            }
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

/// Sets attribute `name` (whatever its prefix) to `new` where `wrong` says its decoded value
/// must change. Whether it did.
fn set(attrs: &mut [Attr], name: &str, wrong: impl Fn(&str) -> bool, new: &str) -> bool {
    let mut changed = false;
    for attr in attrs.iter_mut() {
        if local(&attr.key) == name && wrong(attr.value.trim()) {
            attr.value = new.to_string();
            attr.changed = true;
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
