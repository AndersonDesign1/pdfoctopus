// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The list of recent files itself, without the disk or the app: what goes in, in which order,
// and what falls out.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{same_path, FileRecord};

/// How many files are kept besides the pinned ones.
pub const MOST_UNPINNED: usize = 20;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecentFile {
    #[serde(flatten)]
    pub file: FileRecord,
    /// When it was last opened here, in milliseconds since 1970.
    pub opened: u64,
    pub pinned: bool,
}

/// The newest first.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct RecentList {
    /// Whether the user wants a list at all.
    pub enabled: bool,
    pub files: Vec<RecentFile>,
}

impl Default for RecentList {
    fn default() -> Self {
        Self {
            enabled: true,
            files: Vec::new(),
        }
    }
}

impl RecentList {
    /// Reads a stored list. Whatever isn't as expected is left out, so a damaged file costs
    /// entries, never the app's start.
    pub fn parse(text: &str) -> Self {
        let stored: Value = serde_json::from_str(text).unwrap_or_default();
        let mut list = Self {
            enabled: stored["enabled"].as_bool().unwrap_or(true),
            files: Vec::new(),
        };
        if list.enabled {
            for entry in stored["files"].as_array().into_iter().flatten() {
                if let Ok(file) = RecentFile::deserialize(entry) {
                    if list.find(&file.file.path).is_none() {
                        list.files.push(file);
                    }
                }
            }
            list.trim();
        }
        list
    }

    pub fn find(&self, path: &str) -> Option<&RecentFile> {
        self.files
            .iter()
            .find(|recent| same_path(&recent.file.path, path))
    }

    /// Puts a file opened (or saved) at `now` first. It stays pinned if it was.
    pub fn note(&mut self, file: FileRecord, now: u64) {
        if !self.enabled {
            return;
        }
        let pinned = self.find(&file.path).is_some_and(|known| known.pinned);
        self.remove(&file.path);
        self.files.insert(
            0,
            RecentFile {
                file,
                opened: now,
                pinned,
            },
        );
        self.trim();
    }

    /// Whether there is such a file.
    pub fn pin(&mut self, path: &str, pinned: bool) -> bool {
        let found = self
            .files
            .iter_mut()
            .find(|recent| same_path(&recent.file.path, path))
            .map(|recent| recent.pinned = pinned);
        self.trim();
        found.is_some()
    }

    pub fn remove(&mut self, path: &str) {
        self.files
            .retain(|recent| !same_path(&recent.file.path, path));
    }

    /// Turning the list off also empties it.
    pub fn set_enabled(&mut self, enabled: bool) {
        self.enabled = enabled;
        if !enabled {
            self.files.clear();
        }
    }

    fn trim(&mut self) {
        let mut unpinned = 0;
        self.files.retain(|recent| {
            unpinned += usize::from(!recent.pinned);
            recent.pinned || unpinned <= MOST_UNPINNED
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(path: &str) -> FileRecord {
        FileRecord {
            path: path.to_string(),
            name: path.rsplit('/').next().unwrap().to_string(),
            size: 10,
            modified: 5,
        }
    }

    fn paths(list: &RecentList) -> Vec<&str> {
        list.files
            .iter()
            .map(|recent| recent.file.path.as_str())
            .collect()
    }

    #[test]
    fn the_file_opened_last_comes_first_and_is_there_once() {
        let mut list = RecentList::default();
        list.note(file("/a.pdf"), 1);
        list.note(file("/b.pdf"), 2);
        list.note(
            FileRecord {
                size: 99,
                ..file("/a.pdf")
            },
            3,
        );
        assert_eq!(paths(&list), ["/a.pdf", "/b.pdf"]);
        assert_eq!(list.files[0].opened, 3);
        assert_eq!(list.files[0].file.size, 99);
        list.note(file("/A.PDF"), 4);
        assert_eq!(list.files.len(), if cfg!(windows) { 2 } else { 3 });
    }

    #[test]
    fn old_files_fall_out_and_pinned_ones_stay() {
        let mut list = RecentList::default();
        list.note(file("/pinned.pdf"), 0);
        assert!(list.pin("/pinned.pdf", true));
        for n in 1..=25 {
            list.note(file(&format!("/{n}.pdf")), n);
        }
        assert_eq!(list.files.len(), MOST_UNPINNED + 1);
        assert_eq!(list.files[0].file.path, "/25.pdf");
        assert!(list.find("/6.pdf").is_some());
        assert!(list.find("/5.pdf").is_none());
        // Opening it again keeps the pin; unpinning the oldest lets it go.
        list.note(file("/6.pdf"), 30);
        list.note(file("/pinned.pdf"), 31);
        assert!(list.files[0].pinned);
        assert!(list.pin("/pinned.pdf", false));
        assert_eq!(list.files.len(), MOST_UNPINNED);
        assert!(!list.pin("/no-such.pdf", true));
    }

    #[test]
    fn off_forgets_everything_and_notes_nothing() {
        let mut list = RecentList::default();
        list.note(file("/a.pdf"), 1);
        list.pin("/a.pdf", true);
        list.set_enabled(false);
        list.note(file("/b.pdf"), 2);
        assert_eq!(list.files.len(), 0);
        let mut list = RecentList::parse(&serde_json::to_string(&list).unwrap());
        assert!(!list.enabled);
        list.set_enabled(true);
        list.note(file("/b.pdf"), 3);
        assert_eq!(paths(&list), ["/b.pdf"]);
    }

    #[test]
    fn a_list_is_read_back_as_it_was() {
        let mut list = RecentList::default();
        list.note(file("/a.pdf"), 1);
        list.note(file("/b.pdf"), 2);
        list.pin("/a.pdf", true);
        let text = serde_json::to_string(&list).unwrap();
        assert_eq!(RecentList::parse(&text), list);
    }

    #[test]
    fn a_damaged_list_costs_only_its_damaged_parts() {
        for text in ["", "{", "null", "[]", "42", r#"{"files": 3}"#] {
            assert_eq!(RecentList::parse(text), RecentList::default(), "{text}");
        }
        let text = r#"{"enabled": "yes", "files": [
            {"path": "/a.pdf", "name": "a.pdf", "size": 1, "modified": 1, "opened": 1, "pinned": false},
            {"path": "/b.pdf"},
            "nonsense",
            {"path": "/a.pdf", "name": "a.pdf", "size": 1, "modified": 1, "opened": 1, "pinned": true}
        ]}"#;
        let list = RecentList::parse(text);
        assert!(list.enabled);
        assert_eq!(paths(&list), ["/a.pdf"]);
    }
}
