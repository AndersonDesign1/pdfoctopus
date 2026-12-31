<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# PDFoctopus user guide

PDFoctopus is a free PDF tool that runs in your web browser or as a desktop app for Windows and Linux. Everything
happens on your own device: your files are not uploaded (see [Privacy](./PRIVACY.md)). The one
exception is in the web app, and only if you agree each time: converting a Word, Excel or
PowerPoint file to PDF sends that file to PDFoctopus's conversion server.

PDFoctopus is an early release, so some things may change. Buttons are named below as they appear in the app.

- [Getting started](#getting-started)
- [Opening and viewing](#opening-and-viewing)
- [Tabs](#tabs)
- [Recent files](#recent-files)
- [Saving](#saving)
- [Printing](#printing)
- [Pages](#pages)
- [Signing](#signing)
- [Annotating](#annotating)
- [Editing text](#editing-text)
- [Forms](#forms)
- [Password, compress, export and new PDFs](#password-compress-export-and-new-pdfs)
- [PDF to Word (beta)](#pdf-to-word-beta)
- [Dark pages](#dark-pages)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Working offline](#working-offline)
- [The desktop app](#the-desktop-app)
- [FAQ](#faq)

## Getting started

- **In a browser:** go to `https://pdfoctopus.app/app/` in an up-to-date browser. Your browser may offer to
  install it as an app.
- **On Windows:** install the desktop app (see [The desktop app](#the-desktop-app)).

The first visit downloads the PDF engine (about 2 MB compressed); after that it starts quickly.

## Opening and viewing

- **Open a PDF:** click the drop area on the start screen, press **Ctrl+O**, or drag a file
  onto the window. You can choose or drop several at once; each opens in its own
  [tab](#tabs). In the desktop app you can also use "Open with → PDFoctopus" on a PDF in your file
  manager. If the app is already running, the file opens as a tab there.
- **Open a Word, Excel or PowerPoint file (desktop app on Windows, with Microsoft Office
  installed; not on Linux yet):** open it the same way, and it's converted to PDF first. See
  [Converting Word, Excel and PowerPoint files](#converting-word-excel-and-powerpoint-files).
- **Password-protected files** ask for their password when opened.
- **Move around:** scroll, type a page number, or use the previous / next page buttons in the
  small bar over the top left of the pages. The **Pages** button shows or hides the page
  thumbnails; click one to go to that page.
- **Zoom:** the zoom buttons and menu in the same bar (including **Fit width** and **Fit
  page**), or Ctrl with + / − / 0.
- **Find text:** **Ctrl+F**, or the search button in that bar, type, then **Enter** for the
  next match and **Shift+Enter** for the previous one. **Escape** clears it, and again puts it
  away.
- **Jobs:** the dock at the bottom groups the tools by job: **Annotate**, **Sign**, **Fill**,
  **Edit**, **Pages** and **Protect**. Pick a job and only its tools show above it.
- **Find an action:** **Ctrl+K** (**⌘K** on a Mac), or **Find an action** in the top bar. Type
  what you want to do, like "rotate" or "compress", pick it with the arrow keys and press
  **Enter**.
- **More** (the ⋯ button in the top bar) has Open, New, Save as, Export, Print,
  Save by itself, Properties and Close. On a
  narrow window or a phone it also holds Redo, Find in document, the theme and the tour, which
  otherwise sit in the top bar.
- **Hover tips:** rest the pointer on a control, or reach it with Tab, to see what it's called,
  what it does and its shortcut (controls whose words already say it all have none).
- **Need a hand?** If you seem stuck, a small card offers the next step for the job you're in.
  **Don't show this again** turns it off.
- **Properties** (under **More**) shows the file's size, page count and page size, and
  the document's title, author, dates and encryption.
- **Theme:** the theme button in the top bar (under **More** in a narrow window or on a phone) switches between the light theme, the dark theme
  and following your system's setting (Auto).
- **Signed files:** if a PDF has digital signatures, a bar at the top says whether they're
  valid. **Signatures** shows each one: who signed, when, and whether the file was changed
  afterwards.

## Tabs

With two or more documents open, a row of tabs shows above them. Each document has its own undo
history, page, zoom and unsaved changes.

- **Switch** by clicking a tab, or with **Ctrl+Tab** and **Ctrl+Shift+Tab**.
- **Close** one with its ✕, a click of the mouse wheel, **Ctrl+W**, or **Close** under **More**. You're asked
  first if it has unsaved changes; a dot marks the tabs that do.
- **New tab** (the + button, or **Ctrl+T**) shows the start screen.
- In a browser tab, Ctrl+Tab, Ctrl+W and Ctrl+T belong to the browser. They work for documents in
  the desktop app, and in the web app when it's installed as an app.
- Opening a file that's already open goes to its tab.
- If a damaged file stops the PDF engine, only its own tab is affected.

## Recent files

The start screen can list the files you opened lately. The list says where files are, not what's in
them, and never leaves your device (see [Privacy](./PRIVACY.md)).

- **Desktop app:** the list is there from the start. **Turn off** empties it and stops it.
- **Web app:** the first time, a pop-up asks whether to keep the list. You can also choose
  **Keep a list of recent files** on the start screen later. It's offered in browsers that can open a file
  again: Chrome, Edge and most other browsers built on Chromium (Brave has this turned off unless
  you change its settings). Firefox and Safari can't do it. Your browser may ask whether the app
  can see the file again; that question is the browser's own.
- **Pin** keeps a file at the top, **Remove** takes it off the list, and **Clear** empties the list.
  Your files aren't touched.
- A file that was moved, renamed or deleted says so, and you can take it off the list.
- A file dropped on the window in the desktop app isn't listed: the app isn't told where it is.

## Saving

- **Save** (Ctrl+S) and **Save as** (Ctrl+Shift+S). A dot on Save means there are unsaved
  changes, and the app warns you before you close the document.
- **In the desktop app**, Save writes to the file you opened, and Save as makes a copy. Save asks where
  to put the file when it's new, when it was dropped on the window, or when saving would replace the whole file (after
  redacting, changing a password or repairing a damaged file) the first time.
- **If another program changed the file** since you opened it here, Save asks before replacing those
  changes, and **Save by itself** leaves the file alone and tells you. **Save as** keeps both.
- **In Chrome, Edge and other browsers built on Chromium**, you pick where the file goes the first
  time, and later saves go back to the same file. Other browsers download a copy instead.
- **Save by itself** (under **More**) saves your changes a few seconds after you make them. It's off
  until you turn it on, and then it's on for every document. The time of the last save shows next to the
  file's name. These still wait for you to press Save: a document you haven't saved yet (except one
  opened in the desktop app), a file with digital signatures, redactions, password changes, and
  damaged files. If a save fails, you're told, and your changes stay.
- **Recovering unsaved changes.** While you have unsaved changes, the app keeps a recovery copy
  in your browser's private storage on this device (never sent anywhere, never written to your
  file). Each document keeps its own copy, so two with the same file don't overwrite each
  other. After a crash or a closed tab, the next start offers it: **Restore** opens it as an
  unsaved document (and protects it until you save), **Discard** deletes it. Saving a document deletes
  its copy, and so does closing it without saving; copies that were offered and not restored stay until you choose
  **Discard**, the browser evicts them, or you clear the site's data. Not kept: password-protected
  files and files over 256 MiB. While a redaction has been applied or a password change is
  pending, the copy stops being updated (an earlier copy may remain, without those changes).
- **Your original stays intact.** Changes are added to the end of the original file rather
  than rebuilding it, so the layout doesn't shift and existing digital signatures stay
  checkable. A few things have to rebuild the whole file: applying redactions, adding or
  removing a password, and saving a damaged file that had to be repaired. You are always told
  or asked first.
- **Undo / redo:** the undo and redo buttons in the top bar (Redo is under **More** in a
  narrow window or on a phone), or Ctrl+Z and Ctrl+Y.

## Printing

**Print** (under **More**, or **Ctrl+P**) prints the document as it is now, with your unsaved changes,
annotations, form answers and signatures. Choose all pages, the page you're on, the selected ones, or
type some, such as `1-3, 5`. Then pick the printer, the paper and the number of copies in your browser's or
system's print window.

- Pages print on white, also when you're viewing them dark.
- A file that doesn't allow printing asks for its permissions password first. One that only allows
  low-quality printing is printed that way.
- Long documents take a while to get ready; **Stop** ends it and prints nothing. In the
  Linux app and in Safari, a very long one (over about 180 A4 pages) has to be printed in parts, and the app says how many pages fit.

## Pages

Select pages in the thumbnail list (Ctrl-click to add one, Shift-click for a range, Ctrl+A
for all, Escape to clear), then use the tools in the **Pages** job:

- **Rotate left / Rotate right**
- **Delete** (or the Delete key in the thumbnail list)
- **Move:** move the selected pages to another place, or drag thumbnails
- **Extract:** save the selected pages as a new PDF
- **Blank page:** insert a blank page after the selection
- **Insert PDF:** insert pages from another PDF, after the page you're on by default
- **Merge:** add other PDFs to this one (at the end, by default)
- **Split:** cut the file into several PDFs: one per page range, every so many pages, or every
  page as its own file

Pages copied from one PDF to another (Extract, Insert PDF, Merge and Split) keep what's on them:
comments, highlights, form fields and their answers, signatures you've drawn or typed, links and
bookmarks. Links to pages that weren't copied are dropped, and a form field whose name is already
used gets a new one, so both keep their own answers. Digital signatures are left out, because
they only count in the file that was signed.

## Signing

- **Sign** opens a dialog with these tabs:
  - **Draw** with a mouse, finger or pen;
  - **Type** your name in a handwriting style;
  - **Upload** a photo or scan of your signature (tick **Remove the paper background** to keep
    just the ink);
  - **Digital ID** to sign with a certificate (see below).
- Tick **Remember on this device** to reuse a signature next time. ✕ forgets a saved one.
- **Initials** and **Date** (today's date) work the same way.
- **Place it:** the signature appears on the page. Drag it, resize it from the corner, or click
  elsewhere to move it. With the keyboard: arrow keys move it (Shift for bigger steps), + and −
  resize it, Enter applies and Escape cancels.
- **Stamp** adds a stamp such as Approved or Draft. **Image** adds a picture such as a logo; you
  can also drop a picture on the page.

### Digital signatures

A digital signature uses a certificate from a certificate provider, in a `.p12` or `.pfx`
file. It shows who signed and whether the file was changed afterwards. In **Sign → Digital ID**,
choose the file, enter its password, and choose where the signature goes (an empty signature
field in the form, or a new box you place). The file and password are used only on your device
and are not stored.

**Add a trusted timestamp** (desktop app only, off by default) proves when you signed, even
after your certificate expires. It sends a fingerprint of the signature, never the file, to
DigiCert or Sectigo. If the timestamp server can't be reached, you're asked whether to sign
without one.

## Annotating

The **Annotate** job has **Highlight**, **Underline**, **Strikethrough**, **Pen**,
**Rectangle**, **Ellipse**, **Line**, **Arrow** and **Note**, with a choice of colour and line
width. **Text box** and **White-out** are in the **Edit** job, and **Redact** is in **Protect**.

- **Select** an annotation to move or delete it (Delete key), and to recolour it where that's
  possible. Arrow keys nudge it. Rectangles, ellipses, text boxes, signatures, stamps,
  pictures and redaction areas also have a corner handle to resize them. Escape lets go of
  the selection, and pressing it again puts the tool down.
- **Details**, on a selected annotation, opens a panel with what can be changed about it:
  colour and opacity where it has them, the text of a note or text box, a comment on a
  highlight, drawing or shape (other PDF apps show it too), and Delete.
- **Redact** marks areas to remove. Searching for a word and clicking **Redact all** marks every
  match. **Apply redactions** (shown once there are marks) removes what's under the marks from
  the pages for good, not just covered up, and draws black boxes in their place:
  - **Removed:** the text and pictures under the marks; any drawing a mark touches (a line, a
    table border, a shape), even the part outside the mark; and comments, highlights and links
    under the marks.
  - **Not changed:** the document's title and other properties, bookmarks, attachments and
    hidden layers. Redaction is not a full clean-up of the file, so check those before you
    share it.
  - **Refused:** a mark over a form field (its value is stored in the form, not only on the
    page). Flatten the form first, or move the mark.

  Applying rebuilds the whole file when you save, which breaks any digital signatures. It can
  be undone until you save; after that it's final.

## Editing text

**Edit text** lets you change the PDF's own text, in its own font:

- Click a line, change it, then press Enter to apply or Escape to cancel.
- Clicking a line of a paragraph opens the whole paragraph. The text reflows inside it;
  Ctrl+Enter applies. Nothing else on the page moves. To change only the line you clicked,
  press **Edit just this line**.
- Lines with a purple box can be edited. Lines with a grey dashed box can't; hover or click to
  see why. The **?** button next to Edit text lists what can't be edited yet (for example
  tables, text flowing between columns or pages, and the hidden text of scans).
- If the file's font doesn't have a character you type, a standard font is used instead, and
  you're told first.

Hebrew, Arabic, Chinese, Japanese and Korean text can be edited, with some limits explained in
that help.

## Forms

- **Fill in a form:** click a field and type, or tick and choose. Save when you're done.
- **Build a form:** the **Fill** job adds text fields, checkboxes, radio buttons,
  dropdowns, date fields and signature fields. **Edit fields** changes or deletes one. List
  boxes already in a form can be filled in, but new lists and buttons can't be added yet.
- **Flatten form** turns the fields into ordinary page content, so they can't be changed any
  more.

## Password, compress, export and new PDFs

- **Password:** **Require a password to open the file** (AES-256), and/or **Limit what people
  can do with it** (print, copy, change the content, comment, fill in forms and sign,
  rearrange pages). You can also remove a password. A file that already limits what can be
  done asks for its permissions password before these can be changed. The new password is
  applied when you save, which rebuilds the whole file.
- **Compress** saves a smaller copy: **High quality**, **Balanced** or **Smallest**.
- **Export** saves pages as **PNG** or **JPEG** pictures, **SVG** drawings, **plain text** or a
  **web page (HTML)**, or a **Word document (beta)** (see [PDF to Word](#pdf-to-word-beta)).
- **Make a new PDF** (on the start screen): from **Blank pages**, **Pictures**, or **Text**
  (plain text, Markdown or HTML).

## PDF to Word (beta)

**Export → Word document (beta)** turns the chosen pages into a document you can edit in a
word processor. It's made on your own device, in the web app and the desktop app alike, by the
app's PDF engine, a page at a time: nothing is uploaded, and it works offline.

- **File type:** **Word (.docx)**, or **OpenDocument (.odt)** for LibreOffice and other
  programs that use it. Choose the pages as for other exports; the save dialog asks where to
  put the file. Unsaved changes to the text and pages are included, and so
  are text boxes, form answers and signatures placed on the page, but not highlights or
  comments; the open PDF isn't changed. As with the other exports,
  a file that doesn't allow copying its content needs its permissions password first
  (**Password**).
- **What comes through:** the text as paragraphs, with its fonts, sizes, bold and italic, and
  the pictures (saved as PNG, at most the size of a page's text area, so a full-page scan fits
  on an A4 or Letter page). Text colours aren't kept, and lines and shapes are only used to
  find tables (whose borders come out as thin grey lines), not copied.
  Hebrew and Arabic text comes out in the order it's read, in paragraphs that start at the
  right.
- **It's a beta: check the result.** Tables and complex layouts (columns, text boxes, forms)
  may come through as plain text or only approximately; headers, footers and page numbers
  become ordinary text. A scanned page has no text to edit, only the picture of the page (there's no
  text recognition yet). A picture that can't be read is left out, and the message after the
  export says how many.
- **Stop** ends it after the current page, and nothing is saved.

## Converting Word, Excel and PowerPoint files

In the **desktop app on Windows**, PDFoctopus converts Word, Excel and PowerPoint files to PDF
with the Microsoft Office installed on your PC. It works offline: nothing is uploaded.

- **Which files:** Word (`.doc`, `.docx`, `.docm`, `.rtf`, `.odt`), Excel (`.xls`, `.xlsx`,
  `.xlsm`, `.xlsb`, `.ods`) and PowerPoint (`.ppt`, `.pptx`, `.pptm`, `.pps`, `.ppsx`, `.odp`).
  Each needs its own Office app: a Word file needs Word, and so on. The **Open** dialog lists
  the kinds your PC can convert.
- **How:** click **Open** and choose the file, drag it onto the window, or use "Open with →
  Choose another app → PDFoctopus" in File Explorer. A window shows that Office is working;
  **Cancel** (or Escape) stops it. Large files can take a few minutes; after 5 minutes the
  conversion is stopped.
- **The result** opens as a new PDF that isn't saved yet, named after the file ("Report.pdf"
  for "Report.docx"). **Save** asks where to put it. Your original file isn't changed: Office
  works on a temporary copy, which is deleted afterwards.
- **Office runs in the background**, with its macros turned off. Word and Excel are hidden;
  PowerPoint can't be hidden, but the presentation is opened without a window (PowerPoint may
  still show briefly on some PCs). Word's "update links" options are turned off during a
  conversion and back on afterwards, and Excel is told not to update links to other workbooks.
- **Links to other files and websites:** before Office opens a Word, Excel or PowerPoint 2007
  or later file (`.docx`, `.docm`, `.xlsx`, `.xlsm`, `.pptx`, `.pptm`, `.ppsx`, or one of
  these renamed to another extension), PDFoctopus cleans the temporary copy: linked pictures,
  linked objects, attached templates and links to other workbooks point nowhere, Excel data
  connections and pivot tables don't refresh, and linked objects don't update. Office then
  uses what the file has saved: a linked chart or picture shows its saved copy, or is left
  empty if the file has none. Hyperlinks are kept and stay clickable in the PDF. Your own file
  isn't changed. In an `.xlsb` workbook only the links to other files are cleaned (see below).
  A file that can't be cleaned isn't converted: a damaged one, or one where a part that has
  to be read to check the file (one holding links or refresh settings, or the file's list of
  parts and links) is bigger than 64 MB, or one that unpacks to far more data or has far more
  parts than a real document (as a ZIP bomb does).
- **Links that Office may still follow:**
  - older files (`.doc`, `.xls`, `.ppt`, `.pps`), RTF and OpenDocument files aren't cleaned,
    so a data connection or linked object in them can still refresh or update (Word's
    "update links" options are still off, and Excel still doesn't update links to other
    workbooks);
  - data connections and pivot tables in an `.xlsb` workbook (they're stored in binary form);
  - Excel formulas that fetch data themselves (`WEBSERVICE`, `IMAGE`, `RTD`), if Excel
    recalculates them while opening the file;
  - Word field codes such as `INCLUDETEXT` and `LINK` aren't changed; they rely on Word's
    options to update fields and links being off during the conversion (pictures from
    `INCLUDEPICTURE` are cleaned like other linked pictures);
  - links inside an embedded object's own data, or inside an SVG picture.

  Any of these can reach another file or the network. Convert files you trust, save an older
  file in the newer format first, or remove those links first (Excel: **Data → Queries &
  Connections** and **Data → Edit Links**; Word and PowerPoint: **File → Info → Edit Links to
  Files**).
- **Close PowerPoint before converting a presentation, and don't open it until the conversion
  is over.** PowerPoint runs only once, so PDFoctopus won't use it while you have it open. If
  you open a presentation during a conversion, PDFoctopus leaves PowerPoint running rather
  than close it, but stopping a conversion that hangs could still close it: save your work.
- **Password-protected files** can't be converted: open the file in Office, save a copy
  without the password, and convert that.
- **What it looks like:** the PDF is what Office's own "Save as PDF" makes: Word headings
  become bookmarks, and Excel converts every sheet, using each sheet's print area and page
  setup.
- **In the browser** the file is converted on PDFoctopus's conversion server (with
  LibreOffice, so the layout can differ a little from Office's), but only if you agree: a
  dialog says what would be sent, and nothing is sent unless you press **Send and convert**.
  The PDF opens as a new, unsaved document.

## Dark pages

The moon button above the pages (or **More**, or Ctrl+Shift+L) shows pages as light text on dark paper, with pictures in their own colours. A picture that covers most of the page (over 80%, as a scan does) is darkened along with the page. It only changes how pages look on your screen, never the file, and it's remembered on this device.

## Keyboard shortcuts

On a Mac, use Cmd instead of Ctrl.

| Keys                                | What it does                                                            |
| ----------------------------------- | ----------------------------------------------------------------------- |
| Ctrl+O                              | Open a PDF                                                              |
| Ctrl+S                              | Save                                                                    |
| Ctrl+Shift+S                        | Save as                                                                 |
| Ctrl+P                              | Print                                                                   |
| Ctrl+Tab / Ctrl+Shift+Tab           | Next / previous document (desktop, or installed as an app)              |
| Ctrl+T / Ctrl+W                     | New tab / close the document (desktop, or installed as an app)          |
| Ctrl+Z                              | Undo                                                                    |
| Ctrl+Y or Ctrl+Shift+Z              | Redo                                                                    |
| Ctrl+F                              | Find in document                                                        |
| Ctrl+K (⌘K on a Mac)                | Find an action                                                          |
| Ctrl+Shift+L                        | Dark pages on or off                                                    |
| Enter / Shift+Enter (in Find)       | Next / previous match                                                   |
| Ctrl++ / Ctrl+− / Ctrl+0            | Zoom in / out / fit width                                               |
| Home / End                          | First / last page                                                       |
| ← / →                               | Previous / next page (when the page isn't wider than the window)        |
| Delete                              | Delete the selected annotation, or selected pages in the thumbnail list |
| Arrow keys (Shift for bigger steps) | Move the selected annotation, or a signature or stamp being placed      |
| + / −                               | Resize a signature or stamp being placed                                |
| Enter / Escape                      | Apply / cancel what you're placing or editing                           |
| Escape                              | Let go of the selection, then put the tool down                         |
| Ctrl+A (in the thumbnail list)      | Select all pages                                                        |
| Ctrl+Enter                          | Apply a paragraph edit                                                  |

Shortcuts don't work while a dialog is open; dialogs close with Escape.

## Working offline

- **Web app:** after one visit online (once the PDF engine has loaded), the whole app works
  without a connection: opening, editing, signing and saving. If you go offline before the
  first visit has finished loading, the app tells you. Your browser may delete its offline
  copy when storage runs low (Safari also after weeks without a visit); one visit online
  brings it back.
- **Chinese, Japanese and Korean text** that a PDF doesn't carry its own font for (and new
  PDFs made from such text) needs a font of about 1.3 MB, which the web app downloads the
  first time it's needed and keeps for offline use. Offline before that, those characters
  show as empty boxes. The desktop app always has it.
- **New versions** of the web app download in the background. When one is ready, the status
  bar says so with a **Reload now** button. Nothing reloads by itself, and Reload now waits if
  you have unsaved changes.
- **Desktop app:** works offline all the time. Only trusted timestamps and update checks need
  the internet.

## The desktop app

- **Installing on Windows:** the installer installs for your user account only, with no admin
  rights needed, adds a Start menu entry and offers PDFoctopus in "Open with" for PDFs. It
  doesn't register itself for Word, Excel or PowerPoint files (pick it with "Open with →
  Choose another app" to convert one). It
  shows the licence before installing. Until the app is code-signed, Windows may warn that
  it's from an unknown publisher (More info → Run anyway); see the
  [code signing policy](./CODE-SIGNING.md). Get it from the
  [download page](https://pdfoctopus.app/download/). Every version is also on
  [GitHub Releases](https://github.com/AndersonDesign1/pdfoctopus/releases).
- **Updates:** the first time it starts, the app asks "Look for updates when PDFoctopus
  starts?". Nothing is checked until you answer. You can change this later with **Look for
  updates at start** in the footer, or check once with **Check for updates**. When there's a
  new version, a pop-up on the start screen says so (a card in the corner while you're working).
  Nothing is downloaded until you click **Download and install**, and it won't install while you
  have unsaved changes.
- **What's new:** after an update, the start screen shows the new features once. **What's new** in
  the footer shows them again. The web app does the same.
- **Installing on Linux (64-bit x86):** download one file from the
  [download page](https://pdfoctopus.app/download/), then open a terminal in the folder it's in.
  (GitHub Releases also has each file with its version in the name; use that name in the
  command if you took one of those.)
  - **AppImage:** `chmod +x PDFoctopus-linux-x86_64.AppImage`, then run it (double-click, or
    `./PDFoctopus-linux-x86_64.AppImage`). On most desktop systems it needs nothing else, and it's
    the one that can update itself. If it stops with "Couldn't open libGLESv2.so.2", which can
    happen on a minimal system, install that library: `sudo apt install libgles2` on Debian,
    Ubuntu and Mint, or `sudo dnf install libglvnd-gles` on Fedora.
  - **.deb** (Debian, Ubuntu, Mint): `sudo apt install ./PDFoctopus-linux-amd64.deb`. It adds a menu
    entry and PDFoctopus in "Open with" for PDF files. A .rpm is there too. On Fedora:
    `sudo dnf install ./PDFoctopus-linux-x86_64.rpm`. On openSUSE:
    `sudo zypper install --allow-unsigned-rpm ./PDFoctopus-linux-x86_64.rpm` (the .rpm isn't GPG-signed,
    so zypper refuses it without that flag).
  - It uses your system's WebKitGTK 4.1 (the .deb and .rpm install it for you). Builds are made
    on Ubuntu 22.04, so Linux versions from about 2022 onwards work.
  - Converting Word, Excel and PowerPoint files isn't on Linux yet: opening one says so. (Using
    a locally installed LibreOffice for it is planned.)
  - A .deb or .rpm doesn't update itself, and the app doesn't offer update checks there:
    install the newer file the same way.
- **Uninstalling on Windows** (Settings → Apps) leaves your PDFs alone. Saved signatures and
  settings are kept unless you tick **Delete the application data**.
- **Uninstalling on Linux** leaves your PDFs, saved signatures and settings alone.
  - **.deb:** `sudo apt remove pdfoctopus`
  - **.rpm:** `sudo dnf remove pdfoctopus` on Fedora, or `sudo zypper remove pdfoctopus` on
    openSUSE
  - **AppImage:** delete the file.
  - In version 0.1.0 the .deb and .rpm package was named `pd-foctopus` by mistake, so use that
    name to remove 0.1.0. Installing a newer version replaces it.

## FAQ

**Are my files uploaded anywhere?**
Not unless you agree to it. PDFs are opened, changed and saved on your device, in the web app
and the desktop app. The only time a file is sent anywhere is in the web app, when you convert
a Word, Excel or PowerPoint file to PDF: a dialog first says what would be sent to PDFoctopus's conversion server, and nothing is sent unless you press **Send and
convert**. See [Privacy](./PRIVACY.md) for the few things that use the network, and when.

**Does PDFoctopus collect usage data?**
The apps don't: there is no tracking or telemetry, and your files are never uploaded except
for a conversion you agree to in the web app; the file you send is deleted from the server as
soon as the answer is ready (an opt-in trusted timestamp sends only a one-way fingerprint of the signature). The website's host,
Cloudflare, counts visits without cookies and keeps request logs for up to 7 days
([Privacy](./PRIVACY.md#hosting)). If anything changes, it will be announced in the
[changelog](../CHANGELOG.md) first.

**Will saving change how my PDF looks?**
It shouldn't. Changes are added on top of the original file rather than rebuilding it. When a
full rebuild is needed (redactions, passwords, repairing a damaged file) you're told or asked.

**I edited a signed PDF. Is the signature still valid?**
The original signature still checks out for the part it signed, and the Signatures panel shows
what was changed after signing. Rebuilding the file (see above) breaks existing signatures,
which is why you're asked first.

**Why can't I add a trusted timestamp in the browser?**
The public timestamp servers don't accept requests from web pages. The desktop app can send
them.

**Why can't I edit some text?**
Some text can't be edited safely yet, for example tables and text in graphics or scans. A
paragraph that mixes fonts or sizes (a bold word, say) can be edited a line at a time, but not
as a whole paragraph. Click the grey dashed box around a line to see why, or open the **?**
help next to **Edit text**.

**Can I convert Word, Excel or PowerPoint files to PDF, or a PDF to Word?**
Word, Excel and PowerPoint to PDF: yes, in the desktop app on Windows when Microsoft Office is
installed. It uses your own Office, offline, and nothing is uploaded (see
[Converting Word, Excel and PowerPoint files](#converting-word-excel-and-powerpoint-files)).
In the web app: on PDFoctopus's conversion server, only if you agree. Opening a Word, Excel or
PowerPoint file first shows a dialog saying what would be sent and what happens to it; nothing
is sent unless you press **Send and convert** (see the
[privacy statement](PRIVACY.md#conversion-server-web-app)). Up to 20 conversions a day, files
up to 25 MB. On PCs without Office, and on Linux, the desktop app can't convert Office files yet.
PDF to Word: yes, in both, on your own device (see [PDF to Word](#pdf-to-word-beta)).

**Converting says the file is damaged, or protected with a password.**
Office couldn't open it. Try opening it in Word, Excel or PowerPoint yourself: if it opens
there, save a copy (without a password) and convert that copy.

**Is there a Mac or Linux app?**
There's a Linux desktop app (AppImage, .deb and .rpm; see [The desktop app](#the-desktop-app)). There's no Mac app yet. The web app works on any recent browser.

**It says I'm offline and the PDF engine hasn't been saved.**
The first visit needs the internet to download the engine. Connect once and reload; after
that it works offline.

**Where are my saved signatures stored, and how do I delete them?**
In your browser's storage on this device (or the desktop app's). Click ✕ next to one in the
Sign dialog, or clear the site's data in your browser.

**Is it free?**
Yes, and open source under the AGPL-3.0-or-later licence. The source code is on
[GitHub](https://github.com/AndersonDesign1/pdfoctopus).

**I found a bug or have an idea.**
Please open an issue on [GitHub](https://github.com/AndersonDesign1/pdfoctopus/issues).
