// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Word, Excel, PowerPoint and OpenDocument files to PDF with LibreOffice (headless, no GUI
// packages in the image). Before LibreOffice sees a 2007+ file, its links to other files and
// the network are cut, exactly as the desktop app does before Microsoft Office opens one
// (`pdfoctopus_convert::ooxml`); the container has no internet access either way.
//
// Each conversion gets a fresh LibreOffice profile in the request's own folder, so nothing
// carries over from one file to the next, and LibreOffice is ended (its whole process group)
// when the time is up.

use std::io::{Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use pdfoctopus_convert::ooxml;
use tokio::process::Command;

use crate::error::{ConvError, Detail};
use crate::job::{self, JobDir, RunError};

/// The types converted, the same list the web app and the Worker use (a test in
/// packages/convert-api keeps them equal).
pub const OFFICE_TYPES: &[&str] = &[
    "doc", "docx", "docm", "rtf", "odt", "xls", "xlsx", "xlsm", "xlsb", "ods", "ppt", "pptx",
    "pptm", "pps", "ppsx", "odp",
];

/// How much a package may unpack to here: the desktop app's limits (`ooxml::LIMITS`) are
/// sized for its 512 MB files, which would let a 25 MB upload unpack to 2 GB. A real document
/// unpacks to a few times its size; 8 times the largest upload is plenty, and bounded work.
pub const LIMITS: ooxml::Limits = ooxml::Limits {
    max_entries: 10_000,
    max_total_bytes: 8 * crate::MAX_FILE_BYTES as u64,
    max_part_bytes: 64 * 1024 * 1024,
};

/// The largest PDF sent back. LibreOffice can make a huge PDF from a small spreadsheet; one
/// over this is refused before it's read into memory.
pub const MAX_PDF_BYTES: u64 = 256 * 1024 * 1024;

pub fn is_office_type(ext: &str) -> bool {
    OFFICE_TYPES.contains(&ext)
}

/// A 2007+ file protected with a password is a Compound File holding an `EncryptionInfo`
/// stream (its name is stored in UTF-16). LibreOffice would only say it couldn't load it.
pub fn is_encrypted_ooxml(bytes: &[u8]) -> bool {
    const CFB: &[u8] = &[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
    if !bytes.starts_with(CFB) {
        return false;
    }
    let name: Vec<u8> = "EncryptionInfo"
        .encode_utf16()
        .flat_map(|unit| unit.to_le_bytes())
        .collect();
    bytes.windows(name.len()).any(|window| window == name)
}

/// A writer that remembers whether writing failed, so a full disk isn't taken for a damaged
/// file (the cleaning reports both as the same kind of error).
struct Tracked<W> {
    inner: W,
    failed: bool,
}

impl<W: Write> Write for Tracked<W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let result = self.inner.write(buf);
        self.failed |= result.is_err();
        result
    }
    fn flush(&mut self) -> std::io::Result<()> {
        let result = self.inner.flush();
        self.failed |= result.is_err();
        result
    }
}

impl<W: Seek> Seek for Tracked<W> {
    fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
        let result = self.inner.seek(pos);
        self.failed |= result.is_err();
        result
    }
}

/// Cleans the package `bytes` into `out`, and flushes it, so an error on the last write isn't
/// lost (LibreOffice would get a truncated copy).
fn clean<W: Write + Seek>(
    bytes: &[u8],
    out: W,
    limits: &ooxml::Limits,
    stop: &dyn Fn() -> bool,
) -> Result<(), ConvError> {
    let mut out = Tracked {
        inner: out,
        failed: false,
    };
    let result = ooxml::sanitize(bytes, &mut out, limits, stop).map(|_| ());
    let flushed = out.flush();
    match result {
        Ok(()) if flushed.is_ok() => Ok(()),
        Ok(()) => Err(ConvError::internal("writing the copy failed")),
        Err(ooxml::SanitizeError::Stopped) => Err(ConvError::timeout()),
        Err(
            ooxml::SanitizeError::TooLarge
            | ooxml::SanitizeError::TooManyParts(_)
            | ooxml::SanitizeError::PartTooLarge { .. },
        ) => Err(ConvError::failed(Some(Detail::UnpacksTooLarge))),
        Err(_) if out.failed => Err(ConvError::internal("writing the copy failed")),
        // A package that can't be checked for links isn't converted at all.
        Err(_) => Err(ConvError::failed(Some(Detail::Corrupt))),
    }
}

