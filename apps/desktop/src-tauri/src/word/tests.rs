// SPDX-License-Identifier: AGPL-3.0-or-later

use std::io::Read;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

use super::*;

fn fixture(name: &str) -> Vec<u8> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures")
        .join(name);
    std::fs::read(&path).unwrap_or_else(|err| panic!("{}: {err}", path.display()))
}

fn never() -> Stop {
    Arc::new(|| false)
}

/// A folder of its own for one test, deleted when dropped.
fn scratch() -> JobDir {
    JobDir::create_named(&std::env::temp_dir(), "pdfoctopus-test-word-").unwrap()
}

/// The parts of a ZIP, by name.
fn parts(bytes: &[u8]) -> Vec<(String, Vec<u8>)> {
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).expect("a ZIP");
    (0..archive.len())
        .map(|i| {
            let mut part = archive.by_index(i).unwrap();
            let mut data = Vec::new();
            part.read_to_end(&mut data).unwrap();
            (part.name().unwrap().to_string(), data)
        })
        .collect()
}

fn part(bytes: &[u8], name: &str) -> String {
    let (_, data) = parts(bytes)
        .into_iter()
        .find(|(part, _)| part == name)
        .unwrap_or_else(|| panic!("no {name}"));
    String::from_utf8(data).unwrap()
}

/// The text of a Word or OpenDocument XML part: tags dropped, the few entities MuPDF writes
/// decoded, and runs of white space as one space.
fn text_of(xml: &str) -> String {
    let mut text = String::new();
    let mut in_tag = false;
    for c in xml.chars() {
        match c {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                text.push(' ');
            }
            c if !in_tag => text.push(c),
            _ => {}
        }
    }
    let text = text
        .replace("&#x201c;", "\u{201c}")
        .replace("&#x201d;", "\u{201d}")
        .replace("&amp;", "&");
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn convert_fixture(name: &str, format: WordFormat) -> (Vec<u8>, Written) {
    let dir = scratch();
    let output = dir.file("out", format.extension());
    let written = write_word(&fixture(name), format, &output, &never()).unwrap();
    (std::fs::read(&output).unwrap(), written)
}

#[test]
fn a_contract_becomes_a_word_document_with_its_text() {
    let (docx, written) = convert_fixture("generated/contract-chromium.pdf", WordFormat::Docx);
    assert_eq!(written.pages, 2);
    assert!(docx.starts_with(b"PK\x03\x04"));
    let names: Vec<String> = parts(&docx).into_iter().map(|(name, _)| name).collect();
    for name in ["[Content_Types].xml", "_rels/.rels", "word/document.xml"] {
        assert!(names.iter().any(|n| n == name), "{name} in {names:?}");
    }
    let text = text_of(&part(&docx, "word/document.xml"));
    assert!(text.contains("SERVICES AGREEMENT"), "{text}");
    assert!(text.contains("Fabrikam Consulting LLC"), "{text}");
    assert!(text.contains("Tailspin Toys Inc."), "{text}");
    // From the second page too.
    assert!(text.contains("Schedule A"), "{text}");
}

#[test]
fn opendocument_text_too() {
    let (odt, _) = convert_fixture("generated/invoice.pdf", WordFormat::Odt);
    // An OpenDocument file starts with its media type, uncompressed (MuPDF writes it fourth).
    assert_eq!(&odt[30..38], b"mimetype");
    assert_eq!(
        &odt[38..77],
        b"application/vnd.oasis.opendocument.text".as_slice()
    );
    let names: Vec<String> = parts(&odt).into_iter().map(|(name, _)| name).collect();
    assert_eq!(names[0], "mimetype");
    for name in ["content.xml", "styles.xml", "META-INF/manifest.xml"] {
        assert!(names.iter().any(|n| n == name), "{name} in {names:?}");
    }
    let text = text_of(&part(&odt, "content.xml"));
    assert!(text.to_lowercase().contains("invoice"), "{text}");
}

