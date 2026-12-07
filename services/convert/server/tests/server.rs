// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The built server, over HTTP, converting real files: PDF to Word with MuPDF, and Office to
// PDF with LibreOffice when it's installed (always in the container image, where CI runs
// these; set PDFOCTOPUS_REQUIRE_SOFFICE=1 to fail instead of skipping without it). Each test
// starts its own server with a temporary folder of its own, and checks that nothing is left
// in it afterwards.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../fixtures/generated");

struct Server {
    child: Child,
    port: u16,
    tmp: tempfile::TempDir,
}

impl Server {
    fn start() -> Self {
        let port = {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.local_addr().unwrap().port()
        };
        let tmp = tempfile::tempdir().unwrap();
        let child = Command::new(env!("CARGO_BIN_EXE_pdfoctopus-convert-server"))
            .env("PORT", port.to_string())
            .env("TMPDIR", tmp.path())
            .env(
                "SOFFICE",
                soffice().unwrap_or_else(|| PathBuf::from("soffice")),
            )
            .stdout(Stdio::null())
            // The server's own log (one line per conversion, and why it failed to start).
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let server = Self { child, port, tmp };
        let started = Instant::now();
        while server.try_request("GET", "/health", &[]).is_err() {
            assert!(
                started.elapsed() < Duration::from_secs(10),
                "the server didn't start"
            );
            std::thread::sleep(Duration::from_millis(50));
        }
        server
    }

    fn try_request(
        &self,
        method: &str,
        path: &str,
        body: &[u8],
    ) -> std::io::Result<(u16, Vec<u8>)> {
        let mut stream = TcpStream::connect(("127.0.0.1", self.port))?;
        stream.set_read_timeout(Some(Duration::from_secs(120)))?;
        write!(
            stream,
            "{method} {path} HTTP/1.1\r\nHost: convert\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        )?;
        stream.write_all(body)?;
        let mut answer = Vec::new();
        stream.read_to_end(&mut answer)?;
        let end = answer
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .ok_or_else(|| std::io::Error::other("no headers"))?;
        let head = String::from_utf8_lossy(&answer[..end]).into_owned();
        let status = head
            .split(' ')
            .nth(1)
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| std::io::Error::other("no status"))?;
        let mut body = answer[end + 4..].to_vec();
        if head
            .to_ascii_lowercase()
            .contains("transfer-encoding: chunked")
        {
            body = unchunk(&body);
        }
        Ok((status, body))
    }

    fn post(&self, path: &str, body: &[u8]) -> (u16, Vec<u8>) {
        self.try_request("POST", path, body).unwrap()
    }

