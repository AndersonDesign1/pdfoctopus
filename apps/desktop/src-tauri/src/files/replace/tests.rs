// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

/// A folder for one test, with one inside it for the "elsewhere" copies.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Self {
        let id = std::process::id();
        let dir = std::env::temp_dir().join(format!("pdfoctopus-test-replace-{id}-{name}"));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("elsewhere")).unwrap();
        Self(dir)
    }

    fn file(&self, name: &str, contents: &[u8]) -> PathBuf {
        let path = self.0.join(name);
        std::fs::write(&path, contents).unwrap();
        path
    }

    fn save(&self, path: &Path, bytes: &[u8]) -> Result<(), ReplaceError> {
        replace(path, bytes, &self.0.join("elsewhere"))
    }

    /// Everything in the folder, so a file left over shows.
    fn names(&self) -> Vec<String> {
        let list = |dir: &Path| -> Vec<String> {
            let names = std::fs::read_dir(dir).unwrap();
            names
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect()
        };
        let mut names = list(&self.0);
        names.retain(|name| name != "elsewhere");
        names.extend(list(&self.0.join("elsewhere")));
        names.sort();
        names
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn a_file_gets_the_new_contents_and_nothing_is_left_over() {
    let dir = Scratch::new("contents");
    let path = dir.file("a.pdf", b"the old and longer contents");
    dir.save(&path, b"new").unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"new");
    dir.save(&path, b"longer than before").unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"longer than before");
    // One that isn't there yet.
    dir.save(&dir.0.join("b.pdf"), b"b").unwrap();
    assert_eq!(std::fs::read(dir.0.join("b.pdf")).unwrap(), b"b");
    assert_eq!(dir.names(), ["a.pdf", "b.pdf"]);
}

#[test]
fn a_read_only_file_is_left_alone() {
    let dir = Scratch::new("read-only");
    let path = dir.file("a.pdf", b"old");
    let writable = std::fs::metadata(&path).unwrap().permissions();
    let mut permissions = writable.clone();
    permissions.set_readonly(true);
    std::fs::set_permissions(&path, permissions).unwrap();
    let error = dir.save(&path, b"new").unwrap_err();
    assert_eq!(error.reason.kind(), io::ErrorKind::PermissionDenied);
    assert_eq!(error.rescued, None);
    assert_eq!(std::fs::read(&path).unwrap(), b"old");
    assert_eq!(dir.names(), ["a.pdf"]);
    std::fs::set_permissions(&path, writable).unwrap();
}

#[test]
fn a_folder_isnt_written_over_and_a_missing_one_isnt_made() {
    let dir = Scratch::new("folder");
    assert!(dir.save(&dir.0.join("elsewhere"), b"new").is_err());
    let error = dir.save(&dir.0.join("gone").join("a.pdf"), b"new");
    assert_eq!(error.unwrap_err().reason.kind(), io::ErrorKind::NotFound);
    assert_eq!(dir.names(), [""; 0]);
}

#[test]
fn writing_over_the_file_leaves_no_copy() {
    let dir = Scratch::new("over");
    let path = dir.file("a.pdf", b"the old and longer contents");
    let copy = TempFile::write(&dir.0, b"new", true).unwrap();
    assert_eq!(dir.names().len(), 2);
    write_over(&path, b"new", copy).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"new");
    assert_eq!(dir.names(), ["a.pdf"]);
}

#[test]
fn a_temporary_file_left_by_a_crash_isnt_in_the_way() {
    let dir = Scratch::new("crash");
    let first = TempFile::write(&dir.0, b"1", true).unwrap().keep();
    let name = first.file_name().unwrap().to_str().unwrap().to_owned();
    let count: u32 = name
        .trim_end_matches(".tmp")
        .rsplit('-')
        .next()
        .unwrap()
        .parse()
        .unwrap();
    for next in count + 1..count + 50 {
        dir.file(
            &name.replace(&format!("-{count}."), &format!("-{next}.")),
            b"",
        );
    }
    let second = TempFile::write(&dir.0, b"2", true).unwrap();
    assert_eq!(std::fs::read(&second.path).unwrap(), b"2");
    assert_eq!(std::fs::read(&first).unwrap(), b"1");
}

