# Manual tests

Checks that can't run in CI and need a person. Tick a box (`- [x]`) once it passes. If one
fails, write down what happened (file, browser, what you did) under **Problems found**.

Use the live app at <https://pdfoctopus.app/app/> (also check <https://www.pdfoctopus.app/app/>;
it updates when `main` changes). Test files are in [`fixtures/`](./fixtures); `fixtures/generated/` has small ones
to start with.

New features add their checks here as they're built, so this list is the whole backlog of
hand tests: work down it in any order. The ones that matter most, because nothing automated
can do them, are opening and printing saved files in **Adobe Acrobat Reader**, and anything
on the **desktop app** or a **phone**.

## Needs you

Things only the project owner can do or decide. The code uses the default named in each until
then.

- (2026-11-19) **Check our certificate signatures in Adobe Acrobat Reader** (the Phase 5 exit
  criteria): see [Phase 5: certificate signing](#phase-5-certificate-signing). Until a real
  certificate is used, Acrobat shows the signature as made by an unknown identity; trusting
  `fixtures/trust/pdfoctopus-test-signing-ca.pem` in Acrobat (Preferences → Signatures →
  Identities & Trusted Certificates → Import) should make it "valid".
- (2026-11-19) **A real digital ID for a final check** (optional): a `.p12` / `.pfx` from a
  certificate provider on Adobe's trust list (AATL), or a free personal one, to check a
  signature shows as valid in Acrobat without trusting anything by hand. Never commit it.
- (2026-12-24) **Back up the updater key** and its password (both are in `~/.tauri` on the
  owner's PC). Without them, installed copies can never be updated.
- (2026-12-24) **Apply to SignPath** once 0.1.0 is published. Step by step in
  [RELEASING.md](./RELEASING.md).

Decided (no action needed):

- (2026-12-05) **Desktop update checks are opt-in**: the app asks once, at first start,
  whether to look for updates when it starts, and looks for nothing until it's answered (no
  means never, apart from the footer's "Check for updates"). A check sends no file, but it
  tells GitHub that this computer runs PDFoctopus, and telemetry is still undecided, so the
  user decides, as with trusted timestamps. Downloading and installing always need a click.
  Switching to "on by default" would be a one-line change in `desktopUpdate.ts`; say so if
  you want it.
- (2026-12-05) **NSIS installer only, no MSI**: Tauri's MSI installs for all users (Program
  Files, admin rights), and two installers would fight over the same app. The NSIS installer
  installs for the current user without admin rights and is what the updater installs. An
  MSI for IT departments can come later.

- (2026-11-20) **Timestamps in the web app**: DigiCert's and Sectigo's timestamp servers don't
  let websites call them (no CORS headers, and DigiCert's is plain http), so the web app shows
  the timestamp option switched off with a note, and timestamps work in the desktop app only.
  Running our own relay for the web app would mean sending the hash through our server; not
  done unless you ask for it.
- (2026-11-26) **Paragraphs that no longer fit**: the default is to warn and let the user
  apply anyway (the extra lines overlap what's below), never to move other content. Lines
  that would run off the page are refused. A paragraph with a bold word can only be edited a
  line at a time for now.
- (2026-11-27) **Joining CJK lines of a paragraph**: Chinese and Japanese lines are joined
  without a space; Korean lines are joined with one (Korean puts spaces between words), so a
  Korean line Chromium broke inside a word gains a space the user can take out. Korean text is
  reflowed at its spaces. Arabic whose font doesn't name its joined forms stays refused rather
  than guessed.
- (2026-11-26) **Stand-in font for edited text**: when a line's embedded font lacks a
  character, the standard Helvetica, Times or Courier is used, not embedded (every PDF reader
  has them, and the file stays small). A PDF/A file edited that way is no longer strictly PDF/A;
  embedding a font instead can come later if that matters.
- (2026-11-20) **Trusting signers**: the browser has no list of trusted certificates, so the
  Signatures panel shows who signed as their certificate says and that the identity isn't
  verified. A later PR can let people mark certificates as trusted (kept on their device).

## Phase 1: page tools and saving

These close the last Phase 1 exit criterion in [PHASES.md](./PHASES.md).

### Already checked

- [x] Open a PDF, scroll through it and save it (2026-11-10)

### Page tools (web app)

Open `fixtures/generated/contract-libreoffice.pdf` (or any PDF with a few pages), then:

- [ ] **Select:** click a thumbnail, Ctrl-click (Cmd on a Mac) another, Shift-click a range,
      Ctrl+A for all, Escape to clear
- [ ] **Rotate** left and right: the page and its thumbnail both turn
- [ ] **Delete** a page with the button, and with the Delete key in the page list
- [ ] **Drag to reorder:** drag a page (and a selection of pages) to a new place; the purple
      line shows where they'll land
- [ ] **Blank page:** inserted after the current page, the same size as its neighbour
- [ ] **Insert PDF:** add pages from another PDF after the current page
- [ ] **Merge:** add two PDFs at the end, reordering them in the dialog first. Include
      `fixtures/generated/encrypted-aes256.pdf` (password `open-sesame`): it should ask for
      the password
- [ ] **Extract:** select two pages and extract them; the new file has just those pages
- [ ] **Split:** try "Pages" (e.g. `1-2, 3`), "Every 2 pages" and "Every page"; each part
      opens and has the right pages. Run the same split twice into the same folder: the second
      run adds numbered files instead of replacing the first ones
- [ ] **Undo / redo** every tool above, with the buttons and with Ctrl+Z / Ctrl+Y

### Saving

- [ ] **Save** after editing: the first time it asks where to save; the next Save writes to
      the same file without asking (Chrome/Edge)
- [ ] **Save as** always asks
- [ ] The dot next to Save appears after an edit and goes away after saving
- [ ] Opening another PDF with unsaved edits asks first; Cancel keeps your edits
- [ ] Closing the tab with unsaved edits shows the browser's "leave site?" warning

### Open the saved files elsewhere

Take a file you edited with several tools above and saved, and open it in:

- [ ] **Adobe Acrobat Reader**: pages, order and rotation look right, no error messages
- [ ] **Chrome or Edge** PDF viewer
- [ ] **Firefox** PDF viewer
- [ ] **Signed file:** open `fixtures/generated/signed.pdf`, rotate a page, save, and open it
      in Adobe Reader's signature panel. The original signature should still be listed (the
      save only adds to the end of the file). Write down exactly what Reader says about it:
      changing a signed file can be reported as "modified after signing", and that wording
      tells us how Phase 5 should handle it

### Desktop app (Windows)

- [ ] `bun run desktop` opens the app in a native window
- [ ] "Open with" PDFoctopus on a PDF opens it
- [ ] Save writes the file; Split asks for a folder and writes the parts there

## Phase 2: signatures

Open `fixtures/generated/contract-libreoffice.pdf`, then:

- [ ] **Draw:** Sign → Draw with a mouse; on a touch screen or tablet with a finger; with a
      pen (strokes get thicker when you press harder). Undo stroke and Clear work
- [ ] **Type:** your name in each of the three styles, in black and in blue
- [ ] **Upload:** a phone photo of a signature on paper. With "Remove the paper background"
      the paper disappears and the ink stays; without it, the photo is placed as it is
- [ ] **Remember on this device:** the signature is offered under "Saved" next time, also
      after reloading the page; ✕ forgets it. Initials are saved separately from signatures
- [ ] **Initials** and **Date** (today's date, written the way your system writes dates)
- [ ] **Place:** the stamp appears in the middle of what's on screen; drag it, resize it from
      the corner (it keeps its shape), click another spot or another page to move it there;
      arrow keys move it (Shift for bigger steps), + and − resize, Enter applies, Escape cancels
- [ ] **Rotated page:** rotate a page, then sign it: the signature is upright as you see it
- [ ] **Undo / redo** a signature with the buttons and Ctrl+Z / Ctrl+Y
- [ ] **Saved file in Adobe Acrobat Reader:** signature, initials and date show in the right
      places, upright on rotated pages, with see-through backgrounds, and **print**. Reader lists
      them as stamps in the comments panel; they shouldn't be movable there (they're locked)
- [ ] **Saved file in Chrome/Edge** and **Firefox** PDF viewers
- [ ] **File size:** signing adds tens of kilobytes, not megabytes
- [ ] **Signed file:** sign `fixtures/generated/signed.pdf` and check Reader's signature panel
      still lists the original certificate signature (it will say the file changed after signing)

## Phase 2: annotations

Open `fixtures/generated/contract-libreoffice.pdf`, then use each tool in the **Annotate** row:

- [ ] **Highlight, Underline, Strikethrough:** drag across a few words, and across two lines;
      the preview follows the text. On a scanned page (`fixtures/generated/scanned-invoice.pdf`)
      it says there's no text to mark
- [ ] **Pen:** draw with a mouse, a finger and a pen
- [ ] **Rectangle, Ellipse, Line, Arrow:** drag in each direction; try each colour and width
- [ ] **Note:** click, type, then Add (or Ctrl+Enter); Escape cancels. Near the page's right
      and bottom edges the editor stays on the page
- [ ] **Text box:** drag a box (or just click) and type
- [ ] **White-out:** covers what's underneath (it doesn't delete it)
- [ ] **Rotated page:** rotate a page, then use a few tools on it; everything lands where drawn
      and the text box reads the right way up
- [ ] **Undo / redo** each one. Escape closes an open note or text box editor; Escape again
      puts the tool down
- [ ] **Saved file in Adobe Acrobat Reader:** all annotations show in the comments list, the
      note opens with its text, everything prints. Also in **Chrome/Edge** and **Firefox**

### Editing and deleting annotations

Pick the **Select** tool (first in the Annotate row):

- [ ] Click each kind of annotation to select it, including thin lines and a highlight
- [ ] **Move:** drag it; also press and drag in one go on an unselected one; arrow keys move it
      by 1 point (10 with Shift) and never change the page
- [ ] **Resize:** drag the corner of a rectangle, ellipse, text box, white-out box and signature
      (a signature keeps its proportions)
- [ ] **Colour:** change a highlight's, a drawing's and a text box's colour
- [ ] **Text:** Edit text (or double-click, or Enter) on a note and a text box, then Save
- [ ] **Delete:** the Delete button, and the Delete key; a note's pop-up goes with it
- [ ] Undo and redo each change; Escape lets go of the selection, Escape again puts the tool down
- [ ] Open a file signed in an earlier session and delete or move the signature
- [ ] Open a PDF with comments made in **Adobe Acrobat** and move one: it keeps its look
- [ ] **Rotated page:** moving and resizing go the way you drag
- [ ] **Phone:** tap to select, drag the selection; the buttons stay on screen
- [ ] **Saved file in Adobe Acrobat Reader:** the edits are there and nothing else changed

## Phase 2: stamps

- [ ] **Stamp** each preset, and your own text with accents (é, ü); a symbol such as ✓ is
      refused with a message
- [ ] A second line: Today's date, and a name; each colour
- [ ] Place, resize and apply; then select it, move it, resize it and delete it; undo and redo each
- [ ] On a rotated page the stamp reads the right way up
- [ ] **Saved file in Adobe Acrobat Reader:** the stamps look the same, are listed as stamps in
      the comments list (Approved and Draft by their names), and print. Also in
      **Chrome/Edge** and **Firefox**

## Phase 2: images

- [ ] **Image:** a JPEG photo from a phone (taken upright and sideways), a PNG logo with a
      transparent background, a screenshot, a WebP, a GIF, a BMP and an AVIF
- [ ] Drop a picture on the open document: it's placed, and the document stays open
- [ ] Place, resize (proportions kept) and apply; select, move and delete it; undo and redo
- [ ] A very large photo (over 20 megapixels) is accepted and the saved file stays small
- [ ] **Rotated page:** the picture lands where it was dragged and reads the right way up
- [ ] A file that isn't a picture (a text file renamed to .png), picked or dropped, gets a
      message and nothing else happens
- [ ] **Saved file in Adobe Acrobat Reader:** the pictures look right, can be moved there, and
      print. Also in **Chrome/Edge** and **Firefox**

## Phase 2: redaction

Redaction is for removing things for good, so check the results carefully. Use
`fixtures/generated/contract-libreoffice.pdf` (and a real document of your own if you have one).

- [ ] **Redact tool** (Annotate row): drag over a few words and over a picture. Marks show as
      red outlines and nothing is removed yet; Select can move, resize and delete a mark
- [ ] **Search, then Redact all:** every match is marked
- [ ] **Apply redactions:** read the dialog, apply; black boxes replace the marked content, and
      a comment or highlight under a mark is gone. Undo brings everything back; redo removes it.
      After saving, Undo is greyed out: the redaction is final
- [ ] **Save**, then open the saved file in **Adobe Acrobat Reader**, **Chrome/Edge** and
      **Firefox**: search for a redacted word (not found), select and copy the text around a
      black box and paste it somewhere (the redacted words aren't in it), and check that pictures
      under a mark are blacked out, not just covered
- [ ] A mark that only touches the edge of a word: the whole word (or letter) is removed, not
      half of it
- [ ] A mark across a table or a drawn line: the whole line goes (on purpose, so nothing partly
      covered is left), and the rest of the table stays
- [ ] A PDF with comments that have replies (made in Acrobat): redact a comment; its text is
      gone from the saved file, and the reply stays
- [ ] A form PDF with a mark over a form field: Apply refuses with a message about form fields
- [ ] A digitally signed PDF: the dialog warns that signatures will no longer be valid, and
      after saving Acrobat says so
- [ ] Rotated page: the marked area is what gets removed

## Phase 2: filling in forms

Use `fixtures/third-party/py-pdf/012-libreoffice-form_libreoffice-form.pdf` and
`fixtures/public-domain/irs-form-w9.pdf`, and a real form of your own if you have one (a tax
form, a job application).

- [ ] Opening a form PDF says "This PDF has a form" in a message at the side; fields have a light
      purple tint
- [ ] **Text field:** click, type, press Tab: the text stays and the next field has the focus.
      Enter also does in a one-line field; Escape puts back what was there. A long text in a
      small box shrinks or is cut off the way the PDF draws it
- [ ] Type in a field without leaving it, then drop another PDF on the window or close the
      tab: you're warned about unsaved changes
- [ ] **Checkbox** ticks and unticks; **radio buttons:** choosing one turns the others in its
      group off; **dropdown:** pick an option
- [ ] Type in a text field and press **Ctrl+S** without leaving it: the saved file has the text.
      Type, then **Escape**: the old text comes back and nothing is saved. Type, scroll several
      pages away and back: the text is still there
- [ ] A dropdown that also takes typed answers (Acrobat's "Allow user to enter custom text"):
      you can type an answer or pick one of the options
- [ ] **Undo/redo** (Ctrl+Z, Ctrl+Y) step through each field change
- [ ] **Save**, then open the saved file in **Adobe Acrobat Reader**, **Chrome/Edge** and
      **Firefox**: every value is there and can still be changed
- [ ] **IRS W-9:** fill in the name; the message says the XFA copy was removed. Open the
      saved file in **Adobe Acrobat Reader**: it shows your values (not an empty form) and no
      warning about the form being changed
- [ ] **Flatten form:** read the dialog, flatten; the values stay, the fields can't be clicked
      any more, and the saved file shows them in Acrobat as plain page content (no form). Undo
      brings the fields back
- [ ] A form field under a redaction mark: Apply asks you to flatten the form first; after
      flattening, Apply removes the field's text
- [ ] **Keyboard only:** Tab moves through the fields; Space ticks a checkbox
- [ ] **Phone or tablet:** tapping a field opens the keyboard, and the page still scrolls when
      dragged between fields
- [ ] A PDF whose form is only XFA (some older government forms, which show "Please wait…" in
      other viewers): opening it shows a warning that it can't be filled in
- [ ] Zoomed in and out, and on a rotated page: the inputs sit over the boxes on the page

## Phase 2: building forms

Use `fixtures/generated/contract-libreoffice.pdf` (no form) and
`fixtures/third-party/py-pdf/012-libreoffice-form_libreoffice-form.pdf` (has one).

- [ ] **Form row:** pick **Text field** and drag a box; the dialog suggests a name. Add it. Do
      the same with a click instead of a drag (a box of the usual size)
- [ ] Add a **Checkbox**, two **Radio buttons** in one group (the second one offers the same
      group name), a **Dropdown** with three options and a default, a **Date** and a
      **Signature field**
- [ ] A name that's already used: the dialog says so and stays open
- [ ] **Edit fields:** every field is outlined; click one, rename it, tick Required, Save. Change
      a dropdown's options. Delete a field. Undo and redo each change
- [ ] Press Escape (or pick the tool again) to put a form tool down; the new fields (all but the
      signature field, which is signed in an app that supports digital signatures) can then be
      filled in as usual
- [ ] **Save**, then open the file in **Adobe Acrobat Reader**, **Chrome/Edge** and **Firefox**:
      every field is there and can be filled in, radio buttons in a group turn each other off,
      the dropdown offers its options, required fields are marked (Acrobat outlines them in
      red), and the date field in Acrobat takes a date like 2026-11-19
- [ ] **Signature field** in Acrobat: it offers to sign there
- [ ] Add a field to the form that already has fields; open the saved file in Acrobat: the old
      fields still work
- [ ] On a rotated page, the field goes where it was drawn
- [ ] **Phone or tablet:** drawing a field's box with a finger works, and the Form row shows all
      six field tools and **Edit fields**; the field dialog fits the screen

## Phase 3: passwords and permissions

Use any PDF, e.g. `fixtures/generated/contract-libreoffice.pdf`.

- [ ] **Password** (page tools row): tick "Require a password to open", type it twice,
      Protect, Save. The button shows a lock
- [ ] Open the saved file in **Adobe Acrobat Reader**, **Chrome/Edge** and **Firefox**: each
      asks for the password, refuses a wrong one, and opens with the right one. In Acrobat,
      File → Properties → Security says AES 256-bit
- [ ] Protect with only "Limit what people can do": untick Copy and Change the content, set a
      permissions password, Save. In Acrobat the file opens without a password, copying is
      blocked, and Security shows the limits
- [ ] Both: an open password and limits. In Acrobat the open password opens it with the
      limits; the permissions password opens it with none
- [ ] Reopen the limited file in PDFoctopus: Password asks for the permissions password
      first; a wrong one is refused. With the right one, **Remove password**, Save: the file
      opens anywhere without a password
- [ ] A password with accents or another alphabet (e.g. "Pässwörd") works in Acrobat
- [ ] Undo (Ctrl+Z) after setting a password and before saving: the file saves without one
- [ ] Edit a protected file (rotate a page) and save: it still asks for the password
- [ ] A digitally signed PDF: the dialog warns signatures stop being valid; Acrobat agrees after
      saving

## Phase 3: compress

Use a PDF with photos (a scanned document, a brochure, a phone photo turned into a PDF) and a
text-only one (`fixtures/generated/contract-libreoffice.pdf`).

- [ ] **Compress** (page tools row): try each preset. The dialog shows the size now and the
      compressed size; a text-only file may say it can't be made smaller
- [ ] **Save compressed copy**: it's saved as "name (compressed).pdf"; the open file isn't
      changed (its title bar and Save behave as before)
- [ ] Open the compressed copies in **Adobe Acrobat Reader**, **Chrome/Edge** and **Firefox**:
      every page looks right; photos are a little softer with Smallest, and text, links and
      form fields still work
- [ ] Print a page from the Balanced copy: photos look fine on paper
- [ ] A big scan (100+ pages): compressing finishes (it may take a while) and the app stays
      responsive enough to show it's working
- [ ] A file with a password: Compress says to remove the password or set a new one first;
      after setting a new password, the compressed copy asks for it

## Phase 3: create

- [ ] **New** (top bar) → Blank pages: 3 A4 pages, then 1 landscape Letter page. The page
      sizes are right (Properties, or Acrobat's Document Properties)
- [ ] **Pictures:** add three photos from your phone (one portrait, one landscape), reorder them
      with the arrows, Create. Each photo is the right way up and on its own page, in order.
      Try "Each page the size of its picture" too
- [ ] **Text:** paste a few paragraphs with accents and another alphabet (Greek, Chinese,
      Arabic); open a .txt file. Long text flows onto more pages
- [ ] **Markdown:** open a README.md (e.g. this project's): headings, lists, code and tables
      look right; links work in the saved PDF
- [ ] **HTML:** open a saved web page (.html): text and simple styling come through; pictures
      from the web don't (that's on purpose)
- [ ] The new PDF isn't saved: closing the tab warns; Save asks where to put it. Making another
      new PDF with unsaved changes asks first
- [ ] Open the saved new PDFs in **Adobe Acrobat Reader**, **Chrome/Edge** and **Firefox**
- [ ] **Phone:** New works, and the dialog fits the screen

## Phase 4: export (PDF to pictures and text)

- [ ] **Export** (top bar) → PNG, all pages of a few-page PDF: a ZIP with one picture per page,
      in order; the pictures open in your photo viewer and look like the pages
- [ ] JPEG at 300 dpi, one page: a single .jpg; it's sharp when zoomed in. Low quality makes a
      smaller file
- [ ] **Plain text** from a contract or letter: the text reads in the right order. From a
      scanned PDF: little or nothing (expected, there's no OCR)
- [ ] **Web page (HTML):** open the .html in your browser: each page is a white sheet with the
      text in place; pictures are there
- [ ] **SVG:** opens in the browser and in Inkscape or Illustrator, and stays sharp when
      zoomed
- [ ] Pages "2-3, 5" exports just those; select pages in the sidebar first and "The selected
      pages" is offered
- [ ] Unsaved changes (rotate a page, add a highlight) are in the export
- [ ] A long PDF (e.g. 300 pages at 300 dpi): the progress counts up, **Stop** stops it, and
      nothing is saved
- [ ] A PDF that doesn't allow copying (Password → untick "Copy text and pictures", save,
      reopen): Export says to unlock the permissions first
- [ ] In Chrome/Edge the save dialog offers the right kind of file (.zip, .png, .txt…); in
      Firefox and Safari it downloads
- [ ] **Desktop app:** the save dialog lets you choose where the file goes
- [ ] The top bar is still one line at your usual window size, before and after a search

## Phase 4: Office to PDF (desktop)

CI can't run Office: the COM code is built and type-checked on Windows in CI, and everything
around it is unit-tested on Linux, but no conversion has run yet. Use a real Windows 10 or 11
PC with Microsoft 365 or Office 2016 or later, and the desktop app (`bun run desktop`, or an
installer from the release dry run). Keep Task Manager open on the Details tab, sorted by name,
to watch WINWORD.EXE, EXCEL.EXE and POWERPNT.EXE. Afterwards, `%TEMP%` should have no
`pdfoctopus-office-*` folder left.

- [ ] **Word:** open a `.docx` with headings, a table, pictures and a footnote. A window says
      it's converting with Microsoft Word; the PDF opens as a new unsaved document named after
      the file; it looks like Word's own "Save as PDF"; the headings are bookmarks. No Word
      window or dialog appears at any point, and WINWORD.EXE is gone from Task Manager once
      the PDF has opened. If Word's File → Options → Advanced → "Update automatic links at
      open" was ticked, it still is afterwards
- [ ] The same for `.doc`, `.rtf`, `.odt` and a `.docm`
- [ ] **Excel:** a `.xlsx` with several sheets, one with a print area: every sheet is in the
      PDF, the print area respected. Then `.xls`, `.xlsb`, `.ods` and a `.xlsm`
- [ ] **PowerPoint:** a `.pptx` with pictures and speaker notes (one slide per page, no
      notes). Then `.ppt`, `.ppsx`, `.odp` and a `.pptm`
- [ ] **PowerPoint already open** with a presentation: converting a `.pptx` says to close
      PowerPoint first, and the open presentation is untouched (PowerPoint isn't closed)
- [ ] **Word or Excel already open** with an unsaved document: converting works (Word and
      Excel normally start a separate copy for PDFoctopus) or says to close it first; note
      which. Either way the open document and window are untouched
- [ ] **Saving:** Save asks where to put the PDF (suggesting "Name.pdf"); the original
      Office file's modified date doesn't change; no `~$name.docx` lock file appears next to it
- [ ] **Password-protected** (File → Info → Protect → Encrypt with Password) `.docx`, `.xlsx`
      and `.pptx`: each says it's protected with a password, at once, without Office asking for
      one. Then an old-format `.doc` and `.xls` with a password, and a `.docx` with only a
      "password to modify": the old ones say "protected" (Office refuses the dummy password);
      for the modify-only one, note whether it converts or says "protected"
- [ ] **Corrupt:** a text file renamed to `.docx`; a `.xlsx` cut in half (copy the first
      half of its bytes); a `.pptx` with random bytes: each says the file may be damaged, and
      no Office process is left behind
- [ ] **Macros:** a `.docm` and a `.xlsm` whose `AutoOpen` / `Workbook_Open` macro shows a
      message box or writes a file: no message box, no file written, no macro warning bar, and
      the conversion finishes
- [ ] **Links:** a Word file linked to an Excel file that has moved, and an Excel file with
      external links: no "update links?" question; the conversion finishes
- [ ] **Large file:** a 100+ page Word document with pictures, and a 200-slide deck: the
      waiting window stays up, the rest of the app stays responsive (the window can be moved
      and resized), and the PDF opens. Note how long it took
- [ ] **Cancel:** start a large conversion, then **Cancel** (and once, Escape): it says the
      conversion was cancelled within a few seconds, the Office process is gone, and a new
      conversion can start
- [ ] **Timeout** (developers): set `TIME_LIMIT` in `office/mod.rs` to 30 seconds and convert a
      large file: it says Office "took longer than 30 seconds", and the Office process is
      ended. Start another conversion at once: it works (or says one is still stopping, then
      works a few seconds later)
- [ ] **PowerPoint opened during a conversion:** start converting a large `.pptx`, then open
      another presentation in PowerPoint and edit it: when the conversion ends (or is
      cancelled), your presentation and PowerPoint stay open
- [ ] **Links are cut (2007+ files):** make one file of each kind below, with each link
      pointing at a web server you can watch (Fiddler, or a small local server on another PC)
      and, once, at a shared folder on another PC. Convert each with Resource Monitor →
      Network (filter on WINWORD.EXE / EXCEL.EXE / POWERPNT.EXE) or Fiddler running: no
      request reaches the server or the share, no "update links?" or repair question appears,
      and the conversion finishes
  - [ ] `.docx`: a picture inserted with **Insert → Pictures → Link to File** (only linked),
        one with **Insert and Link** (linked and saved), a linked Excel range (**Paste
        Special → Paste link**), and a template attached from a web address (**Developer →
        Document Template**). The linked-and-saved picture and the Excel range show their
        saved copy in the PDF; the only-linked picture is empty (a box or red cross)
  - [ ] `.xlsx`: a data connection to a web page or database with **Refresh data when opening
        the file** and **Refresh every 1 minute** ticked, a pivot table on it with **Refresh
        data when opening the file**, and a formula linked to another workbook on the share.
        The PDF shows the saved values
  - [ ] `.pptx`: a linked Excel chart or worksheet (**Paste Special → Paste link**) with
        automatic update, and a video linked from the web. The chart shows its saved picture
  - [ ] Hyperlinks in each (to a web page and to a file): still clickable in the PDF, and
        nothing was fetched while converting
  - [ ] The original files are unchanged (same modified date and size), and opening them in
        Office afterwards still shows every link
- [ ] **Links not cut (older formats):** the same Excel connection and PowerPoint linked chart
      saved as `.xls` and `.ppt`: note whether anything reaches the network (these aren't
      cleaned; Word's link options and Excel's "don't update links" still apply)
- [ ] **Renamed:** the `.docx` with the linked picture renamed to `.doc`: still no request
      (it's cleaned by what's inside, not its name)
- [ ] **Cancel while cleaning:** a large `.xlsx` (100+ MB): press Cancel right away; it says
      cancelled within a few seconds, and Office never starts
- [ ] **A damaged 2007+ file** (a `.docx` with a linked picture, its
      `word/_rels/document.xml.rels` edited into broken XML): says it couldn't be checked for
      links, and Office isn't started
- [ ] **Office not installed** (a PC or VM without Office, or a user without it): the Open
      dialog offers only PDFs; dropping a `.docx` says Microsoft Word isn't installed. With
      only Word installed, the Open dialog offers Word files only and a `.xlsx` says Excel
      isn't installed
- [ ] **32-bit Office** on 64-bit Windows: converts, and the Open dialog lists its files
- [ ] **Drag and drop:** dropping a PDF opens it; dropping a `.docx` converts it; dropping a
      picture on an open PDF still places it (Tauri's own drag and drop is now off)
- [ ] **Open with:** in File Explorer, right-click a `.docx` → Open with → Choose another app
      → PDFoctopus: the app starts and converts it
- [ ] **Unsaved changes:** with an edited PDF open, opening a `.docx` asks first; Cancel keeps
      the edited PDF
- [ ] **Network:** with the network off (airplane mode), conversions still work
- [ ] **Non-English Office** (if you have one): a password-protected and a damaged file still
      get the right message
- [ ] **Web app:** dropping a `.docx` on the web app says conversion needs the desktop app for
      now, and the browser's network tab shows no request

## Phase 4: PDF to Word, beta

Made on the device in both apps (PHASES.md, Next up #32). Do these in the web app and in the
desktop app on Windows.

- [ ] **Export → Word document (beta)** on `fixtures/generated/contract-chromium.pdf`: no
      dialog asks to send anything, and the browser's network tab shows no upload. The
      progress says "page 1 of 2", then the save dialog suggests `contract-chromium.docx`,
      and the file opens in **Word** and **LibreOffice Writer**, with the text in order and
      its headings bold
- [ ] **Offline:** with the network off (web app installed or loaded once), it still works
- [ ] `fixtures/generated/invoice.pdf`: the table comes through as plain paragraphs (expected,
      the note says so); nothing is missing
- [ ] **Pictures:** `fixtures/generated/scanned-invoice.pdf` and a PDF with photos and a logo:
      the pictures show in Word (no red cross or "can't be displayed"), in the right places
      and at their size; the scan fits on one page
- [ ] **File type → OpenDocument (.odt):** saves an `.odt` that opens in LibreOffice and Word
- [ ] **Pages:** "2-3" converts just those; "The selected pages" too
- [ ] **Unsaved changes** (rotate a page, delete one) are in the document; the open PDF isn't
      changed or marked as saved
- [ ] **A password-protected PDF** (`fixtures/generated/encrypted-aes256.pdf`, password
      `open-sesame`): once opened, it converts (the document has no password)
- [ ] **Stop** while it's being made (a PDF of 50 pages or more): "Export stopped. Nothing was
      saved."

## Page labels

- [ ] Open a PDF whose pages are numbered "i, ii, iii, 1, 2, 3…" (many books and reports;
      the page box in the top bar shows the label). Delete page "ii": the pages now read
      "i, ii, 1, 2…". Undo brings back "i, ii, iii"
- [ ] Move the last page to the front: it keeps its style (a number among the numbers), and
      both sections count up in order
- [ ] Insert a blank page in the middle of the numbered pages: it gets the next number
- [ ] Save, and open the file in Acrobat Reader: its page box shows the same labels
- [ ] A PDF without labels: move and insert pages, and the page box shows plain numbers
      (1, 2, 3), never "1, 1, 2"

## Phase 5: certificate signing

Use the test IDs in [`fixtures/test-ids`](./fixtures/test-ids) (password `test-only`; test keys
only) or your own `.p12` / `.pfx`, and any PDF, e.g. `fixtures/generated/invoice.pdf`. To make
Acrobat trust the test IDs, import `fixtures/trust/pdfoctopus-test-signing-ca.pem` in Acrobat
(Preferences → Signatures → Identities & Trusted Certificates → Import) and tick "Use this
certificate as a trusted root"; remove it again afterwards.

- [ ] **Sign** (page tools row) → **Digital ID**: choose `test-signer-rsa.p12`, type the
      password, **Open digital ID**. The dialog shows "Test Signer RSA" and who issued it
- [ ] A wrong password says "The password is wrong."
- [ ] Add a reason, **Place signature**, drag the box into place, **Apply**, **Save**. The box
      shows the name, date and reason
- [ ] Open the saved file in **Adobe Acrobat Reader**: the signature panel shows the signature
      as **valid** ("Signed and all signatures are valid"), the document not changed since it
      was signed, and the certificate details (Test Signer RSA, issued by PDFoctopus Test
      Signing CA)
- [ ] Without trusting the test CA, Acrobat says the signer's identity is unknown but the
      document hasn't been changed (that's expected for an untrusted certificate)
- [ ] **Sign twice:** reopen the signed file in PDFoctopus, sign again with
      `test-signer-ec.p12` in another place, save. In Acrobat, **both** signatures are valid,
      and the first says the document was changed after it (by the second signature), which is
      allowed
- [ ] Signing an empty signature field: add one with **Signature field** (Form row), save,
      reopen, then **Sign** → **Digital ID** offers "In the field …". Sign it: the field shows the
      signature, and Acrobat shows it as valid
- [ ] Add a note after signing and save: Acrobat still shows the signature as valid, with a
      change made after signing
- [ ] Edits made before signing are in the signed version (Acrobat's "View signed version")
- [ ] Undo doesn't remove the signature; closing without saving does (the app asks first)
- [ ] After redacting, or with a password change waiting, signing is refused with a message
      saying what to do
- [ ] A real digital ID from a certificate provider (if you have one): Acrobat shows the
      signature as valid without trusting anything by hand
- [ ] Open the signed files in **Chrome/Edge** and **Firefox**: they open and show the box
- [ ] **Phone:** the Digital ID tab fits the screen; signing works

## Phase 5: signature panel

Open the signed files in `fixtures/generated/` and `fixtures/public-domain/`. A banner under the
toolbar says who signed and whether the signatures are intact; **Signatures** in the banner
lists each one.

- [ ] `signed.pdf`: green banner, "Signed by Test Signer One. Signature intact." The panel
      shows the reason, place, time, "The whole file, 1 page" and the certificate chain
- [ ] `signed-twice.pdf` and `signed-by-pdfoctopus-twice.pdf`: both signatures intact; the
      first says "More signatures were added after it" and covers version 2 of 3
- [ ] `signed-then-annotated.pdf`: amber banner, "comments or mark-up were added or changed
      after it was signed"
- [ ] `signed-tampered.pdf`: red banner, "signature is broken", and the panel says the signed
      part of the file was altered
- [ ] `gpo-public-law-118-1-signed.pdf`: intact, signed by the U.S. Government Publishing
      Office, chain up to DigiCert Assured ID Root CA
- [ ] An unsigned file (`invoice.pdf`) shows no banner
- [ ] Sign `invoice.pdf` with a test ID (Digital ID tab): the banner appears straight away and
      the panel lists the new signature as intact. Save, reopen: still intact
- [ ] After signing, add a note and save, then reopen: amber banner (comments added later)
- [ ] The panel always says the signer's identity isn't verified (no trust list yet)
- [ ] Compare with **Adobe Acrobat Reader**'s signature panel for the same files: the same
      signatures are intact or broken, and the same ones were changed after signing
- [ ] **Phone:** the banner and the panel fit the screen

## Phase 5: timestamps and older digital IDs

Test IDs as above (password `test-only`).

- [x] Web app (Chromium): `test-signer-3des.p12` and `test-signer-rc2.p12` open and show "Test
      Signer RSA"; signing with the RC2 one gives an intact signature (2026-11-20)
- [x] Web app: "Add a trusted timestamp" is switched off, with the note that timestamps are in
      the desktop app (2026-11-20)
- [ ] An old `.p12` exported from **Windows** (Certificate Manager → Export, "TripleDES-SHA1")
      or **macOS** Keychain Access opens, signs, and Acrobat shows the signature as valid
- [ ] **Desktop app:** tick "Add a trusted timestamp" (DigiCert), sign, save. The message
      says "timestamped by DigiCert's timestamp server"; the Signatures panel shows
      "Timestamped by DigiCert … at …"
- [ ] Desktop app: choose Sectigo, close and reopen the dialog: Sectigo is still chosen; sign
      and check the panel the same way
- [ ] Desktop app, offline (Wi-Fi off): signing with a timestamp says the server couldn't be
      reached and asks whether to sign without one; Cancel leaves the file unsigned, OK signs
      without a timestamp
- [ ] Open the timestamped file in **Adobe Acrobat Reader**: the signature panel says it
      includes an embedded timestamp from DigiCert (or Sectigo), and the signing time is from
      the timestamp

## Phase 6: single-line text edits

Open `fixtures/generated/invoice.pdf`, then **Edit text** (start of the Annotate row).

- [ ] Every line of text has a purple box; hovering one shows "Edit …"
- [ ] Click "Riverton 98765", change it to "Riverton 12345", press **Enter**: the line changes
      in the same font, size and colour, and nothing else on the page moves
- [ ] Click a line and press **Escape**: nothing changes, and the tool stays on
- [ ] Change "7 Sample Road" to "7 Ünique Röad": a dialog says the font doesn't include "Ü" and
      "ö" and that Helvetica will be used; **Change it** makes the change
- [ ] Make "Description" (table header) much longer: a dialog warns it runs into what's next
- [ ] Undo (Ctrl+Z) and redo (Ctrl+Y) each edit
- [ ] Save, reopen: the new text is there, and **Adobe Acrobat Reader**, **Chrome/Edge** and
      **Firefox** show the same; selecting or searching the new text finds it
- [ ] `contract-libreoffice.pdf` and `contract-chromium.pdf`: edit a line of a paragraph (it
      won't flow onto the next line; it starts where the line did)
- [ ] `cjk-text.pdf`: every line is grey and dashed; clicking one says CJK text can't be
      edited yet
- [ ] A scanned file with searchable text (`third-party/internet-archive/`): lines say the text
      is invisible
- [ ] `restricted-permissions.pdf`: lines say the file doesn't allow changes; after unlocking
      with `owner-secret` (Password), they can be edited
- [ ] `signed.pdf`: the first edit warns that it will show as a change after signing; the
      signature panel says the file was changed after signing once it's saved and reopened
- [ ] **?** next to Edit text explains what can and can't be edited
- [ ] A rotated page (rotate it first): its lines can still be edited, and the text box is
      turned the same way
- [ ] **Phone:** tapping a line opens the text box; the on-screen keyboard's Enter applies it

## Phase 6: paragraph reflow

Open `fixtures/generated/contract-libreoffice.pdf`, then **Edit text** (start of the Annotate
row).

- [ ] Click a line of "The Provider will deliver…" (under "1. Services"): **Edit paragraph**
      appears above it; click it and a box covers the whole paragraph with its text
- [ ] Shorten it to two sentences and press **Ctrl+Enter**: it now takes fewer lines, from the
      same left edge, justified to the same right edge (except the last line), and nothing else
      on the page moves; the space left is blank
- [ ] Make it a little longer (one more line): it takes the room above "2. Term", same spacing
- [ ] Paste the paragraph in twice: a dialog says it needs more lines than fit and that the
      last ones will overlap what's below; **Keep editing** goes back, **Apply anyway** applies
      it (the text runs over "2. Term")
- [ ] Type a line break in the box: the text after it starts a new line
- [ ] **Esc** or **Cancel** in the box: nothing changes
- [ ] The opening paragraph (with "Fabrikam Consulting LLC" in bold): **Edit paragraph** is grey;
      clicking it says the paragraph mixes fonts; its lines can still be edited one at a time
- [ ] Undo (Ctrl+Z) and redo (Ctrl+Y) each paragraph edit
- [ ] Save, reopen: the new text is there, and **Adobe Acrobat Reader**, **Chrome/Edge** and
      **Firefox** show the same; selecting or searching the new text finds it
- [ ] `contract-chromium.pdf`: the same on a paragraph there (its letters are placed one by one)
- [ ] `third-party/py-pdf/026-latex-multicolumn_multicolumn.pdf`: a paragraph in each column is
      edited on its own; the other column doesn't move (the TeX fonts lack most letters, so a
      warning says Helvetica will be used)
- [ ] `invoice.pdf`: table rows and headings aren't offered as paragraphs; the dates block on
      the right stays lined up on the right when edited
- [ ] **?** next to Edit text explains paragraphs too
- [ ] **Phone:** tapping a line, then **Edit paragraph**, opens the box; **Apply** applies it

## Phase 6: columns, right-to-left and CJK text

Turn on **Edit text** (start of the Annotate row) for each file.

- [ ] `fixtures/generated/three-columns.pdf`: each paragraph is offered on its own, never with
      lines from the next column; shorten one in the middle column: it stays in that column,
      justified to its width, and nothing in the other columns moves; make it twice as long:
      the warning counts only the room above that column's next heading
- [ ] `fixtures/generated/hebrew-text.pdf`: click "לכבוד חברת דוגמה בע״מ": the box shows the
      words in reading order, typed right to left; change it and press **Enter**: the line
      still ends at the same right edge, and nothing else moves
- [ ] The invoice-number line: type `מספר הזמנה: PO-77 (בדיקה)`: a warning says Helvetica is used
      for the brackets and Latin letters; after applying, the number and brackets read the right
      way round
- [ ] The three-line paragraph: **Edit paragraph**, shorten it: it reflows lined up on the right
- [ ] `fixtures/generated/arabic-text.pdf` page 1: "شكرا لكم على طلبكم" changed to "شكرا لكم":
      the letters stay joined, at the same right edge; page 2: every line is grey, and the reason
      says the font's Arabic letters can't be reshaped
- [ ] `fixtures/generated/cjk-text.pdf`: edit a Chinese line, then **Edit paragraph** on the
      Simplified Chinese paragraph and change a few characters: lines break between characters,
      and no line starts with "。" or "，"; typing a character the page doesn't use (鳥) is
      refused with a reason; the vertical block at the bottom is grey ("vertical writing")
- [ ] Undo and redo each edit; save, reopen: the new text is there, and **Adobe Acrobat Reader**,
      **Chrome/Edge** and **Firefox** show the same; searching or copying the new Hebrew, Arabic
      and Chinese text gives it in reading order
- [ ] `fixtures/generated/korean-text.pdf`: **Edit paragraph** shows the words with their
      spaces; a shorter text reflows at spaces
- [ ] With a Chinese or Japanese input method: pressing Enter to pick characters doesn't apply
      the edit, and Escape while choosing doesn't cancel it
- [ ] **?** next to Edit text says what's newly editable

## Phase 7: damaged and hostile files

The engine is fuzzed in CI (`packages/core/src/fuzz.test.ts`: every hand-made hostile file and
160 damaged copies of the fixtures, with a fixed seed). These checks are for what CI can't see:
the app in a browser. Make the hand-made files with
`FUZZ_EXPORT=hostile bun run fuzz` (a `hostile/` folder; don't commit it), then in Chromium:

- [x] `patterns-nested-40.pdf` and `forms-nested-40.pdf`: the page shows "This page couldn't be
      displayed", and the app keeps working (zoom, thumbnails, open another file)
- [x] `objects-nested-200-arrays.pdf`: the message says the file can't be opened safely;
      open a good file straight after: it opens normally
- [x] `page-tree-unreadable-page-parent-loop.pdf`: **Insert blank page** says the list of pages
      is damaged (and doesn't hang); the page itself still shows
- [x] Open any hostile file (`xref-prev-loop.pdf`, say), then a good fixture: "Loading the PDF
      engine…" shows for a moment (a fresh engine after a damaged file), then the good file opens
- [x] Open three or four hostile files in a row: each gets a message or opens, nothing freezes,
      and the app never needs a reload

  _Checked 2026-11-27 in Chromium (headless, 1280 × 900) on the PR branch: all five as described;
  the good file opened normally after each hostile one, with no page errors and no reload._

To fuzz longer than CI does: `bun run fuzz` (1000 variants; `FUZZ_ITERATIONS=10000` for more,
`FUZZ_SEED=…` to repeat a run, which prints its seed). Inputs that crash, hang or break the
engine are saved in `fuzz-crashes/` (gitignored) with a `.txt` saying what happened and how
to run it again (`FUZZ_FILE=fuzz-crashes/<name>.pdf bun run fuzz`, or `FUZZ_FROM` to repeat
part of a run). The **Fuzz** workflow (Actions
tab) does the same weekly and uploads anything it finds. A crash it finds should become a
regression test (see `hardening.test.ts`).

## Phase 7: accessibility

CI runs axe (WCAG 2.2 A and AA, and best practices) over the app's main states in both themes,
a check of the accessibility tree, and a keyboard-only test (`apps/web-e2e`; run them with
`bun run build && bun run e2e`). Those can't hear what a screen reader says, or see the app the
way a person with low vision does. Use the live app, a fixture with a few pages
(`generated/annotated-contract.pdf`) and one with a form (`public-domain/irs-form-w9.pdf`).

**Screen readers.** Do each with NVDA + Firefox or Chrome (Windows), JAWS + Chrome (Windows),
and VoiceOver + Safari (macOS):

- [ ] Open a file: the message at the side is read once it opens; the page list and toolbar buttons are
      read with their names (icon buttons too: "Rotate left", "Underline", "Zoom in")
- [ ] Scroll through the document: "Page 3 of 12" is read once scrolling stops, not for every
      page scrolled past; the page bitmaps are read as "Page 3 of 12" images
- [ ] In the page list: the arrow keys go through the pages (each read with its pressed state),
      Space selects, Shift+arrows reads "3 pages selected", Alt+Down reads "Moved 1 page."
- [ ] Search: "Match 1 of 12" (or "No matches") is read after Enter, without leaving the box
- [ ] Open and close each dialog from the toolbar: its title (and, for Move, its question) is
      read when it opens, Tab stays inside, Escape closes it and the focus is back on its button
- [ ] The Sign dialog's tabs: the arrow keys move between them and each is read as a tab
- [ ] An error (open `generated/malformed-empty.pdf`) is read straight away; ordinary messages
      ("Saved …") are read politely, after what's being read now
- [ ] Place a date with the keyboard only (Date, arrow keys, Enter): what the box says is read,
      and "Added the date …" afterwards
- [ ] Annotate with the keyboard only: pick Rectangle, Tab to "Add a rectangle to page 1",
      Enter; then Select it and move it with the arrow keys
- [ ] Fill in the W-9: each field is read with its name (some PDFs name fields only as
      software would, such as "c1_1[0]": that's the file's, not ours)

**Seeing.**

- [ ] Windows High Contrast (Settings → Accessibility → Contrast themes, any theme): every button,
      field and focus ring can be seen; selected thumbnails show their tick; the page itself shows
- [ ] Browser zoom at 200% and 400% (Chrome and Firefox): nothing is cut off, the window doesn't
      scroll sideways, the toolbars wrap and the document still gets most of the window
- [ ] A phone (iOS VoiceOver, Android TalkBack): open a file, swipe through the toolbar and pages
- [ ] Reduce motion on (macOS, Windows, iOS): nothing in the app slides or fades

## Phase 7: performance

CI checks the sizes of what the first visit downloads and, in Chromium on a fast machine,
that long files open, render only the pages shown, keep their bitmaps under budget and free
them, and that a fresh engine follows a very large file (`apps/web-e2e/e2e/performance.e2e.ts`).
It can't feel a slow phone, a slow connection or the desktop app. Make the big test files with
`bun apps/web-e2e/e2e/makeBigPdfs.ts <folder>` (a 2,000-page file of 1 MB and a 120 MB file of
pictures; nothing is uploaded, they're made on your machine).

- [ ] A low-end Android phone (2–3 GB of memory, Chrome), first visit on mobile data: the start
      screen shows within a few seconds and the loading bar moves; the engine is ready within
      about 15 s. A second visit (and one in flight mode) is ready within a few seconds
- [ ] On that phone: open the 2,000-page file and fling through it to the end and back; pages
      fill in shortly after scrolling stops, the tab doesn't reload ("Aw, Snap" or a blank
      page means it ran out of memory), and the browser stays responsive
- [ ] On that phone: open the 120 MB file, scroll a little, then open a small file: both work
      (the second in a fresh engine), and the tab isn't reloaded
- [ ] An iPhone (Safari): the same three checks (Safari has a lower memory limit per tab)
- [ ] Desktop app (Windows), from a cold start (after a restart of the PC): the start screen
      shows within 2 s and the engine is ready within 3 s; opening the 2,000-page file shows
      page 1 within 2 s
- [ ] Desktop app: open the 120 MB file, then another file; Task Manager shows the app's
      memory falling back (to within about 100 MB of where it started) once the second opens

## Phase 7: offline

CI checks in Chromium, against a server that serves the build like the live site
(`apps/web-e2e/e2e/offline.e2e.ts`): working offline after one visit (open, edit, save,
signatures), a new deploy waiting, being announced and taking over, and broken or missing files
never cached as the page. It can't check other browsers, real devices or real bad connections.
Use the live site. Visit it once online, wait for the loading bar to go, then make sure the app
has been saved before going offline: in a desktop browser's developer tools (Application →
Service workers in Chrome or Edge, about:serviceworkers in Firefox, Develop → Service Workers in
Safari) check that `sw.js` is "activated and running". On a phone, wait a few seconds after the
loading bar goes, then reload once while still online.

- [ ] Firefox and Safari (macOS): after one visit, turn the network off (Wi-Fi off, not only
      the browser's offline mode), reload: the app and engine load; open, edit and save a PDF
- [ ] iPhone (Safari), and the app added to the Home Screen: the same, in flight mode. Safari
      may delete a site's saved files after weeks without a visit; the app then needs one
      visit online again, and says so ("You're offline, and the PDF engine hasn't been saved…")
- [ ] Android (Chrome): the same in flight mode; Chrome offers to install the app (menu →
      Install app) and the installed app opens offline with the PDFoctopus icon
- [ ] A slow or flaky connection (a train, a weak café Wi-Fi, or Chrome DevTools' "Slow 3G"):
      a repeat visit shows the app within about 5 s even when the network hardly answers
- [ ] After a deploy to the live site, with a tab left open: within an hour (or on reloading
      another tab) the tab says "A new version of PDFoctopus is ready"; with unsaved changes,
      "Reload now" asks you to save first; once saved, it reloads into the new version
- [ ] A screen reader (NVDA or VoiceOver) reads the update notice once, without interrupting

## Phase 7: desktop release (Windows installer and updates)

CI can't run the installer: the release workflow builds it on Windows, but nobody has
installed it yet. Use a real Windows 10 or 11 PC (not the build machine), signed in as an
ordinary user without admin rights if you can. Get the installer from a dry run first
(Actions → Release → Run workflow → the "release-dry-run" artifact) and later from the draft
release. See [RELEASING.md](./RELEASING.md). Check the download first:
`Get-FileHash .\PDFoctopus_X.Y.Z_x64-setup.exe` in PowerShell must match its line in
`SHA256SUMS.txt`.

**The release itself** (the first one that a merge starts, RELEASING.md):

- [ ] Merging the pull request that raises the version makes the tag and starts the Release run
      without anyone tagging; the next merge starts nothing
- [x] (2026-12-24, 0.1.1) One approval of the `release` environment starts both the Windows and the Linux build
- [x] (2026-12-24, 0.1.1) The draft has the four copies with fixed names, and their lines in `SHA256SUMS.txt` match
      the files with the version
- [x] (2026-12-24, 0.1.1) Once published, `releases/latest/download/PDFoctopus-windows-x64-setup.exe` and the three
      `PDFoctopus-linux-...` addresses each download the new version

**Installing**

- [ ] SmartScreen, **unsigned** installer (until code signing is set up): Edge may say the
      download "isn't commonly downloaded" (… → Keep), and running it shows "Windows protected
      your PC" (More info → Run anyway). Write down exactly what each says
- [ ] SmartScreen, **signed** installer (once SignPath is set up): the file's Properties →
      Digital Signatures shows the signer; the UAC or SmartScreen prompt names the publisher.
      A new certificate may still get the SmartScreen warning until it has a reputation;
      write down what it says (the Phase 7 exit criterion is no warning)
- [x] (2026-12-24, Windows 11) The installer runs **without asking for admin rights** and installs into
      `%LOCALAPPDATA%\PDFoctopus`
- [x] (2026-12-24) It shows the licence (the AGPL text) before installing
- [ ] After installing: **PDFoctopus is in the Start menu**, starts, and shows its icon in the
      taskbar; Settings → Apps lists it with its version and publisher
- [ ] "Open with" → PDFoctopus on a PDF opens it (and, if chosen as the default, double-click)
- [ ] Edge WebView2 already present (normal on Windows 10 and 11): nothing extra is
      downloaded. On a PC without it (rare), the installer fetches it from Microsoft first

**First start and updates.** These need a release with the real updater key (RELEASING.md);
with the placeholder key the app never mentions updates, which is worth checking too.

- [ ] Placeholder key (a dry run before the key is set up): no update question, no "Check for
      updates" in the footer, and no network traffic at start (Resource Monitor → Network,
      or a firewall log)
- [ ] With the real key, first start: the notice asks "Look for updates when PDFoctopus
      starts?" and nothing goes to the network before it's answered
- [ ] Answer **No**: no question at the next start and no check (firewall log); the footer's
      "Look for updates at start" is unticked; "Check for updates" still looks, once
- [ ] Answer **Yes** with no newer release: nothing is shown. "Check for updates" says
      "PDFoctopus is up to date."
- [ ] Offline, "Check for updates" says it couldn't look and why; a check at start offline
      says nothing
- [ ] The footer's **Source code**, **Help** and **Privacy** links open in the default
      browser (through Tauri's opener plugin, `apps/web/src/externalLinks.ts`), not inside the
      app, and the app stays as it was. Middle-click or a link to any other site does nothing

**Upgrading over an older version.** Install version A (for example 0.1.0), then publish
version B (0.1.1). The app reads `releases/latest`, which skips drafts and pre-releases, so B
must be published as a normal release before A can see it.

- [x] (2026-12-24, 0.1.0 to 0.1.1) With checks on, starting A shows "PDFoctopus B is available (you have A)." with
      **Download and install**, **Not now** and "What's new" (B's notes)
- [ ] **Not now** hides it until the next start; nothing is downloaded (Task Manager →
      network, or the firewall log)
- [ ] With unsaved changes, **Download and install** says "Save your changes first:
      installing the update now would lose them." and does nothing
- [ ] Start **Download and install** with nothing unsaved, then edit the PDF while it
      downloads: once downloaded it says "PDFoctopus B has been downloaded. Save your changes
      first…" with **Install now**, and the app stays open; after saving, **Install now**
      installs
- [ ] With nothing unsaved: the progress shows, the installer runs without questions
      (a progress window), PDFoctopus closes and starts again as B (Settings → Apps shows
      B's version); remembered signatures and settings are still there. (2026-12-24, 0.1.0 to
      0.1.1: it installed, started again as 0.1.1 and then said it's up to date. Still to check:
      remembered signatures and settings.)
- [ ] Running B's installer by hand over A (instead of the updater) also upgrades in place,
      keeping settings; running A's installer over B is refused (no downgrades)
- [ ] A tampered update is refused: edit `latest.json` in a test release to point at another
      file, or change a byte of the installer; the app says the update couldn't be installed
      and nothing changes

**Uninstalling**

- [ ] Settings → Apps → PDFoctopus → Uninstall removes the app and its Start menu entry
- [ ] **Your files are untouched**: PDFs you opened or saved anywhere (Documents, Desktop) are
      still there
- [ ] The uninstaller's "Delete the application data" box is **unticked** by default; left
      unticked, reinstalling brings back remembered signatures and settings; ticked, they're
      gone (`%LOCALAPPDATA%\io.github.andersondesign1.pdfoctopus` removed)

## 0.1.3: tabs, recent files, printing and saving

Browser tests cover these in Chromium. What's left is what they can't reach.

### Windows app

- [ ] Double-click a PDF while the app is running: it opens as a tab, and the window comes to the front
- [ ] Open, change and Save a file: the same file has the changes, with no question
- [ ] Save a file that's open in Adobe Acrobat Reader: the message says why it can't, and nothing is lost
- [ ] Save a file in OneDrive, and one on a network drive or USB stick
- [ ] Recent files: open, pin, remove, Clear and Turn off; still there after a restart
- [ ] Ctrl+P: the print window opens, and a page comes out at the right size on paper
- [ ] **Save by itself** on: a change is in the file a few seconds later
- [ ] Convert a Word, Excel and PowerPoint file (the code that drives Office was split up)
- [ ] Ctrl+Tab, Ctrl+W and Ctrl+T work on documents
- [ ] Installed over 0.1.2: "What's new" pops up once, and says that Save writes to your file
- [ ] The next update after this one: it's a pop-up on the start screen, and a card with a PDF open

### Linux app (a real GNOME or KDE desktop)

Checked on a virtual screen without a desktop (2026-12-31): a second start opens a tab in the running
app, Save and **Save by itself** write to the opened file with the original bytes kept, Ctrl+P to the system's
print window and a page printed to a file, the recent list after a restart, and a file that was moved.

- [ ] The same list, without Office
- [x] The AppImage opens a PDF given by a relative path (2026-12-31)

### Browsers

- [ ] Recent files in Chrome, Edge and one other browser built on Chromium (such as Helium or Vivaldi):
      turn it on, open a file, close the browser and open the file from the list
- [ ] Firefox and Safari: no recent list is offered, and printing works
- [ ] Printing on a phone
- [ ] Tabs with a screen reader (NVDA or VoiceOver): each tab says its name and whether it has unsaved
      changes

## Problems found

- (2026-12-24, AppImage 0.1.0, Fedora 45 under WSL) **The app crashed twice while closing**, after
  the file was saved. It didn't happen again in 23 more tries, and never with the `.rpm`.
  Cause of the first (2026-12-29): a key pressed or let go in the few milliseconds while the app
  exits, on X11, with the AppImage and the `.rpm` alike. Fixed in the app (#99). The second is
  probably WebKit's page process crashing in the same few milliseconds, after the window has
  closed and the file is saved: that was seen again, isn't the app's own code, and isn't fixed.

- (2026-12-24, desktop app, Windows 11) **The password prompt may not have the keyboard.** Opening
  a protected PDF with Ctrl+O while another PDF was open showed "Password required", but typing
  did nothing until the box was clicked. Seen once. In Chrome the box has the focus straight
  away, so it may be the window's focus after the Windows file picker closes.
  Reproduced (2026-12-29): the keyboard did nothing after choosing any file, until a click. Fixed
  (#100), and checked in the Windows app with ordinary and protected files, and after Cancel.
- (2026-12-30, Linux AppImage, Debian 13) **Save started inside the app's own folder** under /tmp:
  saving there failed ("Read-only file system"), or, with an AppImage unpacked to run, wrote a
  file nobody would find. Fixed: it starts in Documents, else the home folder, then wherever was
  last saved to. Checked both ways with the AppImage's own files and the fixed program.
- (2027-01-01, Windows app, a 0.1.3 test build) **Printing on paper of another size added the date,
  "PDFoctopus" and "tauri.localhost" around the page**, such as a Letter PDF on A4. Changed: the
  Windows app prints on the paper chosen, without margins for WebView2 to write in. Checked with
  Microsoft Print to PDF (Letter on A4); still to check on real paper.
- (2027-01-01, Windows app, a 0.1.3 test build) **The footer covered the recent files** in a window
  too short for the start screen. Fixed: the start screen scrolls above the footer.
- (2027-01-01, Windows app, a 0.1.3 test build) **Questions started on "Yes"**, so Enter lost or
  replaced changes. Linux started on "No" already. Fixed: Windows does too.
- (2027-01-01, Windows app at 150% scaling) **"Fit width" showed a sideways scrollbar**, from a
  width rounded up by a third of a pixel. Fixed.

## Follow-ups (not bugs)

- **The first Save in a browser asks where to save.** In the desktop app it writes to the opened file
  since 0.1.3. In Chrome and Edge it could too, for files opened from the recent list, after the
  browser's own question.
