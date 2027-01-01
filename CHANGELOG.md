# Changelog

All notable changes to PDFoctopus are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). The release workflow takes a
release's notes from its section below (see [RELEASING.md](./RELEASING.md)).

## [Unreleased]

## [0.1.3] - 2027-01-01

### Added

- **Several documents at once, in tabs:** open more than one PDF and each gets a tab, with its own
  undo history, page and zoom. Choose or drop several files together, or open one while another is
  open. The tabs only show when there are two or more. In the desktop app, a PDF you double-click
  opens as a tab in the window that's already there.
- **Recent files** on the start screen: open them again, pin the ones you use most, or remove them.
  The list keeps where files are, never what's in them, and stays on your device. It's on in the
  desktop app, with an off switch. In the browser it asks you once and is off until you say yes, and offered only
  where the browser can open a file again: Chrome, Edge and most other browsers built on Chromium,
  not Firefox or Safari.
- **Print** (under More, or Ctrl+P): the document as it is now, unsaved changes too, with all pages,
  this page, or the ones you type.
- **Save by itself** (under More), off until you turn it on: changes are saved a few seconds after
  you make them, to a file you've already saved or opened. Signed files, redactions and passwords
  still wait for you to press Save.
- **What's new:** after an update, the start screen opens with the new features and a way to try them.
  Read it again with **What's new** in the footer.

### Changed

- **New versions are easier to see:** a pop-up on the start screen, or a card in the corner while
  you're working on a document. It was a line of text under the top bar.
- **Save in the desktop app writes to the file you opened**, without asking where. **Save as** makes
  a copy. It still asks when saving would replace the whole file, as after redacting, and when
  another program has changed the file since you opened it.
- **Safer saving in the desktop app:** the new file is written in full before it takes the old one's
  place, so a crash or a full disk while saving can't damage your file.

### Fixed

- **Files with very long chains**, such as more than about 6,000 bookmarks on one level, can be
  compressed, redacted and given a password again.
- **Questions in the Windows app start on "No":** pressing Enter too soon no longer loses unsaved
  changes or replaces another program's.
- **Windows app:** no more sideways scrollbar at "Fit width" on screens with scaling, such as 150%.
- **Linux AppImage:** a PDF given by a relative path on the command line opens. Before, you got the
  start screen.

## [0.1.2] - 2026-12-30

### Fixed

- **Word export:** words with joined letters, like "difference" in PDFs made with LaTeX, no longer
  get a gap in the middle.
- **Keyboard after choosing a file (Windows app):** you can type a password or use shortcuts straight
  after picking a file. Before, the keyboard could do nothing until you clicked in the window.
- **Typed signatures:** the previews no longer cut off the edges of the letters.
- **Linux packages:** the largest icon is installed in the right folder.
- **Find an action:** the outline around the search box now follows the rounded corners of its
  window instead of being cut off.
- **Damaged PDFs:** several kinds of damaged or deliberately broken files could crash or freeze the
  PDF engine while showing a page, undoing or saving. They now open safely, or you get a message
  saying what's wrong. One side effect: a file whose contents are linked in a very long chain, such
  as more than about 6,000 bookmarks on one level, can't be compressed, redacted or given a
  password. Ordinary saving still works.
- **Saving in the Linux AppImage:** the Save window now starts in Documents (or your home folder).
  It used to start in a temporary folder inside the app, where saving failed or the file could be
  deleted later.
- **Linux app:** pressing or letting go of a key at the moment the app closes, as with Alt+F4, could
  crash it. Files that were already saved weren't affected.

## [0.1.1] - 2026-12-24

### Changed

- **Downloads start straight away:** the website's download page now gives you the file itself
  (the Windows installer, or the AppImage, `.deb` or `.rpm` for Linux) instead of sending you to
  GitHub.

### Fixed

- **Word export:** line breaks are kept. Before, headings could run into the paragraph below and
  list items could join up.
