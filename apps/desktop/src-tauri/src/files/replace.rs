// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Writing a file without risking the one that's there. A full disk or an error halfway leaves the
// old file, and so does a crash, except in step 3.
//
// 1. The new contents go to a new file in the same folder, and onto the disk.
// 2. That file takes the old one's place, with its permissions.
// 3. Where that can't be done (the folder takes no new files, another program holds the file, it
//    has a second name or an owner we can't give), the old file is written over instead. By then
//    the new contents are safe in a file of their own, and if it fails the old ones are put back.
//    A crash in the middle of this leaves a damaged file, with the new contents whole beside it
//    (`.pdfoctopus-*.tmp`) or in `elsewhere`. The app doesn't look for them.

use std::fs::{File, Metadata, OpenOptions};
use std::io::{self, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

/// Why the file couldn't be written.
#[derive(Debug)]
pub struct ReplaceError {
    pub reason: io::Error,
    /// Only if the file on disk may be damaged: where the new contents are. Otherwise it is as
    /// it was.
    pub rescued: Option<PathBuf>,
}

impl From<io::Error> for ReplaceError {
    fn from(reason: io::Error) -> Self {
        Self {
            reason,
            rescued: None,
        }
    }
}

/// Makes `bytes` the contents of the file at `path`, which needn't exist yet. `elsewhere` is a
/// folder for the new contents while they're written, if the file's own folder takes no files.
pub fn replace(path: &Path, bytes: &[u8], elsewhere: &Path) -> Result<(), ReplaceError> {
    let path = &real_file(path)?;
    let old = match std::fs::metadata(path) {
        Ok(meta) if !meta.is_file() => {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "it isn't a file").into())
        }
        // Renaming would get round the file's own protection.
        Ok(meta) if meta.permissions().readonly() => {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "it's read-only").into())
        }
        Ok(meta) => {
            OpenOptions::new().write(true).open(path)?;
            Some(meta)
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => None,
        Err(err) => return Err(err.into()),
    };
    let folder = path.parent().unwrap_or(Path::new("."));
    let mut new = match (TempFile::write(folder, bytes, old.is_some()), &old) {
        (Ok(new), _) => new,
        (Err(err), None) => return Err(err.into()),
        (Err(_), Some(_)) => {
            let copy = TempFile::write(elsewhere, bytes, true)?;
            return write_over(path, bytes, copy);
        }
    };
    let Some(old) = old else {
        std::fs::rename(&new.path, path)?;
        new.moved();
        sync_folder(folder);
        return Ok(());
    };
    if swap(&mut new, path, &old).is_ok() {
        new.moved();
        sync_folder(folder);
        return Ok(());
    }
    if matches!(path.try_exists(), Ok(false)) {
        // Windows can fail with the old file already gone. The new one is then all there is.
        return match std::fs::rename(&new.path, path) {
            Ok(()) => {
                new.moved();
                Ok(())
            }
            Err(reason) => Err(ReplaceError {
                reason,
                rescued: Some(new.keep()),
            }),
        };
    }
    write_over(path, bytes, new)
}

/// The file `path` leads to, following links: a link stays one, and its file gets the contents.
fn real_file(path: &Path) -> io::Result<PathBuf> {
    let mut path = path.to_path_buf();
    // As many links in a row as Linux follows.
    for _ in 0..40 {
        let Ok(target) = std::fs::read_link(&path) else {
            return Ok(path);
        };
        path = path.parent().unwrap_or(Path::new("")).join(target);
    }
    Err(io::Error::other("its links lead round in a circle"))
}

/// Writes `bytes` over the file itself. `copy` has them too, and is on the disk. If it fails, the
/// old contents are put back; if even that fails, `copy` stays.
fn write_over(path: &Path, bytes: &[u8], copy: TempFile) -> Result<(), ReplaceError> {
    let mut file = OpenOptions::new().read(true).write(true).open(path)?;
    let mut old = Vec::new();
    file.read_to_end(&mut old)?;
    // The copy's name too, or a power cut could leave its contents with no file to find them by.
    if let Some(folder) = copy.path.parent() {
        sync_folder(folder);
    }
    let Err(reason) = overwrite(&mut file, bytes) else {
        return Ok(());
    };
    let restored = overwrite(&mut file, &old);
    Err(ReplaceError {
        reason,
        rescued: restored.is_err().then(|| copy.keep()),
    })
}

