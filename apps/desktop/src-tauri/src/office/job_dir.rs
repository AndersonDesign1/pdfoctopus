// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Each conversion's own temporary folder, and the names of the files in it.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Each conversion's temporary folder is named with this, the app's process id, and a
/// unique suffix.
const DIR_PREFIX: &str = "pdfoctopus-office-";

/// A file name Office can save under on Windows, from the name the user's file had (so the PDF
/// Office makes carries it where it uses the file name): no folders, no characters Windows
/// refuses, no reserved device name, at most 80 characters, and never empty.
pub fn safe_stem(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let stem = match base.rfind('.') {
        Some(dot) if dot > 0 => &base[..dot],
        _ => base,
    };
    let cleaned: String = stem
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .take(80)
        .collect();
    let cleaned = cleaned.trim().trim_end_matches(['.', ' ']).to_string();
    if cleaned.is_empty() {
        return "document".to_string();
    }
    let device = cleaned.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((device.starts_with("COM") || device.starts_with("LPT"))
            && device.len() == 4
            && device.as_bytes()[3].is_ascii_digit());
    if reserved {
        format!("_{cleaned}")
    } else {
        cleaned
    }
}

static DIR_COUNTER: AtomicU64 = AtomicU64::new(0);

/// A conversion's own folder under the temporary folder, deleted (with everything in it)
/// when dropped.
pub struct JobDir {
    path: PathBuf,
}

impl JobDir {
    pub fn create(base: &Path) -> io::Result<Self> {
        Self::create_named(base, DIR_PREFIX)
    }

    /// A folder named `prefix`, the app's process id and a unique suffix (`remove_stale_dirs_named`
    /// finds those another run left behind).
    pub fn create_named(base: &Path, prefix: &str) -> io::Result<Self> {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |time| time.as_nanos());
        let count = DIR_COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = base.join(format!("{prefix}{}-{nanos:x}-{count}", std::process::id()));
        // Fails if it exists: the folder is always a new, empty one.
        std::fs::create_dir(&path)?;
        Ok(Self { path })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn file(&self, stem: &str, ext: &str) -> PathBuf {
        self.path.join(format!("{stem}.{ext}"))
    }
}

impl Drop for JobDir {
    fn drop(&mut self) {
        // Office can hold the files for a moment after it has closed them.
        for _ in 0..10 {
            match std::fs::remove_dir_all(&self.path) {
                Ok(()) => return,
                Err(err) if err.kind() == io::ErrorKind::NotFound => return,
                Err(_) => std::thread::sleep(Duration::from_millis(200)),
            }
        }
    }
}

/// Deletes the folders conversions left in `base` when the app was closed or crashed during
/// one: only folders named by `JobDir`, not this process's own, and only once they're older
/// than `older_than` (another copy of the app may be converting).
pub fn remove_stale_dirs(base: &Path, older_than: Duration) {
    remove_stale_dirs_named(base, DIR_PREFIX, older_than);
}

/// `remove_stale_dirs` for the folders `JobDir::create_named` made with `prefix`.
pub fn remove_stale_dirs_named(base: &Path, prefix: &str, older_than: Duration) {
    let Ok(entries) = std::fs::read_dir(base) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(rest) = name.to_str().and_then(|name| name.strip_prefix(prefix)) else {
            continue;
        };
        if rest
            .split('-')
            .next()
            .and_then(|pid| pid.parse::<u32>().ok())
            == Some(std::process::id())
        {
            continue;
        }
        // A folder, not a link to one (`file_type` doesn't follow links).
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let old = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age >= older_than);
        if old {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

#[cfg(test)]
pub(super) mod tests;