#[test]
fn every_picture_becomes_a_png_word_can_show() {
    // A Flate (PNG-like) picture, a raw one, CCITT fax, LZW, a JPEG, JPEG 2000 scans.
    for name in [
        "third-party/py-pdf/011-google-doc-document_google-doc-document.pdf",
        "third-party/py-pdf/007-imagemagick-images_imagemagick-ASCII85Decode.pdf",
        "third-party/py-pdf/007-imagemagick-images_imagemagick-CCITTFaxDecode.pdf",
        "third-party/py-pdf/007-imagemagick-images_imagemagick-lzw.pdf",
        "third-party/py-pdf/023-cmyk-image_cmyk-image.pdf",
        "generated/scanned-invoice.pdf",
        "third-party/internet-archive/scan-handwritten-letter-1900.pdf",
    ] {
        let (docx, written) = convert_fixture(name, WordFormat::Docx);
        assert_eq!(written.skipped_images, 0, "{name}");
        let media: Vec<(String, Vec<u8>)> = parts(&docx)
            .into_iter()
            .filter(|(part, _)| part.starts_with("word/media/"))
            .collect();
        assert!(!media.is_empty(), "{name}: no pictures");
        for (part, data) in &media {
            assert!(part.ends_with(".png"), "{name}: {part}");
            assert!(data.starts_with(b"\x89PNG\r\n\x1a\n"), "{name}: {part}");
        }
        let types = part(&docx, "[Content_Types].xml");
        assert!(
            types.contains(r#"Extension="png" ContentType="image/png""#),
            "{types}"
        );
        assert!(!types.contains("image/flate"), "{types}");
        let rels = part(&docx, "word/_rels/document.xml.rels");
        assert_eq!(rels.matches("/relationships/image").count(), media.len());
    }
}

#[test]
fn a_huge_picture_is_scaled_down() {
    assert!(device::picture_size(10_000, 10_000)
        .is_some_and(|(w, h)| (w as usize) * (h as usize) <= MAX_IMAGE_PIXELS
            && w == h
            && w >= 3999));
}

#[test]
fn files_that_arent_pdfs_or_are_locked_are_refused() {
    let dir = scratch();
    let output = dir.file("out", "docx");
    let write = |bytes: &[u8]| write_word(bytes, WordFormat::Docx, &output, &never());
    assert_eq!(
        write(&fixture("generated/malformed-html-named-pdf.pdf")),
        Err(WordError::Corrupt)
    );
    assert_eq!(write(b""), Err(WordError::Corrupt));
    assert_eq!(write(b"not a PDF at all"), Err(WordError::Corrupt));
    assert_eq!(
        write(&fixture("generated/encrypted-aes256.pdf")),
        Err(WordError::Password)
    );
    // Damaged but readable: MuPDF repairs it, as it does when opening it.
    assert!(write(&fixture("generated/malformed-bad-startxref.pdf")).is_ok());
}

/// A `Stop` that counts how often it's asked, and says stop from the `from`th time on.
fn counting(from: usize) -> (Stop, Arc<AtomicUsize>) {
    let calls = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&calls);
    let stop: Stop = Arc::new(move || counted.fetch_add(1, Ordering::SeqCst) + 1 >= from);
    (stop, calls)
}

#[test]
fn cancel_stops_between_pages_and_within_a_page() {
    let dir = scratch();
    let output = dir.file("out", "docx");
    let pdf = fixture("generated/report-500-pages.pdf");
    // Cancelled before it starts.
    let stopped: Stop = Arc::new(|| true);
    assert_eq!(
        write_word(&pdf, WordFormat::Docx, &output, &stopped),
        Err(WordError::Cancelled)
    );
    // Cancelled while a page is drawn, on a one-page file. Outside the page, Cancel is asked
    // once before it and twice while the file is finished (3 times), so a run that's never
    // stopped asking more often than that shows it's asked inside the page too.
    let pdf = fixture("generated/invoice.pdf");
    assert_eq!(
        Document::from_bytes(&pdf, "")
            .unwrap()
            .page_count()
            .unwrap(),
        1
    );
    let (stop, calls) = counting(usize::MAX);
    assert!(write_word(&pdf, WordFormat::Docx, &output, &stop).is_ok());
    let whole = calls.load(Ordering::SeqCst);
    assert!(whole > 3 + 2, "Cancel was asked {whole} times");
    // Stopped the second time it's asked, which is inside the page: the page is left there
    // and nothing more is drawn.
    let (stop, calls) = counting(2);
    assert_eq!(
        write_word(&pdf, WordFormat::Docx, &output, &stop),
        Err(WordError::Cancelled)
    );
    assert!(calls.load(Ordering::SeqCst) < whole);
}

/// The tests that call `convert` run one at a time: they look at this process's temporary
/// folders.
static CONVERTING: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn one_at_a_time() -> std::sync::MutexGuard<'static, ()> {
    CONVERTING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[test]
fn convert_returns_the_document_and_leaves_nothing_behind() {
    let _one = one_at_a_time();
    let conversions = WordConversions::default();
    let before = word_dirs();
    let docx = convert(
        &conversions,
        fixture("generated/contract-libreoffice.pdf"),
        WordFormat::Docx,
    )
    .unwrap();
    assert!(text_of(&part(&docx, "word/document.xml")).contains("SERVICES AGREEMENT"));
    assert_eq!(word_dirs(), before);
    // The slot is free again.
    assert!(!conversions.cancel());
}

/// This process's temporary folders.
fn word_dirs() -> Vec<String> {
    let own = format!("{DIR_PREFIX}{}-", std::process::id());
    let mut dirs: Vec<String> = std::fs::read_dir(std::env::temp_dir())
        .unwrap()
        .flatten()
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| name.starts_with(&own))
        .collect();
    dirs.sort();
    dirs
}