/// The file is shortened last, so putting the old contents back needs no more room than it has.
fn overwrite(file: &mut File, bytes: &[u8]) -> io::Result<()> {
    file.rewind()?;
    file.write_all(bytes)?;
    file.set_len(bytes.len() as u64)?;
    file.sync_all()
}

/// A new file that is deleted again unless it's moved or kept.
struct TempFile {
    path: PathBuf,
    file: Option<File>,
    delete: bool,
}

impl TempFile {
    /// `private` until it has the permissions of the file it replaces.
    fn write(folder: &Path, bytes: &[u8], private: bool) -> io::Result<Self> {
        static COUNT: AtomicU32 = AtomicU32::new(0);
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        if private {
            std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        }
        #[cfg(not(unix))]
        let _ = private;
        let (path, mut file) = loop {
            let count = COUNT.fetch_add(1, Ordering::Relaxed);
            let path = folder.join(format!(".pdfoctopus-{}-{count}.tmp", std::process::id()));
            match options.open(&path) {
                Ok(file) => break (path, file),
                // Left by a crash.
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {}
                Err(err) => return Err(err),
            }
        };
        let written = file.write_all(bytes).and_then(|()| file.sync_all());
        let temp = Self {
            path,
            file: Some(file),
            delete: true,
        };
        written.map(|()| temp)
    }

    fn moved(mut self) {
        self.delete = false;
    }

    fn keep(mut self) -> PathBuf {
        self.delete = false;
        self.path.clone()
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        // Closed first: Windows doesn't delete an open file.
        self.file = None;
        if self.delete {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

/// Puts the new file in the place of the one at `path`, with its owner, access lists and
/// permissions. An error if the owner can't be kept or the old file has another name (a hard
/// link), which would keep the old contents.
#[cfg(unix)]
fn swap(new: &mut TempFile, path: &Path, old: &Metadata) -> io::Result<()> {
    use std::os::unix::fs::{fchown, MetadataExt};
    let file = new.file.as_ref().ok_or(io::ErrorKind::NotFound)?;
    if old.nlink() > 1 {
        return Err(io::Error::other("it has another name"));
    }
    let meta = file.metadata()?;
    if (meta.uid(), meta.gid()) != (old.uid(), old.gid()) {
        fchown(file, Some(old.uid()), Some(old.gid()))?;
    }
    // Access lists are among these. Others may be the system's own and can't be set.
    for name in xattr::list(path).into_iter().flatten() {
        if let Ok(Some(value)) = xattr::get(path, &name) {
            let set = xattr::set(&new.path, &name, &value);
            if name == "system.posix_acl_access" {
                set?;
            }
        }
    }
    file.set_permissions(old.permissions())?;
    file.sync_all()?;
    std::fs::rename(&new.path, path)
}

/// `ReplaceFile` keeps the old file's access lists, attributes and creation date. It can leave a
/// file of its own behind if another program has the old one open, so that is ruled out first.
#[cfg(windows)]
fn swap(new: &mut TempFile, path: &Path, _: &Metadata) -> io::Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::{ReplaceFileW, DELETE, REPLACE_FILE_FLAGS};
    OpenOptions::new().access_mode(DELETE.0).open(path)?;
    // It doesn't take an open file either.
    new.file = None;
    let (old, new) = (HSTRING::from(path), HSTRING::from(new.path.as_path()));
    unsafe { ReplaceFileW(&old, &new, None, REPLACE_FILE_FLAGS(0), None, None) }
        .map_err(io::Error::from)
}

/// Puts the new name on the disk too. The file is saved either way.
fn sync_folder(folder: &Path) {
    #[cfg(unix)]
    if let Ok(folder) = File::open(folder) {
        let _ = folder.sync_all();
    }
    #[cfg(not(unix))]
    let _ = folder;
}

#[cfg(test)]
mod tests;
