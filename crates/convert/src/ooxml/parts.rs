// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Which parts of a package are checked: by name, content type and the relationships that point
// at them.

use std::collections::{HashMap, HashSet};

use super::encoding::decode;
use super::tags::{for_each_tag, value};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum PartKind {
    Relationships,
    Xml,
}

/// Which parts are checked, and how.
pub(super) fn part_kind(
    name: &str,
    types: &ContentTypes,
    targets: &HashSet<String>,
) -> Option<PartKind> {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".rels") {
        Some(PartKind::Relationships)
    } else if lower.ends_with(".xml") || targets.contains(&lower) || types.is_xml(&lower) {
        Some(PartKind::Xml)
    } else {
        None
    }
}

/// Words one of the edits needs to see in a part; parts without any are copied unchanged
/// without being parsed.
pub(super) fn keywords(kind: PartKind) -> &'static [&'static str] {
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

/// Whether `bytes` holds one of `words` where it may be an attribute name (followed by `=`)
/// or an element name (after `<` or a prefix's `:`). Where `bytes` ends too soon to tell, it
/// counts.
pub(super) fn mentions(bytes: &[u8], words: &[&str]) -> bool {
    let mut first = [false; 256];
    for word in words {
        first[usize::from(word.as_bytes()[0])] = true;
    }
    (0..bytes.len()).any(|at| {
        first[usize::from(bytes[at])]
            && words.iter().any(|word| {
                if !bytes[at..].starts_with(word.as_bytes()) {
                    return false;
                }
                let after = bytes[at + word.len()..]
                    .iter()
                    .position(|byte| !byte.is_ascii_whitespace());
                let before = at.checked_sub(1).map(|before| bytes[before]);
                match (before, after) {
                    (None, _) | (_, None) => true,
                    (Some(before), Some(after)) => {
                        bytes[at + word.len() + after] == b'=' || before == b'<' || before == b':'
                    }
                }
            })
    })
}

/// `[Content_Types].xml`: the content type of each extension, and of particular parts.
#[derive(Default)]
pub(super) struct ContentTypes {
    defaults: HashMap<String, String>,
    overrides: HashMap<String, String>,
}

impl ContentTypes {
    pub(super) fn parse(data: &[u8]) -> Result<Self, String> {
        let (text, _) = decode(data).ok_or("not readable as UTF-8 or UTF-16 XML")?;
        let mut types = ContentTypes::default();
        for_each_tag(&text, |name, attrs| {
            let get = |key: &str| value(attrs, key).map(str::to_string);
            match name {
                "Default" => {
                    if let (Some(ext), Some(kind)) = (get("Extension"), get("ContentType")) {
                        types.defaults.insert(ext.to_ascii_lowercase(), kind);
                    }
                }
                "Override" => {
                    if let (Some(part), Some(kind)) = (get("PartName"), get("ContentType")) {
                        // Part names are URIs: percent-encoded.
                        let part = crate::percent_decode(&part).unwrap_or(part);
                        let part = part_name(part.trim_start_matches('/'));
                        types.overrides.insert(part, kind);
                    }
                }
                _ => {}
            }
        })?;
        Ok(types)
    }

    /// Whether the part (a lower-case name) is XML, by its override or its extension.
    fn is_xml(&self, part: &str) -> bool {
        let kind = self.overrides.get(part).or_else(|| {
            let ext = part.rsplit_once('.').map_or("", |(_, ext)| ext);
            self.defaults.get(ext)
        });
        kind.is_some_and(|kind| {
            let kind = kind.trim().to_ascii_lowercase();
            let kind = kind.split(';').next().unwrap_or("").trim_end();
            kind.ends_with("xml")
        })
    }
}

/// Relationship types that point at pictures, media, fonts or binary objects: parts that
/// aren't XML and are only checked if their name or content type says XML.
const BINARY_TYPES: &[&str] = &[
    "/image",
    "/media",
    "/audio",
    "/video",
    "/oleObject",
    "/package",
    "/vbaProject",
    "/font",
    "/printerSettings",
    "/activeXControlBinary",
    "/thumbnail",
];

/// Adds the parts the internal relationships in `rels` (the part named `rels_name`) point at.
pub(super) fn internal_targets(
    rels_name: &str,
    data: &[u8],
    targets: &mut HashSet<String>,
) -> Result<(), String> {
    let (text, _) = decode(data).ok_or("not readable as UTF-8 or UTF-16 XML")?;
    // "word/_rels/document.xml.rels" is about "word/document.xml": targets are relative to
    // "word/". The package's own "_rels/.rels" is relative to the root.
    let lower = rels_name.replace('\\', "/");
    let base = match lower.rfind("_rels/") {
        Some(at) => &lower[..at],
        None => "",
    };
    for_each_tag(&text, |name, attrs| {
        if name != "Relationship" {
            return;
        }
        let external = value(attrs, "TargetMode").is_some_and(|mode| mode.trim() != "Internal");
        let binary = value(attrs, "Type").is_some_and(|kind| {
            let kind = kind.trim();
            BINARY_TYPES.iter().any(|binary| kind.ends_with(binary))
        });
        if external || binary {
            return;
        }
        if let Some(target) = value(attrs, "Target") {
            let target = target.trim();
            let target = target.split('#').next().unwrap_or(target);
            let target = crate::percent_decode(target).unwrap_or_else(|| target.to_string());
            let path = match target.strip_prefix('/') {
                Some(absolute) => absolute.to_string(),
                None => format!("{base}{target}"),
            };
            targets.insert(part_name(&path));
        }
    })
}

/// A part name as the ZIP holds it, lower case (OPC part names ignore case), with `.` and
/// `..` resolved.
fn part_name(path: &str) -> String {
    let mut segments: Vec<&str> = Vec::new();
    for segment in path.split(['/', '\\']) {
        match segment {
            "" | "." => {}
            ".." => {
                segments.pop();
            }
            segment => segments.push(segment),
        }
    }
    segments.join("/").to_ascii_lowercase()
}
