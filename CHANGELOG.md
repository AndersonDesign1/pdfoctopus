# Changelog

All notable changes to PDFoctopus are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). The release workflow takes a
release's notes from its section below (see [RELEASING.md](./RELEASING.md)).

## [Unreleased]

The first release is still to come. What's in it so far, by phase (details in
[PHASES.md](./PHASES.md)):

### Added

- **Website:** a landing page at `pdfoctopus.app`. The web app moved to
  `pdfoctopus.app/app/`; an app installed from the old address moves with it.
- **Viewer and page tools:** open, view and search PDFs; rotate, delete, move, insert, merge,
  extract and split pages, with undo and redo. Saving adds the changes to the end of the
  original file instead of rewriting it, unless you agree to a rewrite.
- **Signatures, annotations and forms:** draw, type or upload a signature, initials and
  dates; stamps and pictures; highlights, underlines, strikethroughs, drawings, shapes, notes
  and text boxes, which can be moved, resized, recoloured and deleted; redaction that really
  removes what's under it; filling in forms, flattening them and building new ones.
- **Security, compress and create:** add or remove a password and set what others may do
  (AES-256); make smaller copies with three presets; make new PDFs from blank pages,
  pictures, text, Markdown or HTML.
- **Export:** pages as PNG, JPEG or SVG, the text as plain text, or a web page.
- **Digital signatures:** sign with a `.p12`/`.pfx` digital ID (PAdES B-B), optionally with a
  trusted timestamp (B-T, desktop app); a panel that checks every signature in a file and
  says what changed after signing.
- **Text editing:** edit a line of text or reflow a paragraph in the PDF's own font,
  including columns, right-to-left scripts and Chinese, Japanese and Korean text. Clicking a
  line of a paragraph that can be edited as a whole opens the paragraph, so added words wrap
  onto the next lines; "Edit just this line" still edits one line. What's typed carries over
  between the two, unless it can't fit the other (a change across lines, say), which is then
  explained. A line edit that would stick out past its paragraph's margin, or off the page,
  says why (a line on its own can't wrap); when the paragraph can be edited as a whole, it
  offers to flow the text into the paragraph instead.
- **Quality:** a fuzzer for damaged and hostile files, an accessibility pass (keyboard,
  screen readers, contrast), a performance pass (startup, large files, memory) and offline
  use of the web app after one visit.
- **Desktop app for Windows:** a per-user installer that shows the licence, adds a Start menu
  entry and opens PDFs ("Open with"); uninstalling leaves your files alone. The app can look
  for updates if you agree to it, and only downloads one when you ask. Not yet tried on a
  real Windows PC; updates work only once the project's updater key is set up.
- **Word, Excel and PowerPoint to PDF (desktop app on Windows):** open a `.docx`, `.xlsx`,
  `.pptx` (or older or OpenDocument) file and it's converted with the Microsoft Office
  installed on the PC, offline, then opened as a new unsaved PDF. Office runs in the background with
  macros off; conversions can be cancelled and stop after 5 minutes; password-protected or
  damaged files, and Office not being installed, each get their own message. Nothing is
  uploaded. Dropping files on the desktop app's window now reaches the app on Windows too. Not
  yet tried on a real Windows PC.
- **Office conversion doesn't follow links (desktop app on Windows, 2007 and later
  files):** before Office opens the temporary copy of a `.docx`, `.xlsx` or `.pptx` file (or
  their macro and `.ppsx` variants, also when renamed), PDFoctopus points its links to other
  files and websites at nothing, stops Excel data connections and pivot tables refreshing, and
  stops linked objects updating, so Office uses what the file has saved. Hyperlinks are kept.
  Not cleaned yet: older formats, RTF and OpenDocument files; `.xlsb` connections and pivot
  caches (only its links are cleaned); Word field codes such as `INCLUDETEXT` (Word's link and
  field options still apply); links inside embedded objects or SVG pictures; and formulas that
  fetch data, such as `WEBSERVICE` (see `docs/PRIVACY.md`). Not yet tried on a real Windows PC.
- **PDF to Word, beta (web app):** Export → "Word document (beta)" saves the chosen pages
  as a `.docx` (or an OpenDocument `.odt`) with text you can edit, made on PDFoctopus's
  conversion server once you agree. Tables and complex layouts may come through as plain text
  or only approximately. Pictures are kept (as PNG). The desktop app shows the option greyed
  out for now: it made them with a second copy of the PDF engine that made the download several
  megabytes bigger, and gets them back, made on your computer, with the app's own engine.
- **Smaller downloads:** the desktop app is built for size and carries one copy of the PDF
  engine and one HTTP client instead of two; the PDF engine is our own PDF-only build, 2.2 MB
  instead of 3.5 MB as the site serves it (brotli), with the font for Chinese, Japanese and
  Korean text downloaded only when a PDF needs it; the signature fonts and the landing page's fonts and screenshots are
  smaller.
- **Help and privacy:** a user guide with an FAQ (`docs/user-guide.md`) and a privacy
  statement (`docs/PRIVACY.md`) saying what stays on your device and what uses the network,
  and when. The app's footer links to both; in the desktop app, its links open in the default
  browser.