#[cfg(unix)]
mod unix {
    use super::*;
    use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};

    fn set_mode(path: &Path, mode: u32) {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    #[test]
    fn permissions_and_attributes_are_kept() {
        let dir = Scratch::new("permissions");
        let path = dir.file("a.pdf", b"old");
        // Not every disk has them.
        let has_attributes = xattr::set(&path, "user.origin", b"here").is_ok();
        for mode in [0o600, 0o640, 0o664, 0o755] {
            set_mode(&path, mode);
            let before = std::fs::metadata(&path).unwrap();
            dir.save(&path, format!("{mode}").as_bytes()).unwrap();
            let after = std::fs::metadata(&path).unwrap();
            assert_eq!(after.mode() & 0o7777, mode);
            assert_eq!((after.uid(), after.gid()), (before.uid(), before.gid()));
            // Swapped, not written over.
            assert_ne!(after.ino(), before.ino());
        }
        if has_attributes {
            let value = xattr::get(&path, "user.origin").unwrap();
            assert_eq!(value.as_deref(), Some(b"here".as_slice()));
        }
        assert_eq!(dir.names(), ["a.pdf"]);
    }

    #[test]
    fn a_link_stays_a_link() {
        let dir = Scratch::new("link");
        let real = dir.file("real.pdf", b"old");
        let link = dir.0.join("link.pdf");
        symlink("real.pdf", dir.0.join("between.pdf")).unwrap();
        symlink(dir.0.join("between.pdf"), &link).unwrap();
        dir.save(&link, b"new").unwrap();
        assert!(link.is_symlink());
        assert!(!real.is_symlink());
        assert_eq!(std::fs::read(&real).unwrap(), b"new");
        // To a file that isn't there yet, and to itself.
        std::fs::remove_file(&real).unwrap();
        dir.save(&link, b"again").unwrap();
        assert_eq!(std::fs::read(&real).unwrap(), b"again");
        symlink("round.pdf", dir.0.join("round.pdf")).unwrap();
        assert!(dir.save(&dir.0.join("round.pdf"), b"new").is_err());
        assert_eq!(
            dir.names(),
            ["between.pdf", "link.pdf", "real.pdf", "round.pdf"]
        );
    }

    #[test]
    fn a_file_with_two_names_changes_under_both() {
        let dir = Scratch::new("names");
        let path = dir.file("a.pdf", b"old and longer");
        std::fs::hard_link(&path, dir.0.join("b.pdf")).unwrap();
        dir.save(&path, b"new").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"new");
        assert_eq!(std::fs::read(dir.0.join("b.pdf")).unwrap(), b"new");
        assert_eq!(dir.names(), ["a.pdf", "b.pdf"]);
    }

    /// Root may write anywhere, so there the folder isn't in the way and the file is swapped.
    #[test]
    fn a_file_in_a_folder_that_takes_no_new_files_is_saved() {
        let dir = Scratch::new("closed");
        let folder = dir.0.join("closed");
        std::fs::create_dir(&folder).unwrap();
        let path = dir.file("closed/a.pdf", b"old and longer");
        set_mode(&folder, 0o555);
        let saved = dir.save(&path, b"new");
        let new_file = dir.save(&folder.join("b.pdf"), b"new");
        // Nowhere to keep the new contents safe: refused, and the file is as it was.
        let nowhere = replace(&path, b"newer", &dir.0.join("gone"));
        set_mode(&folder, 0o755);
        saved.unwrap();
        if new_file.is_err() {
            assert_eq!(nowhere.unwrap_err().rescued, None);
            assert_eq!(std::fs::read(&path).unwrap(), b"new");
            assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1);
        }
        assert_eq!(dir.names(), ["closed"]);
    }
}

/// Another program that lets the file be written but not replaced, as many do.
#[cfg(windows)]
#[test]
fn a_file_another_program_has_open_is_saved_or_left_alone() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = Scratch::new("open");
    let path = dir.file("a.pdf", b"old and longer");
    let open = |share: u32| OpenOptions::new().read(true).share_mode(share).open(&path);
    let reader = open(3).unwrap(); // others may read and write
    dir.save(&path, b"new").unwrap();
    drop(reader);
    assert_eq!(std::fs::read(&path).unwrap(), b"new");
    let reader = open(1).unwrap(); // others may only read
    let error = dir.save(&path, b"newer").unwrap_err();
    assert_eq!(error.reason.raw_os_error(), Some(32));
    drop(reader);
    assert_eq!(std::fs::read(&path).unwrap(), b"new");
    assert_eq!(dir.names(), ["a.pdf"]);
}