#[test]
fn convert_refuses_big_files_and_a_second_conversion() {
    let _one = one_at_a_time();
    let conversions = WordConversions::default();
    // The limit `convert` checks first, without making a 512 MB file.
    assert_eq!(check_input_size(MAX_INPUT_BYTES), Ok(()));
    assert_eq!(
        check_input_size(MAX_INPUT_BYTES + 1),
        Err(WordError::TooLarge)
    );
    let running = conversions.0.start().unwrap();
    assert_eq!(
        convert(
            &conversions,
            fixture("generated/invoice.pdf"),
            WordFormat::Docx
        ),
        Err(WordError::Busy)
    );
    drop(running);
    assert!(convert(
        &conversions,
        fixture("generated/invoice.pdf"),
        WordFormat::Odt
    )
    .is_ok());
}

#[test]
fn cancel_reaches_a_running_conversion() {
    let _one = one_at_a_time();
    let conversions = Arc::new(WordConversions::default());
    let canceller = Arc::clone(&conversions);
    let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let finished = Arc::clone(&done);
    let cancelling = std::thread::spawn(move || {
        // Until the conversion has started (or, which would fail the test, has ended).
        while !canceller.cancel() && !finished.load(Ordering::SeqCst) {
            std::thread::yield_now();
        }
    });
    // 500 pages take seconds; the cancel lands within moments of the start.
    let result = convert(
        &conversions,
        fixture("generated/report-500-pages.pdf"),
        WordFormat::Docx,
    );
    done.store(true, Ordering::SeqCst);
    cancelling.join().unwrap();
    assert_eq!(result.map(|_| ()), Err(WordError::Cancelled));
    assert!(!conversions.cancel(), "the slot is free again");
}

#[test]
fn formats_and_errors_for_the_web_app() {
    assert_eq!(WordFormat::parse("docx"), Some(WordFormat::Docx));
    assert_eq!(WordFormat::parse("odt"), Some(WordFormat::Odt));
    assert_eq!(WordFormat::parse("DOCX"), None);
    assert_eq!(WordFormat::parse("pdf"), None);
    let json = serde_json::to_value(WordError::Busy).unwrap();
    assert_eq!(json["code"], "busy");
    assert!(json["message"].as_str().unwrap().contains("still running"));
    let json = serde_json::to_value(WordError::TooLarge).unwrap();
    assert_eq!(json["code"], "too-large");
    assert!(json["message"].as_str().unwrap().contains("512 MB"));
    assert_eq!(
        WordError::Timeout.message(),
        "The conversion took longer than 5 minutes, so it was stopped. Try fewer pages at a \
         time."
    );
    for error in [
        WordError::UnknownFormat,
        WordError::TooLarge,
        WordError::OutputTooLarge,
        WordError::Busy,
        WordError::Corrupt,
        WordError::Password,
        WordError::NoPages,
        WordError::Timeout,
        WordError::Cancelled,
        WordError::Failed("x".to_string()),
    ] {
        assert!(error.message().ends_with('.'), "{error:?}");
        assert!(!error.code().is_empty());
    }
}

#[test]
fn what_was_written_is_checked() {
    assert!(package::tidy(b"", WordFormat::Docx).is_err());
    assert!(package::tidy(b"PK\x03\x04 cut short", WordFormat::Docx).is_err());
    // An OpenDocument file isn't a Word document, and the other way round.
    let (odt, _) = convert_fixture("generated/invoice.pdf", WordFormat::Odt);
    let (docx, _) = convert_fixture("generated/invoice.pdf", WordFormat::Docx);
    assert!(package::tidy(&odt, WordFormat::Docx).is_err());
    assert!(package::tidy(&docx, WordFormat::Odt).is_err());
    // Tidying again changes nothing more.
    assert_eq!(
        package::tidy(&odt, WordFormat::Odt).unwrap().len(),
        odt.len()
    );
    assert_eq!(
        part(
            &package::tidy(&docx, WordFormat::Docx).unwrap(),
            "word/document.xml"
        ),
        part(&docx, "word/document.xml")
    );
}

#[test]
fn font_sizes_are_whole_numbers() {
    let (docx, _) = convert_fixture("generated/contract-chromium.pdf", WordFormat::Docx);
    let xml = part(&docx, "word/document.xml");
    let sizes: Vec<&str> = xml
        .split("<w:sz w:val=\"")
        .skip(1)
        .map(|rest| &rest[..rest.find('"').unwrap()])
        .collect();
    assert!(!sizes.is_empty());
    for size in &sizes {
        assert!(size.parse::<u32>().is_ok_and(|size| size > 0), "{size}");
    }
    // The body text is 11 or 12 points: 22 to 24 half points.
    assert!(
        sizes.iter().any(|size| ["22", "23", "24"].contains(size)),
        "{sizes:?}"
    );
}