/// Writes the copy LibreOffice opens: cleaned of links if it's a 2007+ package.
/// `stop` is asked between parts and while unpacking: true once the time is up.
fn write_input(
    path: &Path,
    ext: &str,
    bytes: &[u8],
    stop: &dyn Fn() -> bool,
) -> Result<(), ConvError> {
    if ooxml::is_ooxml(ext, bytes) {
        let file = std::fs::File::create(path).map_err(ConvError::internal)?;
        clean(bytes, std::io::BufWriter::new(file), &LIMITS, stop)
    } else {
        std::fs::write(path, bytes).map_err(ConvError::internal)
    }
}

/// The LibreOffice command that converts `input` into `out_dir`.
pub fn soffice_command(program: &str, dir: &Path, input: &Path, out_dir: &Path) -> Command {
    let mut command = Command::new(program);
    command
        .arg(format!(
            "-env:UserInstallation=file://{}",
            dir.join("profile").display()
        ))
        .args([
            "--headless",
            "--invisible",
            "--norestore",
            "--nolockcheck",
            "--nodefault",
            "--nologo",
            "--nofirststartwizard",
            "--convert-to",
            "pdf",
            "--outdir",
        ])
        .arg(out_dir)
        .arg(input)
        // Nothing of LibreOffice's goes anywhere but the request's folder.
        .env("HOME", dir)
        .env("TMPDIR", dir);
    command
}

/// Runs blocking work `task` off the async threads, within `limit`. When the time is up, the
/// task's `stop` starts saying so, and the task is waited for before this returns: nothing of
/// the request outlives it (its folder isn't deleted under it, and the next conversion doesn't
/// overlap it).
async fn blocking_within<T: Send + 'static>(
    limit: Duration,
    task: impl FnOnce(&dyn Fn() -> bool) -> Result<T, ConvError> + Send + 'static,
) -> Result<T, ConvError> {
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    let mut handle = tokio::task::spawn_blocking(move || task(&|| flag.load(Ordering::Relaxed)));
    match tokio::time::timeout(limit, &mut handle).await {
        Ok(Ok(result)) => result,
        // The task panicked: the server's fault, not the file's.
        Ok(Err(_)) => Err(ConvError::server("the cleaning task panicked")),
        Err(_) => {
            stop.store(true, Ordering::Relaxed);
            // Whatever it gives back now, the answer is a timeout.
            let _ = handle.await;
            Err(ConvError::timeout())
        }
    }
}

/// Reads the PDF LibreOffice made, unless it's over `max` bytes.
fn read_pdf(path: &Path, max: u64) -> Result<Vec<u8>, ConvError> {
    match std::fs::metadata(path) {
        Ok(meta) if meta.len() > max => {
            return Err(ConvError::failed(Some(Detail::OutputTooLarge)))
        }
        Ok(_) => {}
        // LibreOffice's exit status says little: no PDF means it couldn't convert.
        Err(_) => return Err(ConvError::failed(None)),
    }
    match std::fs::read(path) {
        Ok(pdf) if pdf.starts_with(b"%PDF-") => Ok(pdf),
        Ok(_) => Err(ConvError::failed(None)),
        // There but unreadable: the server's fault.
        Err(error) => Err(ConvError::internal(error)),
    }
}