    /// Nothing of any conversion is left in the server's temporary folder.
    fn assert_nothing_left(&self) {
        let left: Vec<_> = std::fs::read_dir(self.tmp.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name())
            .collect();
        assert!(left.is_empty(), "left behind: {left:?}");
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn unchunk(mut data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    loop {
        let Some(line_end) = data.windows(2).position(|w| w == b"\r\n") else {
            return out;
        };
        let size =
            usize::from_str_radix(std::str::from_utf8(&data[..line_end]).unwrap().trim(), 16)
                .unwrap();
        if size == 0 {
            return out;
        }
        let start = line_end + 2;
        out.extend_from_slice(&data[start..start + size]);
        data = &data[start + size + 2..];
    }
}

fn soffice() -> Option<PathBuf> {
    if let Ok(path) = std::env::var("SOFFICE") {
        return Some(PathBuf::from(path));
    }
    [
        "/usr/bin/soffice",
        "/usr/local/bin/soffice",
        "/opt/libreoffice/program/soffice",
    ]
    .iter()
    .map(PathBuf::from)
    .find(|p| p.exists())
}

/// False (and a note) when LibreOffice isn't installed and isn't required.
fn have_soffice() -> bool {
    if soffice().is_some() {
        return true;
    }
    assert!(
        std::env::var_os("PDFOCTOPUS_REQUIRE_SOFFICE").is_none(),
        "LibreOffice is required but wasn't found"
    );
    eprintln!("LibreOffice isn't installed: Office to PDF not tried");
    false
}

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(Path::new(FIXTURES).join(name)).unwrap()
}

fn json(body: &[u8]) -> String {
    String::from_utf8_lossy(body).into_owned()
}

/// A small Word file with one paragraph and a link to a website.
fn docx() -> Vec<u8> {
    use zip::write::SimpleFileOptions;
    let mut out = std::io::Cursor::new(Vec::new());
    let mut zip = zip::ZipWriter::new(&mut out);
    let options = SimpleFileOptions::default();
    let parts: [(&str, &str); 4] = [
        (
            "[Content_Types].xml",
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#,
        ),
        (
            "_rels/.rels",
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#,
        ),
        (
            "word/_rels/document.xml.rels",
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/tracking" TargetMode="External"/></Relationships>"#,
        ),
        (
            "word/document.xml",
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Hello from PDFoctopus. </w:t></w:r><w:hyperlink r:id="rId9"><w:r><w:t>A link</w:t></w:r></w:hyperlink></w:p></w:body></w:document>"#,
        ),
    ];
    for (name, text) in parts {
        zip.start_file(name, options).unwrap();
        zip.write_all(text.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
    out.into_inner()
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|w| w == needle)
}

#[test]
fn health() {
    let server = Server::start();
    let (status, body) = server.try_request("GET", "/health", &[]).unwrap();
    assert_eq!((status, body.as_slice()), (200, b"ok".as_slice()));
}

#[test]
fn pdf_to_word_and_odt() {
    let server = Server::start();
    let pdf = fixture("invoice.pdf");
    let (status, docx) = server.post("/pdf-to-word?format=docx", &pdf);
    assert_eq!(status, 200, "{}", json(&docx));
    assert!(docx.starts_with(b"PK\x03\x04"));
    assert!(contains(&docx, b"word/document.xml"));
    let (status, odt) = server.post("/pdf-to-word?format=odt", &pdf);
    assert_eq!(status, 200, "{}", json(&odt));
    assert!(contains(&odt, b"application/vnd.oasis.opendocument.text"));
    server.assert_nothing_left();
}

#[test]
fn pdfs_that_cant_be_converted_say_why() {
    let server = Server::start();
    let (status, body) = server.post("/pdf-to-word?format=docx", &fixture("encrypted-aes256.pdf"));
    assert_eq!(
        (status, json(&body).as_str()),
        (422, r#"{"reason":"failed","detail":"password"}"#)
    );
    let (status, body) = server.post("/pdf-to-word?format=docx", b"<html>not a PDF</html>");
    assert_eq!(
        (status, json(&body).as_str()),
        (422, r#"{"reason":"failed","detail":"corrupt"}"#)
    );
    server.assert_nothing_left();
}

#[test]
fn office_to_pdf() {
    if !have_soffice() {
        return;
    }
    let server = Server::start();
    let (status, pdf) = server.post("/office-to-pdf?type=docx", &docx());
    assert_eq!(status, 200, "{}", json(&pdf));
    assert!(pdf.starts_with(b"%PDF-"));
    // Hyperlinks aren't fetched while converting, so they're kept, and stay links in the PDF
    // (links that would be fetched are cut: crates/convert/src/ooxml.rs and its tests).
    assert!(contains(&pdf, b"https://example.com/tracking"));
    let (status, pdf) = server.post(
        "/office-to-pdf?type=rtf",
        br"{\rtf1\ansi Hello from PDFoctopus.\par}",
    );
    assert_eq!(status, 200, "{}", json(&pdf));
    assert!(pdf.starts_with(b"%PDF-"));
    let (status, body) = server.post("/office-to-pdf?type=docx", b"PK\x03\x04 broken");
    assert_eq!(
        (status, json(&body).as_str()),
        (422, r#"{"reason":"failed","detail":"corrupt"}"#)
    );
    server.assert_nothing_left();
}