- **Linux package name:** the `.deb` and `.rpm` package is now called `pdfoctopus`. In 0.1.0 it
  was `pd-foctopus` by mistake; installing this version replaces it. If you had made PDFoctopus
  your default PDF app or pinned it, you may need to do that again.
- **Linux app:** the text in the zoom menu is no longer cut off at the bottom.
- The home page no longer scrolls sideways on small phones.

### Known issues

- On Fedora, the AppImage crashed twice while closing in our tests, after the file was saved. We
  haven't found the cause yet. The `.rpm` didn't do it.

## [0.1.0] - 2026-12-24

The first release. The Windows installer isn't code-signed yet, so Windows may warn that the
publisher is unknown (see the [code signing policy](https://pdfoctopus.app/code-signing/)).

### Added

- **Website:** a landing page at `pdfoctopus.app`. The web app moved to
  `pdfoctopus.app/app/`; an app installed from the old address moves with it.
- **Viewer and page tools:** open, view and search PDFs; rotate, delete, move, insert, merge,
  extract and split pages, with undo and redo. Copied pages keep their signatures drawn or
  typed on them, notes, links, form answers and bookmarks. Saving adds the changes to the end of the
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
  for updates if you agree to it, and only downloads one when you ask.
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
- **PDF to Word, beta:** Export → "Word document (beta)" saves the chosen pages as a `.docx`
  (or an OpenDocument `.odt`) with text you can edit, made on your device by the app's own PDF
  engine, in the web app and the desktop app: nothing is uploaded. Tables and complex layouts
  may come through as plain text or only approximately. Pictures are kept (as PNG), sized to
  fit the page. Hebrew and Arabic come out in the order they're read.
- **Smaller downloads:** the desktop app is built for size and carries one copy of the PDF
  engine and one HTTP client instead of two; the PDF engine is our own PDF-only build, 2.2 MB
  instead of 3.5 MB as the site serves it (brotli), with the font for Chinese, Japanese and
  Korean text downloaded only when a PDF needs it; the signature fonts and the landing page's fonts and screenshots are
  smaller.
- **Dark pages:** a view setting (moon button, More menu, Ctrl+Shift+L) that shows pages as
  light text on dark paper, with photos and logos in their own colours. It only changes what's
  on screen: saving and exporting are unaffected.
- **Unsaved changes survive a crash:** after each edit the app keeps a copy of your work on
  your device (in the browser's private storage, never uploaded). If the tab or app closes
  before you save, it offers to restore it the next time, or when you open the same file again.
  The copy is deleted when you save or discard your changes.
- **Compress to a target size:** the Compress dialog shows what takes up the space in a file
  (pictures, fonts, page content, forms, old saved versions) and can make a copy smaller than
  a size you choose, using the least lossy setting that fits.
- **Redaction checks itself:** after applying, every redacted page is read back; if any
  letter, picture pixel or mark is left under a redacted area, the redaction is undone and
  you're told. Text in the hidden text layer of scanned pages is removed too. "Redact all" can
  mark email addresses, phone numbers, IBANs, card numbers, dates and web addresses.
- **Text edits check themselves:** every line or paragraph edit is checked before it's kept
  (what you typed is really drawn and reads back as typed, and nothing else on the page
  changed); if not, the page is put back and the app says why. A line drawn in more than one
  colour keeps each part's colour.
- **Desktop app for Linux:** AppImage, `.deb` and `.rpm` packages for x86_64. The AppImage
  updates itself like the Windows app. Office conversion is Windows only for now.
- **Command line and MCP server:** `pdfoctopus` (`packages/cli`) runs the same PDF engine
  from a terminal or for AI agents: information, text, search, render, page tools,
  annotations, forms, redaction, compression, passwords and text edits, with JSON output.
  Changes are written only where you say, incrementally where possible.
- **Help and privacy:** a user guide with an FAQ (`docs/user-guide.md`) and a privacy
  statement (`docs/PRIVACY.md`) saying what stays on your device and what uses the network,
  and when. The app's footer links to both; in the desktop app, its links open in the default
  browser.