/// Converts an Office file to PDF. `program` is LibreOffice (`soffice`).
pub async fn to_pdf(
    program: &str,
    ext: &str,
    bytes: Vec<u8>,
    limit: Duration,
) -> Result<Vec<u8>, ConvError> {
    if !is_office_type(ext) {
        return Err(ConvError::unsupported());
    }
    if is_encrypted_ooxml(&bytes) {
        return Err(ConvError::failed(Some(Detail::Password)));
    }
    let dir = JobDir::new().map_err(ConvError::internal)?;
    let input = dir.file(&format!("input.{ext}"));
    let out_dir = dir.file("out");
    std::fs::create_dir(&out_dir).map_err(ConvError::internal)?;
    // Cleaning is CPU work: off the async threads, within the time limit, and stopped (and
    // waited for) when the time is up.
    let started = tokio::time::Instant::now();
    let (path, ext_owned) = (input.clone(), ext.to_string());
    blocking_within(limit, move |stop| {
        write_input(&path, &ext_owned, &bytes, stop)
    })
    .await?;
    let left = limit.saturating_sub(started.elapsed());
    let command = soffice_command(program, dir.path(), &input, &out_dir);
    match job::run(command, left).await {
        Err(RunError::Timeout) => return Err(ConvError::timeout()),
        Err(RunError::Start(_)) => return Err(ConvError::server("LibreOffice didn't start")),
        Ok(_) => {}
    }
    read_pdf(&out_dir.join("input.pdf"), MAX_PDF_BYTES)
    // `dir` (the copy, the profile and the PDF) is deleted here.
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn work_out_of_time_is_stopped_and_finished_before_the_answer() {
        let finished = Arc::new(AtomicBool::new(false));
        let done = finished.clone();
        let started = std::time::Instant::now();
        // A panic in the work is the server's fault.
        let panicked: Result<(), ConvError> =
            blocking_within(Duration::from_secs(5), |_| panic!("bug")).await;
        assert_eq!(panicked, Err(ConvError::failed(Some(Detail::Server))));
        let result = blocking_within(Duration::from_millis(50), move |stop| {
            // Slow work that only ends when told to stop.
            while !stop() {
                std::thread::sleep(Duration::from_millis(5));
            }
            std::thread::sleep(Duration::from_millis(100));
            done.store(true, Ordering::SeqCst);
            Ok(())
        })
        .await;
        assert_eq!(result, Err(ConvError::timeout()));
        // Already over when the answer is given, not still running behind it.
        assert!(finished.load(Ordering::SeqCst));
        assert!(started.elapsed() < Duration::from_secs(5));
        // Work in time gives its own result.
        let quick = blocking_within(Duration::from_secs(5), |_| Ok(7)).await;
        assert_eq!(quick, Ok(7));
    }

    #[test]
    fn cleaning_a_package_stops_when_told() {
        let dir = tempfile::tempdir().unwrap();
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for name in ["[Content_Types].xml", "word/document.xml"] {
            zip.start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            std::io::Write::write_all(&mut zip, b"<x/>").unwrap();
        }
        let docx = zip.finish().unwrap().into_inner();
        let path = dir.path().join("input.docx");
        assert_eq!(
            write_input(&path, "docx", &docx, &|| true),
            Err(ConvError::timeout())
        );
        assert_eq!(write_input(&path, "docx", &docx, &|| false), Ok(()));
    }

    fn small_docx() -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for name in ["[Content_Types].xml", "word/document.xml"] {
            zip.start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            std::io::Write::write_all(&mut zip, &[b' '; 4096]).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn the_server_lets_far_less_unpack_than_the_desktop() {
        assert_eq!(LIMITS.max_total_bytes, 200 * 1024 * 1024);
        const {
            assert!(LIMITS.max_total_bytes < ooxml::LIMITS.max_total_bytes / 8);
            assert!(LIMITS.max_entries <= ooxml::LIMITS.max_entries);
        }
        // Over the limit: refused as too large to unpack, not as a damaged file.
        let tight = ooxml::Limits {
            max_total_bytes: 1024,
            ..LIMITS
        };
        let out = std::io::Cursor::new(Vec::new());
        assert_eq!(
            clean(&small_docx(), out, &tight, &|| false),
            Err(ConvError::failed(Some(Detail::UnpacksTooLarge)))
        );
        let few = ooxml::Limits {
            max_entries: 1,
            ..LIMITS
        };
        let out = std::io::Cursor::new(Vec::new());
        assert_eq!(
            clean(&small_docx(), out, &few, &|| false),
            Err(ConvError::failed(Some(Detail::UnpacksTooLarge)))
        );
    }

    /// Takes `room` bytes, then fails like a full disk.
    struct FullDisk {
        data: std::io::Cursor<Vec<u8>>,
        room: usize,
    }

    impl Write for FullDisk {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            if self.data.get_ref().len() + buf.len() > self.room {
                return Err(std::io::Error::other("no space left on device"));
            }
            self.data.write(buf)
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    impl Seek for FullDisk {
        fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
            self.data.seek(pos)
        }
    }

    #[test]
    fn a_full_disk_is_the_servers_fault_not_a_damaged_file() {
        let full = FullDisk {
            data: std::io::Cursor::new(Vec::new()),
            room: 100,
        };
        assert_eq!(
            clean(&small_docx(), full, &LIMITS, &|| false),
            Err(ConvError::failed(Some(Detail::Server)))
        );
        // The last write, only made when the buffer is flushed, isn't lost either.
        let size = {
            let mut out = std::io::Cursor::new(Vec::new());
            clean(&small_docx(), &mut out, &LIMITS, &|| false).unwrap();
            out.into_inner().len()
        };
        let buffered = std::io::BufWriter::with_capacity(
            1 << 20,
            FullDisk {
                data: std::io::Cursor::new(Vec::new()),
                room: size - 1,
            },
        );
        assert_eq!(
            clean(&small_docx(), buffered, &LIMITS, &|| false),
            Err(ConvError::failed(Some(Detail::Server)))
        );
    }

    #[test]
    fn a_pdf_over_the_limit_isnt_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("input.pdf");
        std::fs::write(&path, b"%PDF-1.7 0123456789").unwrap();
        assert_eq!(
            read_pdf(&path, 10),
            Err(ConvError::failed(Some(Detail::OutputTooLarge)))
        );
        assert_eq!(read_pdf(&path, 1024).unwrap(), b"%PDF-1.7 0123456789");
        assert_eq!(
            read_pdf(&dir.path().join("none.pdf"), 1024),
            Err(ConvError::failed(None))
        );
        std::fs::write(&path, b"not a pdf").unwrap();
        assert_eq!(read_pdf(&path, 1024), Err(ConvError::failed(None)));
    }

    #[test]
    fn encrypted_packages_are_recognised() {
        let mut cfb = vec![0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
        cfb.extend(vec![0; 100]);
        assert!(!is_encrypted_ooxml(&cfb));
        cfb.extend(
            "EncryptionInfo"
                .encode_utf16()
                .flat_map(|unit| unit.to_le_bytes()),
        );
        assert!(is_encrypted_ooxml(&cfb));
        assert!(!is_encrypted_ooxml(b"PK\x03\x04EncryptionInfo"));
    }

    #[test]
    fn libreoffice_gets_a_profile_and_home_of_its_own() {
        let dir = Path::new("/tmp/pdfoctopus-job-x");
        let command = soffice_command("soffice", dir, &dir.join("input.docx"), &dir.join("out"));
        let std = command.as_std();
        let args: Vec<_> = std
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            args[0],
            "-env:UserInstallation=file:///tmp/pdfoctopus-job-x/profile"
        );
        assert!(args.contains(&"--headless".to_string()));
        assert_eq!(
            &args[args.len() - 2..],
            [
                "/tmp/pdfoctopus-job-x/out",
                "/tmp/pdfoctopus-job-x/input.docx"
            ]
        );
        let envs: Vec<_> = std
            .get_envs()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().into_owned(),
                    v.map(|v| v.to_string_lossy().into_owned()),
                )
            })
            .collect();
        assert!(envs.contains(&("HOME".into(), Some("/tmp/pdfoctopus-job-x".into()))));
    }

    #[tokio::test]
    async fn other_types_and_protected_files_are_refused_before_libreoffice() {
        let err = to_pdf("/no/soffice", "exe", b"MZ".to_vec(), Duration::from_secs(5))
            .await
            .unwrap_err();
        assert_eq!(err.reason, "unsupported");
        let mut protected = vec![0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
        protected.extend(
            "EncryptionInfo"
                .encode_utf16()
                .flat_map(|u| u.to_le_bytes()),
        );
        let err = to_pdf("/no/soffice", "docx", protected, Duration::from_secs(5))
            .await
            .unwrap_err();
        assert_eq!((err.reason, err.detail), ("failed", Some(Detail::Password)));
    }

    #[tokio::test]
    async fn a_package_that_cant_be_checked_for_links_isnt_converted() {
        let err = to_pdf(
            "/no/soffice",
            "docx",
            b"PK\x03\x04broken".to_vec(),
            Duration::from_secs(5),
        )
        .await
        .unwrap_err();
        assert_eq!((err.reason, err.detail), ("failed", Some(Detail::Corrupt)));
    }
}
