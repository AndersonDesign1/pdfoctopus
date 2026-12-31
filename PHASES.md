# PDFoctopus: Phase Tracker

This file tracks every phase from an empty repo to public launch. Each phase lists the exact
tasks needed to finish it and the **exit criteria** that must be true before we move on.

**How to use it**

- Tick a box (`- [x]`) in the same PR that finishes the task.
- Update the phase's status in the overview table when it starts or finishes.
- A phase is ✅ Done only when every task **and** every exit criterion is ticked.

**Status key:** ⬜ Not started · 🟨 In progress · ✅ Done · ⏸️ Blocked

---

## Next up

Start here if you're picking the project up. Last updated: 2026-12-31, for 0.1.3 (#36 below).

**What's left is in the [open issues](https://github.com/AndersonDesign1/pdfoctopus/issues).** After
0.1.3, these need a person, a real PC or someone else's answer:

- [#99](https://github.com/AndersonDesign1/pdfoctopus/issues/99): a rare crash in WebKit while the
  Linux app closes. Try it on a real Fedora desktop with core dumps on.
- [#104](https://github.com/AndersonDesign1/pdfoctopus/issues/104): sign the Windows installer, once
  SignPath answers.
- [#105](https://github.com/AndersonDesign1/pdfoctopus/issues/105): make the `.rpm` signing key
  ([RELEASING.md](./RELEASING.md)). The release workflow signs with it once it's there.
- [#106](https://github.com/AndersonDesign1/pdfoctopus/issues/106): hand checks on Windows with
  Office, GNOME and KDE, and in Adobe Acrobat Reader. [TESTING.md](./TESTING.md) has the steps.
- [#120](https://github.com/AndersonDesign1/pdfoctopus/issues/120): send the reports to MuPDF.

The entries below are the record of what was built and why, the oldest first.

### 0. Keep `main` green (2026-11-18)

A docs commit pushed straight to `main` on 2026-11-10 failed the formatting check, so `main`
and every PR based on it (including Dependabot #11) were red for a week. Fixed, and to stop it
happening again: `CLAUDE.md` and CONTRIBUTING.md now say every change goes through a PR and
is merged only with green CI, and `bun install` sets up a pre-push hook that refuses pushes
to `main` and runs lint and typecheck. The hook is only a local guardrail (`--no-verify`
skips it). The real enforcement is branch protection, so, **for the repo owner:** in the
`main` branch protection settings, turn on "Do not allow bypassing the above settings" and
require the `web`, `desktop` and `signatures` checks, so admins can't skip them either.

### 1. Dependabot PRs: done (2026-11-07)

- Merged: #4 (`actions/checkout` 4 → 7), #5 (`playwright` 1.64.1) and #7 (TypeScript 7.0).
  TypeScript 7 was checked locally first: `tsc --version` reports 7.0.2, typecheck, tests and
  the Vite build pass, and a deliberate type error is still caught.
- #3 (`actions/setup-python` 5 → 7) conflicted with #4, so the same one-line bump was made in
  the PR that updated this section, and #3 was closed.
- #6 (`@types/node` 22 → 26) was closed. `.github/dependabot.yml` now ignores major updates
  to `@types/node`: the types must match the Node version we run (22), so bump them together
  with Node.
- **Cloudflare preview builds fail on every branch (cause found 2026-11-18).** The build log
  shows the dashboard's _build command_ is `npx wrangler deploy`, so nothing is built and
  wrangler stops because `apps/web/dist` doesn't exist. **For the repo owner**, in Workers &
  Pages → pdfoctopus → Settings → Build: set the build command to `bun run build`, keep the
  deploy command `npx wrangler deploy`, and leave the Preview command at its default,
  `npx wrangler preview`, so branches get previews and can never deploy to the live site.

From now on, Dependabot opens a few PRs each week. Merge minor and patch updates once CI is
green. Test major updates locally first, as was done for TypeScript 7.

### 2. Finish Phase 1: the last exit check (needs a person)

Page tools, undo/redo, the UI and saving are done (2026-11-10). What's left is a manual
check that can't run in CI:

- Work through the checklist in [TESTING.md](./TESTING.md): every page tool, saving, and
  opening the saved files in **Adobe Reader** and the **Chrome/Edge and Firefox** viewers.
  Opening, scrolling and saving a file on the live site was checked on 2026-11-10.
- Once that passes, tick the last Phase 1 exit criterion and mark Phase 1 ✅ Done.
- Follow-up for later (not part of Phase 1): make the first Save write back to the opened
  file. See "Follow-ups" in TESTING.md.

What was built, for reference:

- **Engine** (`packages/core/src/engine.ts`): `rotatePages`, `deletePages`, `movePages`,
  `insertBlankPages` and `insertPdfs` (merge = insert at the end) are each one undoable
  step; `extractPages` and `splitPages` make new PDFs and leave the document unchanged.
  The history keeps the removed page objects themselves, not copies of the document.
  Range helpers are in `pageRanges.ts`. `fixtures.test.ts` runs every tool, undo, redo and
  save over every fixture that opens as a PDF, and checks that the one that isn't really a
  PDF (an HTML file) is refused cleanly.
- **UI:** select pages in the thumbnails (click, Ctrl/Cmd-click, Shift-click, Ctrl+A,
  Escape) and drag them to reorder (`viewer/Thumbnails.tsx`, `viewer/selection.ts`). Page
  tools and undo/redo are in the second toolbar row; tools act on the selection, or the
  current page when nothing is selected. Split and merge/insert dialogs are in
  `ui/Dialogs.tsx`. After each edit the renderer is replaced so no stale bitmaps show.
- **Saving:** "Save" writes back to the file chosen at the first save (desktop, and
  Chrome/Edge); "Save as" always asks. Split writes all parts into a chosen folder, or
  downloads them in other browsers. The app warns before closing with unsaved changes.
- **Page labels** ("i, ii, 1, 2") follow their pages when pages are deleted, moved or
  inserted (fixed 2026-11-19, `pageLabels.ts`): each page keeps its section and sections are
  numbered again in order; undo puts the labels back as they were. A document without labels
  stays without them (MuPDF used to add a tree numbering moved pages "1, 1, 2").
- **Known gaps:** the desktop folder picker for split (`dialog:allow-open`) hasn't been tried
  on Windows yet.

### 3. Admin tasks still open from Phase 0

SignPath (the domain, `pdfoctopus.app`, and the trademark check are done, see
[Phase 0](#phase-0-foundations)). The Oracle Cloud account is no longer needed: the conversion
server runs on Cloudflare Containers instead of an Oracle VM (Phase 4). Also confirm the exit criteria on a real Windows machine:
`bun run desktop`, and "Open with" for PDFs, which has only been compiled so far.

### 4. Phase 2: simple signatures done (2026-11-18)

Sign, Initials and Date are on the page tools toolbar. Signatures can be drawn (smoothed,
with pen pressure), typed in one of three handwriting fonts, or uploaded as a photo or scan
with the paper removed. They can be remembered on the device. Each one is placed as a box you
drag and resize (or move with the arrow keys), then applied as one undoable step.

- **Engine:** `addImageStamp` in `packages/core/src/engine.ts` adds a stamp annotation with
  the image, so the page's own content isn't touched and saving only appends. On rotated
  pages the appearance is turned back so it's upright as shown. Undo takes the annotation off
  the page and redo puts the same object back. Saves now use MuPDF's `compress` option,
  because MuPDF stores stamp images as raw pixels (a signature added ~1.7 MB before).
  Tests: `stamps.test.ts`, and the fixture sweep stamps every editable fixture.
- **UI:** `apps/web/src/sign/` (dialog, drawing pad, placement box, and the pure helpers in
  `ink.ts`, which are unit-tested). Fonts come from `@fontsource` (SIL OFL), Latin subsets only.
- **Checked:** in Chromium end to end (draw, type, upload, place, apply, undo, save), and the
  saved files render correctly in pdf.js (Firefox's viewer), on a rotated page too.
- **Still to check by hand:** see the Phase 2 list in [TESTING.md](./TESTING.md), mainly how
  the signed files look and print in Adobe Reader.

### Saving more than once was broken (fixed 2026-11-18)

Found while checking Dependabot #11: after the first save in a session, MuPDF wrote later
updates as if the first had been appended to the original file, so their trailer (`/Prev`)
pointed at a section that wasn't there. A second save after an edit needed repair to open (and
would break existing signatures); a second save with no edit didn't open at all. Every save is
now the original bytes plus one update holding every change, pointing back at the original's
cross-reference section (`fixUpdatePrev` in `engine.ts`). `save.test.ts` covers it, and the
fixture sweep now saves every file twice and checks MuPDF doesn't have to repair it.

**MuPDF stays on 1.28.1 for now.** 1.28.6 (in Dependabot #11) fails those tests and destroys an
undone annotation when saving; `.github/dependabot.yml` skipped that version. MuPDF is now
built from source (`packages/mupdf`, pinned in `build.sh`), so Dependabot no longer sees it; the
warning moved to `packages/mupdf/README.md`. The rest of #11's
updates (Biome, Playwright, Turbo, Wrangler, Vite, the React plugin) are in PR #14, with the
Markdown reformat Biome 2.6.6+ needs. #11 can be closed.

### 5. Phase 2: annotation tools (2026-11-18)

An **Annotate** toolbar row has Highlight, Underline, Strikethrough, Pen, Rectangle, Ellipse,
Line, Arrow, Note, Text box and White-out, with a colour and a line width. Pick a tool, then
drag (or click, for notes and text boxes) on the page; Escape puts the tool down. Each
annotation is one undoable step.

- **Engine:** `addAnnotation` and `selectText` in `packages/core/src/engine.ts`. Text markup
  uses MuPDF's text layout, so a drag selects text the way a cursor would; it's cached per page
  and dropped on every edit. Bad input is checked before anything is created. A sticky note's
  pop-up annotation comes and goes with it on undo/redo. Tests: `annotations.test.ts`, and the
  fixture sweep adds a rectangle and a note to every editable fixture.
- **UI:** `apps/web/src/annotate/` (`tools.ts` with the unit-tested geometry, and
  `AnnotateLayer.tsx`, drawn over each page while a tool is picked, with live previews).
- **Checked:** every tool end to end in Chromium, and the saved file in pdf.js.
- **White-out only covers.** The text underneath is still in the file. True removal is
  redaction, further down Phase 2.

### 6. Phase 2: editing and deleting annotations (2026-11-18)

The **Select** tool, first in the Annotate row, selects markup annotations (highlights,
drawings, shapes, notes, text boxes, stamps and the like), including ones made in other apps
and signatures saved in an earlier session. Links, form fields, hidden annotations and note
pop-ups aren't listed. Drag it to move it, drag
its corner to resize it, pick a colour, edit a note's or text box's text, or delete it (the
Delete button or key). Arrow keys move it by a point, or ten with Shift. Each change is one
undoable step.

- **Engine:** `listAnnotations`, `editAnnotation` and `deleteAnnotation` in
  `packages/core/src/engine.ts`, helpers in `annotationObjects.ts`. Moving shifts the
  annotation's geometry (/Rect, /QuadPoints, /InkList, /L, /Vertices, /CL, and a note pop-up's
  /Rect) and keeps its appearance, so it looks the same afterwards, even when MuPDF couldn't
  draw it. Resizing scales a stamp's appearance and has MuPDF
  redraw shapes and text boxes. Recolouring and text-box edits delete the appearance first,
  so MuPDF draws a new stream instead of overwriting the old one in place (which it does, and
  which would break undo). Undo restores a copy of the changed dictionary entries. Deleting a
  note takes its pop-up too, and undo puts them back in the same place in the stacking order.
  Tests: `annotationEdit.test.ts`, and the fixture sweep moves, recolours, edits and deletes on
  every editable fixture.
- **UI:** `apps/web/src/annotate/SelectLayer.tsx`, with the geometry in `edit.ts`
  (unit-tested).
- **Checked:** in Chromium end to end (select, move, resize, recolour, nudge, delete, undo,
  edit text, save), and the saved file in pdf.js.
- **Not yet:** resizing drawings, lines and highlights (they can be moved, recoloured and
  deleted), changing line width, and selecting several annotations at once. Signatures and
  other stamps PDFoctopus adds are marked "locked" for other apps, but PDFoctopus itself can
  still move and delete them.

### 7. Phase 2: stamps (2026-11-18)

**Stamp**, next to Sign, Initials and Date, opens a dialog. Pick a stamp (Approved, Not
approved, Draft, Confidential, Final, Reviewed, Paid, Received) or type your own words, pick a
colour, and optionally add a second line: a date (one click for today's) or a name. Then
place it like a signature: drag it, resize it, Apply. It can be selected, moved, resized and
deleted afterwards like any annotation.

- **Engine:** `addTextStamp` in `packages/core/src/engine.ts`, drawing in `textStamp.ts`, and
  the limits, names and layout in `stampRules.ts` (no MuPDF there, so the app shares the
  layout for its preview). A stamp is a Stamp annotation with its own appearance: a rounded
  border, the main line in Helvetica Bold and the optional second line in Helvetica, drawn as
  vector graphics, scaled to fit its box without
  stretching, and turned upright on a rotated page. Stamps that say a standard name get it as
  /Name (/Approved, /Draft, …) so other apps know what they are. MuPDF's `update()` resizes a
  stamp's box to fit its stock "Draft" look, so the box is put back afterwards. Tests:
  `textStamp.test.ts` (including that a stamp on a rotated page looks the same as on an
  unrotated one), and the fixture sweep stamps every editable fixture.
- **UI:** `apps/web/src/sign/StampDialog.tsx`, the preview in `textStampPreview.ts`.
- **Checked:** in Chromium end to end, on a rotated page too, and the saved file in pdf.js.
- **Limits:** the standard fonts cover printable Latin-1 only (Latin letters with their accents,
  digits and common punctuation), so text in other scripts (or symbols such as ✓) is refused
  with a message, and "Today's date" falls back to English in locales that write dates in other
  scripts; embedding a font would lift that. Custom stamps aren't
  remembered between sessions yet.

### 8. Phase 2: images (2026-11-18)

**Image**, next to Stamp, puts a picture on the page: a logo, a photo, a screenshot. Choose a
PNG, JPEG, WebP, GIF, BMP or AVIF file, or drop one onto the open document (a dropped PDF
still opens instead). Then place it like a signature: drag, resize, Apply. Afterwards it can be
selected, moved, resized (keeping its proportions) and deleted.

- **In the browser** (`pictureToImage` in `apps/web/src/sign/stampImage.ts`): the camera's
  orientation is applied, pictures are scaled down to 2,400 pixels on their longer side, pictures over
  100 megapixels are refused before they're decoded (the size is read from the file's header),
  photos become JPEG, pictures with transparency stay PNG, and PNG or GIF files normally stay PNG
  (a large opaque one is re-encoded as JPEG if its PNG would be over the engine's 10 MB limit).
  Anything still over the limit is made smaller. Nothing leaves the device.
- **Engine:** the existing `addImageStamp` with kind `image`. Unlike signatures, pictures
  aren't marked "locked", so other apps let them be moved too. New tests: a JPEG photo is
  drawn where it was placed and saved compressed, and pictures aren't locked.
- **Size:** a new picture fits a 220-point square (a portrait photo isn't page-high).
- **Checked:** in Chromium end to end: a sideways camera photo comes in upright, a transparent
  PNG dropped on the page keeps its transparency, a file that isn't a picture gets a message;
  the saved file in pdf.js.
- **Not yet checked:** real phone photos, and the saved files in Adobe Reader (see the images
  list in TESTING.md).

### 9. Phase 2: redaction (2026-11-19)

The **Redact** tool in the Annotate row marks an area; **Redact all** next to the search box
marks every match. Marks are red outlines and remove nothing. **Apply redactions** (shown
while there are marks) asks for confirmation, then removes the text, pictures and drawings
under every mark for good and draws black boxes in their place. Annotations under a mark
(comments, highlights, links) are deleted too. Applying is one undoable step until the file is
saved; saving a redacted file clears the undo history, so the removal is final from then on.

- **Saving after a redaction rewrites the whole file.** An incremental save keeps the original
  bytes, and with them the removed text (checked: the original section of an incremental save
  still read "Secret agent Bond here"). The engine forces a full save once redactions are
  applied (`DocumentInfo.redacted`), whatever it's asked for, and the confirmation says so,
  including that digital signatures stop being valid. That's the user's agreement the
  "incremental unless agreed" rule asks for.
- **Engine:** `addAnnotation({ kind: "redact" })`, `markForRedaction` and `applyRedactions` in
  `packages/core/src/engine.ts`, using MuPDF's redaction (text removed, image pixels blacked
  out, and any drawing a mark touches removed entirely, so nothing partly covered is left to
  recover; a table border crossing a mark goes with it). MuPDF writes the pages' new content as new objects, so
  undo puts the old `/Contents`, `/Resources` and `/Annots` back. MuPDF leaves other
  annotations alone, so the engine deletes those under a mark itself, and empties each deleted
  one: a reply (/IRT) or a tagged PDF's structure tree can still point at it, and a full save
  keeps whatever is pointed at. Its entries are kept in memory for undo.
- **Form fields are refused:** a field's value lives in the form, not only on the page, so
  deleting its box would leave the value in the file. Apply says which page, asks for the form
  to be flattened first, and does nothing.
- **Tests:** `redaction.test.ts` covers marking areas and search results (text inside form
  XObjects too), the black box, annotations and pop-ups under a mark, undo/redo, rotated pages,
  the form-field refusal, bad input, and that the saved file isn't incremental and doesn't
  contain the word even fully decompressed. The fixture sweep redacts the middle of the first
  page of every editable fixture, saves, and checks it reopens without repair; where the mark
  covers a form field, it checks the refusal left the mark and the page as they were.
- **Checked:** in Chromium end to end (Redact all on a name, a box mark, apply, search finds
  nothing, save), and the saved file in MuPDF (no trace of the name) and pdf.js.
- **Redact all** refuses when the search stopped at its 5,000-match limit, rather than mark
  only some matches.
- **Not covered yet:** the document's title and other metadata, bookmarks, attachments and
  hidden layers aren't changed (the dialog says so); a later version could offer to clear them.
- **Not yet checked:** the saved file in Adobe Reader (search for and copy around a redacted
  word), and real documents; see the redaction list in TESTING.md.
  A mark removes every letter it touches, even partly.

### 10. Phase 2: filling in forms (2026-11-19)

Opening a PDF with a form says so in the status line. With no tool picked, every field that can
be filled in (not read-only, signature or button fields) has a real input over it: click a text
field and type (Tab goes to the next field; leaving the field, or Enter in a one-line field,
puts the text in; Escape puts back what was there), click a checkbox or radio button, or pick
from a dropdown (or type, if it takes typed answers). Each change is one undoable step, and
saving appends the changes to the file (an incremental save). **Flatten form**
(shown when the file has fields) asks first, then turns every field into ordinary page content.

- **Engine:** `listFields`, `setFieldValue` and `flattenForm` in `packages/core/src/engine.ts`,
  helpers in `forms.ts`. Values are checked per kind (a dropdown only takes one of its options,
  a radio button can only be chosen, read-only fields are refused). Undo puts back the field's
  `/V`, `/AS` and `/AP` on the field and all its boxes; MuPDF draws a new appearance stream for
  each change, so the old one is still there to go back to.
- **A field is found by its name (`/T`)**, walking up `/Parent`, not by `/FT`: some files
  repeat `/FT` on every box, and then a radio group's boxes looked like separate fields.
- **XFA:** a "hybrid" form (AcroForm plus an XFA copy, like the IRS W-9) is filled in through
  its AcroForm, and the XFA copy is removed in the same step (undo puts it back), because Adobe
  Reader shows the XFA copy and would show the old values. A form that's only XFA can't be
  filled in; opening one says so.
- **Flattening** uses MuPDF's bake, and removes the AcroForm. If the form asks apps to draw
  its fields (`NeedAppearances`), the text and dropdown boxes are drawn first, because some
  files (the LibreOffice fixture) leave values with empty appearances and flattening keeps only
  appearances. Undo restores every page's `/Contents`, `/Resources` and `/Annots`, the
  AcroForm and those appearances.
- **Redaction** of a field is still refused, but now says to flatten the form first; after
  flattening, the field's value is ordinary page content and is redacted like any text.
- **Date fields** are text fields with a format script; they're filled in as text. Scripts
  (formatting, calculations, validation) don't run.
- **Tests:** `forms.test.ts` (every kind of field, undo/redo, incremental save, flattening,
  NeedAppearances, hybrid and XFA-only forms, refusals, redaction after flattening), plus a
  fixture sweep that fills the first text field and checkbox of every fixture with a form,
  saves, and checks the file reopens without repair and keeps the value.
- **Checked:** in Chromium on the LibreOffice form (text, Tab to the next field, checkbox,
  dropdown, save, flatten, undo) and the IRS W-9.
- **Not yet checked:** the saved files in Adobe Reader and other viewers; see the forms list in
  TESTING.md.

### 11. Phase 2: building forms (2026-11-19, issue #21)

A **Form** row of tools: **Text field**, **Checkbox**, **Radio button**, **Dropdown**,
**Date** and **Signature field**. Pick one and drag a box on a page (a click gives a box of the
usual size); a dialog asks for the name (one is suggested), whether it's required, a default
value, a dropdown's options, or a radio button's group and value. **Edit fields** outlines every
field; click one to rename it, change whether it's required, its default or options, or delete
it. Each change is one undoable step, and saving stays incremental.

- **Engine:** `addField`, `updateField` and `deleteField` in `packages/core/src/engine.ts`,
  helpers in `formBuild.ts`. MuPDF's JavaScript API can't create widgets, so the field and
  widget dictionaries are built by hand (and the AcroForm, with Helvetica as `/Helv`, if the
  file has none); calling `setRect` before `update()` makes MuPDF draw the new field.
- **Radio buttons** with the same name join one group; each has its own value (its "on" state),
  and two in a group can't share one. Deleting a group's last button removes the group.
- **Dates** are text fields with Acrobat's `AFDate_FormatEx`/`AFDate_KeystrokeEx("yyyy-mm-dd")`
  scripts, for apps that run them. **Signature fields** are empty `/Sig` boxes, to sign in an
  app that supports digital signatures (signing in PDFoctopus is Phase 5).
- **Names** must be unique (a radio group's buttons share theirs) and can't contain a dot,
  which separates the parts of a full name. A new default value is shown in a field that's
  empty or still shows the old default; changing a dropdown's options clears an answer that's
  no longer offered.
- **Hybrid forms** (the IRS W-9): adding, changing or deleting a field removes the XFA copy in
  the same step (undo puts it back), as filling in does, so Adobe Reader shows the change.
- **Options** are only rewritten when they change, and an option kept from before keeps its own
  label (`["CA", "California"]`); a dropdown that takes typed answers keeps one.
- **Undo** snapshots the entries a change touches (the page's `/Annots`, the form's `/Fields`
  and resources, a group's `/Kids`, or the field's `/T`, `/Ff`, `/DV`, `/Opt` and value) and
  puts them back.
- **Tests:** `formBuild.test.ts`: each kind on a blank PDF, adding a text field to (and
  deleting one from) a file with a form, saving
  (incremental, reopens without repair, the new fields can be filled in), radio groups,
  defaults, date scripts, a rotated page, renaming and other changes, deleting (one radio
  button, a whole group, a file's own field), undo/redo, and refusals.
- **Checked:** in Chromium end to end: each kind added to the generated contract, a duplicate
  name refused in the dialog, a field renamed and made required, one deleted, the renamed field
  filled in and saved; the saved file checked in MuPDF.
- **Not covered yet:** moving and resizing fields, tab order, fonts and text alignment,
  maximum length, calculations and validation scripts.
- **Not yet checked:** the saved files in Adobe Reader and other viewers; see the list in
  TESTING.md.

### 12. Phase 3: passwords and permissions (2026-11-19)

**Password** (page tools row) opens a dialog: require a password to open the file, limit what
people can do with it (print, copy, change the content, comment, fill in forms, organise
pages) behind a permissions password, or both; or remove the file's password. It takes effect
when the file is saved, which then rewrites the whole file (the dialog says so, and that
digital signatures stop being valid), and it's one undoable step until then.

- **Engine:** `setPassword`, `removePassword` and `unlockPermissions` in
  `packages/core/src/engine.ts`, helpers in `security.ts`. MuPDF writes AES-256 (Standard
  security handler V5 R6) when saving with `encrypt=aes-256` and the passwords and `/P`;
  `encrypt=none` removes it. Reading for accessibility is always allowed; "print" allows
  high-quality printing too.
- **Permissions are read from `/Encrypt /P`**, not MuPDF's `hasPermission`, which reports
  editing as allowed when it isn't.
- **A file that restricts anything** can only have its password or permissions changed once
  unlocked with its permissions (owner) password: when opening, or in the dialog afterwards.
  Otherwise anyone with the open password could remove the limits.
- **Saving a protected file without changing its password** keeps its encryption, whether
  the save appends (as usual) or rewrites.
- **Passwords can't contain a comma** (MuPDF's writer options are comma-separated) and are at
  most 127 bytes; any language works.
- **Tests:** `security.test.ts`: `/P` bits, open password, permissions only, both passwords,
  undo before saving, unlocking, removing, refusals, a non-English password, and saving a
  protected file by appending and rewriting.
- **Checked:** in Chromium end to end (protect with both passwords and limits, save, reopen
  with the open password, unlock with the permissions password, remove, save), and the saved
  files with qpdf (R6, AES-256 for streams, strings and files; refused without the password;
  the permissions as set; the unprotected copy opens without one).
- **Not yet checked:** Adobe Acrobat and Reader (see TESTING.md). PDFoctopus doesn't yet
  enforce a file's own limits on what can be done in it, besides changing its password.

### 13. Phase 3: compress (2026-11-19)

**Compress** (page tools row) opens a dialog with three presets: **High quality** (the file is
rebuilt: unused objects dropped, streams and fonts compressed, objects packed into object
streams; pictures untouched), **Balanced** (also pictures scaled to at most 200 dpi
over the largest page, JPEG quality 80) and **Smallest** (120 dpi, quality 60, and photos stored
losslessly become JPEG). It shows the size now and the copy's size, and saves the copy as a new
file ("name (compressed).pdf"). The open document isn't changed, so the rule about rewriting
files doesn't come into it.

- **Engine:** `compressedCopy(preset)` in `packages/core/src/engine.ts`, helpers in
  `compress.ts`. MuPDF's image rewriting isn't in its JavaScript build, so each picture is
  decoded, scaled with `Pixmap.warp`, encoded as JPEG and written back into the same object,
  and only kept if it's at least 10% smaller.
- **No duplicate merging** (`garbage=deduplicate`): it took 84 seconds on the 44,000-object
  SF86 form and saved under 1%; without it that form compresses in about a second.
- **Left alone:** masks and pictures used as masks, 1-bit pictures (scans, JBIG2, CCITT),
  pictures with decode arrays or colour key masks, DeviceN and Lab pictures, and pictures over
  100 megapixels.
- **Passwords:** a password set (or removed) in the Password dialog applies to the copy. A file
  with a password that isn't being changed is refused, as its passwords aren't known to protect
  the copy the same way.
- **MuPDF's memory moves when it grows,** so bytes it returns (`asUint8Array`, `asJPEG`) are
  copied before anything else runs; two bugs of that kind were found by the browser test on a
  21 MB file and fixed before committing.
- **Tests:** `compress.test.ts`: big pictures scaled down for Smallest (and less for
  Balanced), High leaves them alone, masks and 1-bit pictures untouched, unsaved changes
  included, the open document unchanged, and passwords carried over or refused.
- **Checked:** in Chromium (a 21 MB photo PDF to 95 KB with Smallest; High says it can't be
  made smaller; the copy saved), and on the larger fixtures.
- **Not covered yet:** a picture shown small on its page is only scaled down to the page's
  size, not to the size it's shown at; fonts aren't subset.

### 14. Phase 3: create (2026-11-19)

**New** (top bar, and "Make a new PDF" on the start screen) opens a dialog with three tabs:
**Blank pages** (how many, paper size, landscape), **Pictures** (add several, put them in
order, then either on paper with a margin, turned to suit each picture, or each page the size
of its picture at 96 dpi) and **Text** (type, paste or open a .txt, .md or .html file, and say
which it is). Paper defaults to US Letter in the Americas' Letter countries and A4 elsewhere.
The new PDF opens as an unsaved document: closing warns, and the first Save asks where to put
it.

- **Engine:** `createPdf(spec)` in `packages/core/src/create.ts`, run in the worker (loaded
  lazily, after the engine, like everything that uses MuPDF: a static import loaded MuPDF
  before the engine and left "Loading the PDF engine…" showing for good).
- **Text and Markdown** become HTML with a simple style sheet (sans-serif 11 pt, ¾-inch
  margins); **HTML** is used as it is, with only the margin added. MuPDF lays it out and
  `DocumentWriter` writes the pages; then fonts are subset (an HTML page with a few Chinese
  characters went from 3.8 MB to 55 KB). Pictures, style sheets and fonts linked from elsewhere
  aren't fetched, and scripts don't run.
- **Markdown** (`markdown.ts`): headings, paragraphs, emphasis (not inside snake_case words),
  code spans and fenced blocks, block quotes, nested lists, links (http, https, mailto and #
  only; one level of brackets in a URL), horizontal rules and pipe tables. Raw HTML is shown
  as text, and pictures become their description.
- **Pictures** are read in the browser with the Image tool's `pictureToImage` (100-megapixel
  limit, the camera's orientation applied, larger ones scaled to 2400 pixels), then placed by
  the engine.
- **Tests:** `create.test.ts` (each paper size and orientation, page limits, pictures at their
  own size and on paper in order, text across several pages with non-Latin text, Markdown, HTML
  with remote links and scripts, small output) and `markdown.test.ts`.
- **Checked:** in Chromium: three blank pages, a Markdown shopping list with a table, and two
  pictures reordered (portrait page first, then landscape), saved as "Pictures.pdf".
- **Not covered yet:** HTML layout is MuPDF's (no flexbox or grid; nested lists are indented
  oddly), there's no page numbering or headers, and pictures can't be cropped or rotated in the
  dialog.

### 15. Phase 4: export, PDF to pictures and text (2026-11-19)

**Export** (top bar, next to Save as) saves pages as **PNG** or **JPEG** pictures (72, 150,
300 or 600 dpi; JPEG at high, medium or low quality), **SVG** drawings, **plain text** or a
**web page (HTML)**. Choose all pages, this page, the selected pages, or a range such as
"1-3, 5". Pictures and SVG are one file per page, in a ZIP when there are several
("report-page-03.png", numbered to sort); text is one .txt (a form feed after each page, as
pdftotext does) and HTML one .html with each page as a sheet. Everything happens on the
device, and the open file isn't changed.

- **Engine:** `exportPage(page, options)` exports one page at a time (`convert.ts`), so a long
  document shows progress ("Exporting page 31 of 500…"), can be stopped, and only one page's
  pixels are in memory at once (about 15 pages a second at 150 dpi in Chromium). Unsaved
  changes, annotations and form fields are included. Pictures over 60 megapixels are made
  smaller, and record their resolution so they print at the page's size.
- **Files** (`exportFiles.ts`, no MuPDF, so the UI uses it directly): names, the HTML wrapper
  and a small ZIP writer (`zip.ts`: stored, UTF-8 names, checked with Python's `zipfile` and
  `unzip -t`). The HTML page has a Content-Security-Policy that blocks scripts and anything
  from elsewhere. An export over 1.5 GB is refused before it's saved.
- **Permissions:** a file that doesn't allow copying its content can't be exported until its
  permissions are unlocked with the permissions password.
- **Saving** asks for a file of the right kind (`chooseDestination` takes a file kind now).
- **Toolbar:** the search box now takes the room the top bar has left, and keeps none for the
  match count before a search, so Export fits on one line at 1280 pixels.
- **Tests:** `export.test.ts` (sizes at each resolution, JPEG quality, unsaved rotation, text,
  SVG and escaped HTML, bad pages and options, the pixel limit, the copy permission, file
  names, ZIP contents read back with CRCs) and `ExportDialog.test.ts` (which pages).
- **Checked:** in Chromium: each format from a two-page contract (the HTML opened and looks
  like the pages), a bad range explained, a 500-page export stopped at page 30 with nothing
  saved, and a file that forbids copying refused.
- **Not covered yet:** text from scanned pages (no OCR), HTML keeps positions but not links,
  and SVG text is drawn as shapes (it can't be selected or searched).

### 16. Phase 5: certificate signing (2026-11-19)

**Sign** (page tools row) has a new **Digital ID** tab: open a `.p12` or `.pfx` file with its
password, add a reason and place if wanted, then either place a new box on the page (dragged
into place like a signature) or sign an empty signature field the document already has. The
box says "Digitally signed by", the name from the certificate, the date and time, and the reason
and place. The signature is PAdES baseline B-B and covers the file with any unsaved changes;
**Save** writes it. The file, password and key never leave the browser: the key is imported
into WebCrypto as non-extractable, for signing only, and is dropped once the signature is made
(or the dialog is closed). Nothing is stored.

- **Engine:** `prepareSignature` and `finishSignature` in `packages/core/src/engine.ts`, with
  `signatureField.ts` (the field, its appearance and the signature dictionary) and
  `signature.ts` (finding and filling in the placeholders in the saved bytes). MuPDF can't sign
  from JavaScript, so the dictionary is written by hand (`/Filter /Adobe.PPKLite`,
  `/SubFilter /ETSI.CAdES.detached`, `/M`, a wide `/ByteRange` and `/Contents` as zeros, 16 KB
  or more depending on the certificates). The work is done on a copy opened from the file as it
  would be saved now, saved incrementally, then `/ByteRange` is filled in without changing the
  file's length, and the signature is written over the zeros.
- **The signed file becomes the open document,** so later changes are appended after the
  signature and leave it valid (it then shows they were made later). Signing can't be undone
  (the history starts again); closing without saving drops it. Saving without changes gives
  back the signed file byte for byte.
- **Refused** (with a message saying what to do) when the next save would rewrite the file:
  after redacting, with a password change waiting, a file that has a password (not supported
  yet), or a damaged file that was repaired.
- **Signature** (`packages/sign`, PKI.js 4.0.1 and asn1js 4.0.0, loaded only when the Digital ID
  tab is used): a detached CMS SignedData with contentType, messageDigest (SHA-256) and
  signingCertificateV2 signed attributes, no signingTime (PAdES puts the time in `/M`), and the
  signer's certificate plus the others in the `.p12` (its chain). RSA (PKCS #1 v1.5) and ECDSA
  (P-256, P-384, P-521) keys, with SHA-256. Expired and not-yet-valid certificates, and ones
  whose key usage doesn't allow signing, are refused.
- **`.p12` files** must use AES (PBES2) encryption, which OpenSSL 3, current Windows ("AES256-SHA256"
  when exporting) and most providers use. (Older files with 3DES or RC2 work since item 18.)
- **Tests:** `packages/sign/src/sign.test.ts` (loading RSA and EC IDs, a wrong password, old
  encryption, not a `.p12`, expired certificates; signing a new box and an existing field, two
  signatures with the first still valid, changes before and after signing, the refusals, and a
  signature too big for its space; each signature checked with PKI.js against the test CA) and
  `packages/core/src/signature.test.ts` (placeholders, rotated pages, the open document left
  alone). Test IDs are in `fixtures/test-ids` (test keys only, see fixtures/README.md).
- **Checked independently with pyhanko:** `fixtures/generated/signed-by-pdfoctopus.pdf` and
  `-twice.pdf` are validated by `check-signatures.py` (intact, trusted with the test CA, PAdES
  B-B, and the first signature still valid after the second), and the CI `signatures` job signs
  fresh copies with each pull request's code and checks those too.
- **Checked:** in Chromium end to end: a wrong password and an old 3DES file refused with
  clear messages; the invoice signed in a new box, saved, reopened and signed again with the EC
  ID, saved; the contract signed in its empty "Approver" field. pyhanko reports every signature
  intact and trusted, and the first one still valid after the second.
- **Not covered yet:** timestamps (B-T), the Windows certificate store and smart cards (later
  Phase 5 work). Names in the box that aren't in Latin-1 show as "?" (the certificate still has
  the right name). Not yet checked in Adobe Acrobat Reader; see TESTING.md. (The signature panel
  is item 17.)

### 17. Phase 5: signature panel (2026-11-20)

When a signed file is opened, a banner under the toolbar says who signed and whether the
signatures are intact, intact with changes allowed after signing (comments, form filling, more
signatures), changed after signing, or broken. **Signatures** in the banner lists each one:
signer, time, reason, place, page, which version of the file it covers, the certificate and its
chain, the hash, and what was changed after it. Who signed is shown as the certificate says; it
isn't checked against a trust list (the browser has none), and the panel says so. After signing
with the Digital ID tab the new signature shows as intact straight away.

- **Engine:** `inspectSignatures` in `packages/core/src/engine.ts`, with
  `signatureCheck.ts`. For each signed field it reads the signature dictionary, checks the
  `/ByteRange` (starts at 0, leaves out exactly the `/Contents` hex string, which must be the
  field's own, and ends where a saved version ends: `startxref`, a number and `%%EOF`) and
  reads the signature from the file's bytes. If the file was added to after a signature, the signed version (the bytes up to
  the end of its byte range) is opened on its own and compared with the whole file object by
  object: annotations added or changed, form fields filled in, more signatures (with their fields
  and appearances), the form's field list and the pages' `/Annots` lists are the allowed kinds;
  anything else (a page's content, page tree, catalogue, or any other existing object) is
  "other". It's checked against the file as opened, not unsaved changes. The opened file's bytes
  are kept only if it has signatures.
- **Limits** (hostile files): 50 signatures, 1 MB per signature, 300,000 objects and 256 MB of
  streams compared per signature; past those, or when the signed version can't be read cleanly,
  the change is "unknown" and shown as "changed after signing", never as harmless.
- **Crypto** (`packages/sign/src/verify.ts`, PKI.js and WebCrypto, loaded only for signed files):
  hashes the signed bytes (SHA-256/384/512; SHA-1 works but is flagged as weak) and compares
  them with the messageDigest attribute, then checks the signer's signature over the signed
  attributes (RSA PKCS #1 v1.5, RSA-PSS, ECDSA P-256/384/521). Also `adbe.pkcs7.sha1`. The chain
  the signature carries is built and each link's signature checked; a certificate that was
  expired or not yet valid at the signing time (`/M`, or the signingTime attribute) is flagged.
  Timestamps are checked since item 18.
- **Tests:** `packages/sign/src/verify.test.ts` runs our validator over every signed fixture and
  checks the same intact and changed-after-signing results as pyhanko's expectations in
  `check-signatures.py` (trust aside). The one difference is deliberate: for
  `signed-then-annotated.pdf` pyhanko's strict policy says "OTHER", we say "comments added".
  Tampered files: a byte flipped inside the signed range or in the signature (broken), page
  content replaced, an existing content stream rewritten or a page added in a later update
  ("other"), a note added by our editor (comments), a re-save with no changes, a byte range
  that doesn't start at 0, a content stream replaced by one marked `/Type /XRef` ("other"), a
  stream's bytes changed in place, a broken certificate chain (a warning), and "%%EOF" inside
  a stream (not a version end). Also our own signing then checking (RSA then EC, the first
  "changed: more signatures"). `signatureCheck.test.ts` covers the byte-level checks, and
  `fixtures.test.ts` reads the signatures of every fixture.
- **Checked:** in Chromium at 1280 × 900: each signed fixture shows the banner and panel as
  above; the invoice shows no banner; signing it with the RSA test ID shows the new signature as
  intact, and so does the saved file when reopened.
- **Not covered yet:** a trust list (marking certificates as trusted), revocation (OCSP, CRLs),
  DocMDP (certifying signatures' permissions), and highlighting what changed
  on the page. Not yet compared with Acrobat's panel; see TESTING.md.

### 18. Phase 5: timestamps and older digital IDs (2026-11-20)

**Trusted timestamps (PAdES B-T).** The Digital ID tab has "Add a trusted timestamp", off by
default, with DigiCert (the default) or Sectigo as the timestamp server; the choice is
remembered in the browser. Once the signature is made, the SHA-256 hash of its signature value
(never the file) goes to the server in an RFC 3161 request with a nonce. The answer is checked
(granted, the hash we sent, our nonce, the token's own signature, a timestamping certificate
whose extended key usage is critical and timeStamping only, and that this certificate chains to
that server's own root, bundled in `packages/sign/src/tsaRoots.ts`) and added as the signatureTimeStampToken unsigned attribute. Room for it is set
aside (12 KB more); if the token is bigger than that, the file is prepared again with more room
and signed again. If the server can't be reached or its answer doesn't check out, signing stops
with the reason and asks whether to sign without a timestamp: the timestamp asked for is never
dropped silently.

- **Desktop only.** Neither server sends CORS headers (checked 2026-11-20: DigiCert answers the
  preflight with 501, Sectigo with no Access-Control headers, and neither sends them on the
  POST), and DigiCert's is plain http, which an https page can't call. So the web app shows the
  option switched off with "Timestamps are available in the desktop app", and the desktop app
  sends the request from Rust (`timestamp_request` in `apps/desktop/src-tauri/src/lib.rs`, ureq
  with rustls): it takes a server name, not an address, so only those two servers can be
  reached, with a request of at most 1 KB, an answer of at most 256 KB, no redirects and a 30 s
  limit. The app's own commands now need a permission in `capabilities/default.json` too
  (`build.rs` lists them).
- **Trusted roots:** DigiCert Trusted Root G4 and DigiCert Assured ID Root CA for DigiCert,
  Sectigo Public Time Stamping Root R46 and USERTrust RSA for Sectigo (with their SHA-256
  fingerprints in `tsaRoots.ts`; checked against real tokens). DigiCert's server only answers
  over plain http (https connections are reset), which is why the root check matters.
- **Checking:** `verifySignature` checks a timestamp token's signature, that its hash is of the
  signature value, the timestamp server's certificate (timestamping only, valid at that time)
  and whether it chains to one of the bundled roots. Only then does the panel say "Timestamped
  by … at …" and use its time (not the claimed `/M`) for "was the certificate valid when it was
  signed". A timestamp from any other server shows as present but not verified against a trust
  list (a warning), and `/M` is used. A timestamp that doesn't check out is a warning; neither
  breaks the signature.
- **Code:** `packages/sign/src/timestamp.ts` (request, checks, token), `cmsCheck.ts` (shared
  signer checks), `cms.ts` and `signWithRoom` in `index.ts`; `apps/web/src/sign/timestamp.ts`.
- **Tests:** `timestamp.test.ts` with an in-process test timestamp server (`testTsa.ts`, key in
  `fixtures/test-ids/test-tsa.p12`): the request (and a fixed DER example), a good answer
  embedded byte for byte, fetch with the right method and type, more room when needed, the
  timestamp's time used for validity, a home-made server refused (and its timestamp not
  trusted in a file), certificates with a non-critical or wider extended key usage refused, and
  refusals for a rejected request, a wrong hash, a wrong
  or missing nonce, a bad signature, no certificate, garbage, HTTP errors and no network.
  `signed-by-pdfoctopus-timestamped.pdf` is checked by pyhanko in CI as B-T (timestamp intact,
  trusted with `trust/pdfoctopus-test-tsa-ca.pem`, for this signature). By hand: files
  timestamped by the real DigiCert and Sectigo servers (from Node and from the Rust command)
  passed our check and pyhanko's, trusted against the system roots.

**Older `.p12` files** with 3DES or RC2 encryption (older Windows and macOS exports) now open:
the PKCS #12 key derivation (RFC 7292 appendix B), pbeWithSHAAnd3-KeyTripleDES-CBC,
2-KeyTripleDES, 128BitRC2 and 40BitRC2, and the integrity check (HMAC with SHA-1 or SHA-2, keyed
by the same derivation) are ours, in plain TypeScript (`pkcs12Pbe.ts`, `legacyCiphers.ts`; no
new dependency). AES files still go through PKI.js. The password and decrypted key bytes are
wiped after use. RC4 and anything else still gets "isn't supported", with how to export again.

- **Tests:** known answers for DES (Grabbe's worked example, FIPS 81), triple DES (NIST SP
  800-67), RC2 (RFC 2268), the key derivation and 3DES PBE (Go's x/crypto/pkcs12 vectors) and
  more derivations and CBC ciphertexts from OpenSSL 3.0.13, committed as hex. `test-signer-3des.p12`
  and the new `test-signer-rc2.p12` open, sign and verify; wrong passwords and RC4 are refused.
- **Not covered yet:** timestamps in the web app (see TESTING.md, "Needs you"), long-term
  validation (B-LT: revocation data), and checking Acrobat's view of a timestamped signature.

### 19. Phase 6: single-line text edits (2026-11-26)

**Edit text** (start of the Annotate row) outlines every line of text on the page: purple if it
can be edited, grey and dashed if not (hover or click for the reason). Click a line, type, and
press Enter to apply or Escape to cancel. The new text starts where the line did, in the same
font, size, colour and spacing, and nothing else on the page moves. **?** next to the tool says
what can and can't be edited. It's one undoable step, and saving stays incremental.

- **Engine:** `listTextLines`, `checkTextEdit` and `editTextLine` in
  `packages/core/src/engine.ts`, with `textEdit.ts` (finding and rewriting lines),
  `contentStream.ts` (a bounded content stream tokenizer and parser that keeps each operator's
  byte range), `textFonts.ts` and `fontEncoding.ts` (widths, encodings, ToUnicode CMaps,
  standard fonts).
- **How:** MuPDF's structured text (of the page's own content, not annotations) gives the lines.
  The content streams are followed operator by operator (text state, CTM, clipping, marked
  content) to work out where every glyph lands, and glyphs are matched to MuPDF's characters by
  position. Parts of a line MuPDF splits at a wide gap but one operator draws are joined.
  Only the operators that draw the line change: the first draws the new text, as a TJ array in
  the line's own font; the line's part of each other operator becomes a move of the same
  length (`[n] TJ`), so text after it in the same text object stays put. Glyphs before and
  after the line in the same operator (a table drawn by one TJ) are kept. Every other byte is
  unchanged, and the new stream replaces only the one it came from; undo puts the page's
  original streams back, byte for byte. "Actual text" marks around the old words are dropped.
- **Fonts:** a character is written in the line's own font only when the font is known to have
  its glyph (its ToUnicode map, a `/Differences` name, or the embedded program). Otherwise a
  standard font (Helvetica, Times or Courier, bold and italic matched, the family chosen by
  style and widths) is added to the page and used, for the whole line if it has every
  character, else only for the missing ones; the user is told which characters and font first.
  Characters neither has (Cyrillic, say) are refused.
- **Checked after every edit:** the page is read again and every other line must still be where
  it was, and the new text there; if not, the edit is undone and refused.
- **Warnings** (before applying): a stand-in font, text longer than the room before the next
  thing on the line or the page edge (allowed), a line that had several fonts, and a signed
  file (once per file). Text that would run past a clipping edge (a table cell) is refused, and
  under a clipping shape that isn't an upright rectangle (a curve, a slant) the new text can't
  be longer than the old. A stand-in font keeps the line's word spacing.
- **Refused, with the reason:** Chinese, Japanese and Korean text, right-to-left and vertical
  text, slanted or mirrored text, partly hidden (clipped) text, invisible text (scans' OCR
  layers), clipping text, Type 3 fonts, text in form XObjects, fonts with other encodings, text
  mixed in with other lines in one operator, and pages whose content can't be read (or past the
  limits: 32 MB of content, a million operators). Files whose permissions don't allow changes
  are refused until unlocked.
- **The page doesn't load MuPDF:** limits the app uses are in `textLimits.ts`, and
  `index.test.ts` checks nothing the package index reaches at run time imports MuPDF. Text
  being typed is kept by the app with its page held loaded, so scrolling away doesn't lose it.
- **Also fixed:** a second save of a file that uses cross-reference streams pointed its /Prev
  at a section that isn't there, so it needed repair or didn't open (`fixUpdatePrev`).
- **Tests:** `contentStream.test.ts` (strings, escapes, hex, nested brackets, TJ arrays,
  comments, inline images, broken input, limits) and `textEdit.test.ts`: the invoice edited
  (new text there, old gone, every other line where it was, pixels changed only around the
  line, incremental save that reopens unrepaired, undo restoring the exact streams), a body
  line on both contracts and two TeX files, the fallback font and its warning, refused
  characters, too wide, stale lists, each refusal on made-up pages, `'` and `"`, one cell of a
  one-TJ table, actual text, several content streams, rotated pages; a sweep listing the lines
  of the first two pages of every fixture (under a minute); and on eight fixtures, up to 25
  lines each edited and undone with a render compared before and after.
- **Checked:** in Chromium at 1280 × 900: the invoice edited, a line with "Ü" and "ö" (warning,
  then Helvetica), Escape, the help, saved, reopened with the new text; the CJK file refused.
- **Not covered yet:** paragraphs (done in item 20), multi-column, RTL and CJK (step 3), text in
  form XObjects, and adding glyphs to subset fonts (a standard
  font is used instead). Not yet checked in Acrobat; see TESTING.md.

### 20. Phase 6: paragraph reflow (2026-11-26)

With **Edit text** on, click a line that's part of a paragraph and **Edit paragraph** appears
above it. It opens a box over the whole paragraph; the new text flows from line to line inside
the paragraph's box, in its font, from its left edge, on its baselines, lined up as it was
(left, right, centred or justified). A line break typed starts a new line. **Ctrl+Enter** or
**Apply** applies it, **Esc** cancels. Nothing else on the page moves. One undoable step.

- **Engine:** `paragraphs.ts` (finding paragraphs, planning the edit), `checkParagraphEdit` and
  `editParagraph` in `engine.ts`; `listTextLines` now also lists the page's paragraphs.
  `textEdit.ts` was split up so a paragraph reuses the line edit's pieces (`prepareLine`,
  `pickFonts`, `lineReplacements`, `finishEdits`), and now keeps where other shapes, lines and
  images are drawn.
- **Finding paragraphs:** lines one above the other, in the same font and size, with nothing
  drawn between them (a table's rules keep its rows apart), evenly spaced, and lined up the
  same way. The first line may be indented or hanging (a list item). A line that starts with a
  list number or bullet starts a new paragraph, and so does one whose first word would have
  fitted on the line before. Justified: every line but the last reaches the right edge (three
  lines or more, or stretched spaces). A word broken with a hyphen is joined up in the text.
  Bounded: 5,000 lines a page, a window of 200 lines below each, a budget for shapes.
- **Editing:** the text is broken into lines with the paragraph's own widths (Tc, Tw and Tz
  included). Each old line is rewritten exactly as a line edit would be, so it keeps its own
  place, font, colour and spacing; justified lines get a move after each space, lines on the
  right or centre a move before the text. Leftover lines are emptied (the space stays blank).
  Extra lines are drawn under the last one by its own operator, which then moves the text
  position back exactly where it was (`Td` back, then a `TJ` move), so later text in the same
  text object stays put. A character the paragraph's font lacks uses a standard font for that
  character only (a line edit uses it for the whole line), with a warning first.
- **Fitting:** the room is down to the next text or shape under the paragraph, or the bottom
  margin. More lines than fit: a warning saying the last lines will overlap what's below, with
  **Apply anyway**. Every line, old or added, is measured where it will really be drawn
  (spacing and justifying moves included); if any of it would be off the page or hidden by a
  clipping area, the edit is refused, overflow or not. A word wider than the paragraph (a long
  web address) is split between letters, with a warning.
- **Checked after every edit:** every glyph outside the paragraph must be drawn exactly where
  it was (worked out from the new content streams, not MuPDF's text), and every character
  MuPDF reads away from the new text must still be there, and every new line must be drawn, on
  the page and inside its clip (even when it overlaps what's below). If not, the edit is undone
  and refused.
- **Refused as a paragraph, with the reason:** paragraphs in more than one font or size (a bold
  word); their lines can still be edited one at a time. A line that can't be edited makes its
  paragraph not editable, with that line's reason.
- **Tests:** `paragraphs.test.ts`: paragraphs found on both contracts, the invoice (table cells,
  headings and the page number left out) and two TeX files (columns kept apart, indented first
  lines); shorter and longer text in a justified paragraph (LibreOffice and Chromium) and a
  left-aligned one: line count, left edges, baselines, justified right edges, every other line
  unchanged, pixels unchanged outside the paragraph, incremental save that reopens unrepaired,
  undo restoring the exact bytes; text that doesn't fit (flagged, applied anyway), off the
  page (refused); a bold word; made-up pages for lines added under a paragraph (text after it
  in the same text object stays put) and right and centred paragraphs; the post-edit check
  catching a glyph moved by 0.3 pt. `textRegression.test.ts`: on the first two pages of every
  fixture with text that can be edited (66 pages of 49 files, about 10 s), a line and a
  paragraph each edited and undone: pixels change only around the edit, and after undo the
  content is byte for byte the same and the page renders the same.
- **Checked:** in Chromium at 1280 × 900: a paragraph of the LibreOffice contract shortened
  (two lines, justified; a straight apostrophe the font lacks, so a warning and Times for that
  character), another made twice as long (the "doesn't fit" warning, **Apply anyway**, it runs
  over the next heading), the help, saved, reopened with the new text. The toolbar still fits.
- **Found on the way:** the regression sweep showed two things that aren't paragraph bugs. A
  glyph that lands exactly on a sub-pixel step after an edit in the same operator can be drawn
  a step over (two TeX files, 37 pixels; the test allows 64). And a file whose annotations
  have no appearance streams (`024-annotations`) gets them drawn afresh by MuPDF after any
  change to the page's content, slightly differently; the content itself is restored exactly.
- **Not covered yet:** text flowing from one column or page to the next, tables, keeping a bold
  word bold when a paragraph is reflowed, hyphenating new text, and RTL and CJK (step 3).

### 21. Phase 6: columns, right-to-left and CJK text (2026-11-27)

Step 3 of Phase 6. Text in columns, in Hebrew and Arabic, and in Chinese, Japanese and Korean
can now be edited a line or a paragraph at a time, with every earlier check kept (nothing
else may move, exact undo, clips, bounded work).

- **Columns:** paragraphs were already found one column at a time; now tested on a TeX
  two-column file and a new three-column page: paragraphs never take lines from another
  column, the new text is as wide as the column, and the room below stops at that column's own
  next text or shape. Text running on from one column or page to the next is still edited as
  two separate paragraphs.
- **Right to left** (`scripts.ts`, `readRightToLeft` in `textEdit.ts`): the glyphs of a line
  are put in visual order by position (not MuPDF's order, which garbles mixed lines) and turned
  into reading order with a small part of the Unicode bidirectional algorithm (right-to-left
  runs with numbers and Latin words inside, bracket pairs resolved together as in rule N0, and
  brackets mirrored; checked against 31 bracket cases from Unicode's BidiCharacterTest.txt). Drawing the result again must
  give the same glyphs, or the line is refused, as are lines that are mostly left to right,
  lines with vowel marks, and lines drawn right to left. The box shows the reading order
  (`direction: "rtl"`); new text is written in visual order in the line's font, ending at the
  line's right edge (room and clips measured to the left). Paragraphs read right to left
  reflow lined up on the right (justified ones too, last line on the right). Right-to-left
  text can't be typed into a left-to-right line.
- **Arabic:** letters take their isolated, initial, medial or final form, and lam-alef is one
  glyph (`shapeArabic`, Presentation Forms-A and -B). Only fonts whose ToUnicode map names the
  joined forms can be edited, and only where shaping the line's own text gives exactly the
  forms drawn; otherwise "This font's Arabic letters can't be reshaped here". A form the font
  lacks is refused (no standard font has Arabic), including one a word split across lines
  would need: every planned line is checked as it will be drawn before Apply is offered.
- **Chinese, Japanese and Korean:** lines in Type0 Identity-H fonts can be edited when the
  font has each character: in its ToUnicode map, with a width, and (new) with an outline in the
  embedded TrueType program (`trueTypeGlyphs`: subsets keep glyph numbers but empty unused
  glyphs). Missing characters are refused with the reason (no standard CJK font). Paragraphs
  break between any two Chinese or Japanese characters (Korean breaks at its spaces, and its
  lines are joined with a space), with simple kinsoku (no line starts with 、。，．）」』
  and the like, or ends with （「『), join lines without spaces, and justify by spacing
  characters. Identity-V is still refused, and so is vertical writing drawn a character at a
  time (stacked one-character lines, as Chromium writes it).
- **App:** the edit boxes take `dir="rtl"` and grow to the left for right-to-left lines; the
  **?** help says what's newly editable. While an input method is choosing characters, Enter,
  Ctrl+Enter and Escape are left to it (`textedit/keys.ts`).
- **Fixtures** (`fixtures/scripts/generate-text-scripts.mjs`, DejaVu Sans subsets):
  `hebrew-text.pdf`, `arabic-text.pdf` (page 1 names the joined forms and has a paragraph,
  page 2 maps them to plain letters), `three-columns.pdf`, and `korean-text.pdf` (WenQuanYi Zen
  Hei subset).
- **Tests:** `scripts.test.ts`: reading order, Arabic forms, kinsoku; columns (three-column
  page and TeX: detection, reflow width, room below, nothing else moves, exact undo); Hebrew
  (line and paragraph edited, read back in reading order, right edge kept, pixels unchanged
  outside, incremental save reopens, exact undo; missing letters refused); Arabic (edited and
  read back; missing form and unnamed forms refused); CJK (line and paragraph, kinsoku,
  missing glyph refused, a glyph in ToUnicode but empty in the subset refused, Identity-V
  refused). `textRegression.test.ts` now covers 70 pages of 53 fixtures, the new ones
  included (CJK paragraphs are shortened by characters).
- **Checked:** in Chromium at 1280 × 900: a Hebrew line edited (reading order in the box, same
  right edge), a Chinese paragraph reflowed (a missing character refused first), the help,
  both saved and reopened with the new text. The toolbar still fits.
- **Phase 6:** both Quality items and every task are ticked. The exit criteria need checks by
  hand in Acrobat and other readers (TESTING.md), so they stay unticked.
- **Not covered yet:** text flowing between columns or pages, vowel marks, Arabic whose forms
  the font doesn't name, mixed-direction lines that aren't clearly right to left, vertical
  writing, and adding glyphs to subset fonts.

### 22. Phase 7: fuzzing (2026-11-27)

A seeded fuzzer (`packages/core/src/fuzz/`) runs damaged and hostile PDFs through every engine
path the app uses: open (and the password check), info and page labels, rendering, search,
text lines and paragraphs (and a text edit), form fields, annotations, signatures (also
checked by `packages/sign`), the outline as MuPDF reads it, export (PNG, text, HTML, SVG),
page tools with undo and redo, compress, and saving (incremental and full) and reopening.
Every call must work or throw an ordinary Error with a message for the user, within a time
budget, without runaway memory, and the engine must still handle good files afterwards.

- **Inputs:** every fixture, also decompressed so mutations reach inside streams, damaged by
  22 mutations (flipped bytes, truncation, deleted and repeated ranges, broken cross-reference
  offsets and stream lengths, swapped object numbers, references turned into loops, deep
  nesting, huge numbers and boxes, bad filters and predictors, broken encryption, fonts and
  images), plus 144 hand-made hostile files (`crafted.ts`: page-tree, /Parent, outline,
  name-tree and label-tree loops, a /Count of two billion, recursive drawings, broken fonts,
  images, filters, signatures and encryption dictionaries).
- **In CI:** `fuzz.test.ts` runs the hand-made files and 160 damaged fixtures with a fixed
  seed (about 20 s). **Longer:** `bun run fuzz` (see TESTING.md), and the weekly **Fuzz**
  workflow, which uploads what it finds.
- **Bugs found and fixed,** each with a test in `hardening.test.ts` that fails without it:
  - A file without a catalog threw "TypeError: null is not an object": MuPDF.js's shared null
    object threw on `get()`. It now gives null, as MuPDF's C library does (`pdfNull.ts`).
  - A pattern that fills with itself, or about 30 nested forms or patterns, overflowed MuPDF's
    WebAssembly stack and killed the engine (1 KB files). Pages whose drawings nest more than
    20 deep, or contain themselves, are now refused with a message before MuPDF draws them,
    shows their text or redacts them (`drawingDepth.ts`; it reads which resources each content
    stream names, so shared resource dictionaries aren't counted; a page too big to check fully
    is refused rather than passed half-checked).
  - About 190 nested arrays or dictionaries in one object silently corrupted MuPDF's memory,
    and a later, good file then crashed. Files nesting more than 64 deep are refused before
    MuPDF reads them, and so are files being inserted (`nesting.ts`). The file is read token
    by token, so a name like /stream can't hide anything. Object streams are checked too,
    decompressed within limits (256 KB each, one filter): a file past them is refused.
  - Inserting a page into a damaged page tree (an unreadable page and a /Parent loop) never
    returned: the app would hang. Adding, removing and moving pages is now refused in a tree
    with a missing page or a looping /Parent chain (`pageTree.ts`); the pages still show.
  - Damaged files could leave MuPDF's memory subtly corrupted, so that a good file opened
    after three of them crashed. MuPDF's log now tells the engine when a file troubled it; the
    worker passes that on, and the app opens the next file in a fresh worker
    (`onEngineTrouble`, `PdfWorkerClient.troubled`). MuPDF's messages are no longer printed.
  - A worker that stops answering for 5 minutes with requests waiting is treated as a crash
    (the app restarts the engine and says so), and anything thrown that isn't an Error gets a
    plain message.
- **Still seen in long runs:** now and then MuPDF crashes on a damaged file in a way that
  doesn't happen again when the same file is run alone (it seems to depend on when garbage is
  collected), so there's nothing to fix on our side yet. The worker turns such a crash into a
  message ("The PDF engine stopped while trying to …"), and the app starts a fresh engine.
- **Not covered yet:** the long run measures memory only under Node (`bun run test`), as Bun
  doesn't report it reliably; nesting inside encrypted object streams can't be checked before
  the file is unlocked; MuPDF's own wording is still shown for some errors ("not a dict
  (null)"); and the app doesn't show bookmarks yet, so only MuPDF's reading of them is fuzzed.

### 23. Phase 7: accessibility, automated pass done (2026-12-02)

**Still open (needs a person):** the "Phase 7: accessibility" checks in
[TESTING.md](./TESTING.md): NVDA, JAWS and VoiceOver, Windows High Contrast, 200% and 400%
browser zoom, phones and reduced motion. Tick the Phase 7 box once they pass.

The web app aims at WCAG 2.2 AA. axe found few problems (two toolbar icons whose letters
weren't part of their names, no top-level heading, a list that scrolled without keyboard
access, and the toolbar too wide at 320 px); most of the work was keyboard and screen reader
behaviour axe can't see.

- **Structure:** a "Skip to the document" link, an `h1`, landmarks (banner, toolbars, the
  page list as navigation, the pages as a region, main, footer); each page bitmap is named
  "Page 3 of 12" (with its label, if any); the thumbnails' own bitmaps are hidden, as their
  buttons name them.
- **Announcements:** the status line is always in the page (empty when there's nothing to
  say), so screen readers hear new messages; errors go to a separate `alert` region, everything
  else is polite. The page shown is announced once scrolling settles, and how many pages are
  selected when that changes; search reads "Match 3 of 12".
- **Dialogs** (`Modal` in `ui/Dialogs.tsx`, used by every dialog): native modal `<dialog>`
  (focus kept inside, Escape closes), a unique title id, an optional description, and the
  focus goes back to the button that opened it when it closes (waiting for that button if
  what the dialog started has it disabled for a moment).
- **Keyboard:** the page list is one Tab stop: arrows, Home and End go through the pages
  (showing each; with Ctrl only the focus moves), Enter selects, Space adds or removes, Shift
  selects ranges, Alt+Up/Down moves the selected pages (`thumbnailKey` in `selection.ts`,
  unit-tested). A **Move** button (page tools) moves pages to a page number. The Sign and New
  PDF tabs follow the ARIA tabs pattern (`ui/Tabs.tsx`). With a shape, line, note or text box
  tool (or a form field kind) picked, a button on each page that shows when it has the focus
  adds one of the usual size in the middle of what's shown (`keyboardGesture` in
  `annotate/tools.ts`); the Select tool then moves it with the arrow keys. After these keyboard
  edits the focus doesn't drop to nothing: the add button takes it back once the edit is over, a
  placed stamp or signature hands it to the document, and dialogs give it back to their button
  (the Signatures panel opens on Close, though its scrolling list can take the focus too). The
  page tool buttons are the exception (see "Not covered"). Signatures, stamps and
  pictures were already placed with the arrow keys. `aria-keyshortcuts` on the buttons that
  have shortcuts.
- **Seeing:** one focus ring for everything (2 px, the theme's link colour, 6:1 or more on
  the app's surfaces in both themes). Text boxes and lists got a border with 3:1 against their
  background (`--control-border`), the signature banner's green and amber are darker in the
  light theme, and outlines on the app's own surfaces (current and selected page, tabs,
  colour swatches, drop marker) use the link colour, as the accent purple has under 3:1 on the
  dark surfaces. Selected thumbnails get a tick, not only a tint. At 320 px wide nothing
  scrolls sideways; on small or zoomed-in windows (200% of 1280 × 720) the window scrolls and
  the document keeps 85% of the window's height (the test checks this at 640 × 360). The app has no animations; a note in the CSS says
  where any new ones go so they respect reduced motion.
- **In CI** (the `web` job): `apps/web-e2e`, a package of its own so Playwright's types and
  lint rules stay out of the app. `a11y.e2e.ts` runs axe over the start screen, an error, the
  password prompt, a document open, every toolbar dialog, the Sign and New PDF tabs, placing
  a date, the Select, Edit text, annotate and form-building modes, the field dialog, search
  results, redaction, form filling, Flatten, Move, the signature panel and narrow screens, in
  both themes, and fails on any serious or critical finding; it also checks the landmarks and
  names in the accessibility tree. `keyboard.e2e.ts` does the skip link, a dialog (focus
  kept, Escape, focus back), the Move dialog, the page list, page number, zoom, search and
  adding a rectangle, with the keyboard only. About 45 s. Locally:
  `bun run build && bun run e2e` (set `PLAYWRIGHT_CHROMIUM_PATH` to use a Chromium you already have).
- **Not covered:** controls drawn over the page (form fields, lines to edit) are as big as the
  document draws them, so axe's target size rule is skipped there (WCAG 2.5.8 allows it; zoom
  makes them bigger). There's no text layer, so a screen reader can't read the page's text
  (only its name); a PDF's own tags and form field names are the file's. Highlights, underlines,
  strikethroughs and pen drawings still need a pointer (they follow the text or the hand), and
  so do resizing annotations and moving or resizing form fields (the keyboard can add them in
  the middle of what's shown, then only change their properties). Page tool buttons are
  disabled while they work, which drops the keyboard focus for a moment (the next Tab carries
  on from there). Real screen readers, Windows High Contrast and phones need a person: see
  "Phase 7: accessibility" in [TESTING.md](./TESTING.md).

### 24. Phase 7: performance pass (2026-12-04)

**Still open (needs a person):** the "Phase 7: performance" checks in
[TESTING.md](./TESTING.md): a low-end Android phone, an iPhone and the desktop app's startup and
memory. Tick the Phase 7 box once they pass.

Measured first, in Chromium at 1280 × 900 on a fast 4-core machine, against the built app.
Large files were made by `apps/web-e2e/e2e/makeBigPdfs.ts`: 2,000 pages of text (1.2 MB), and
130 pages with a 640 × 480 picture each (120 MB). Memory is the tab's renderer process (the page and
the PDF worker). Most of what was measured was already fine; three things weren't.

| Measurement                                                           | Before        | After   |
| --------------------------------------------------------------------- | ------------- | ------- |
| First visit on a slow connection¹: start screen shown                 | 0.37 s        | 0.50 s² |
| First visit on a slow connection¹: PDF engine ready                   | 5.2 s         | 3.8 s   |
| … when MuPDF's .wasm starts downloading                               | 0.97 s        | 0.13 s  |
| Repeat visit on a slow connection¹: engine ready                      | 0.37 s        | 0.39 s  |
| Fast connection (local): start screen / engine ready                  | 0.12 / 0.31 s | same    |
| Memory after scrolling through 2,000 pages (280 MB with nothing open) | 630 MB        | 475 MB  |
| Page bitmaps kept while scrolling a long file                         | 282 MB        | 108 MB  |
| Memory after opening a small file in place of the 120 MB one          | 530 MB        | 343 MB  |
| MuPDF's memory after scrolling the 120 MB file, then a small one      | 251 MB        | 22 MB   |

¹ 10 Mbit/s, 100 ms round trips, served like the live site (brotli, `/assets/*` cached for a
year, ETags) by a test server, with the service worker on. ² That server has no HTTP/2
priorities, so the engine's downloads share the line with the app's script from the start;
on the live site (HTTP/2 and 3) prefetches go last.

- **Startup:** the worker found out what to download one file at a time (worker script, then
  its shared chunk, the engine, MuPDF's script, a runtime chunk, then the .wasm: six round
  trips), and only once React had started it. `engineHints` in `apps/web/vite.config.ts` now
  writes `<link rel="prefetch">` for all of them into `index.html`, so they download alongside
  the page and the worker's requests are served from the HTTP cache. That needs the files to be
  cacheable without asking the server (public/`_headers`); under `vite preview`, which says
  `no-cache`, the .wasm downloads twice. And the service worker was registered on page load, so
  on a first visit it copied the whole app (the .wasm again, the signing code, the fonts) while
  the engine was still downloading. It's now registered once the engine has loaded
  (`serviceWorker.ts`), and copies built files from the HTTP cache rather than the network
  (`sw.js`), so a first visit downloads the .wasm once.
- **Memory while scrolling:** pages and thumbnails were already only rendered when shown (at
  most 4 page canvases and 9 thumbnails exist at once), renders scrolled past are dropped, and
  every bitmap is closed when the document changes. But the bitmap caches allowed 256 MB of
  pages and 48 MB of thumbnails, which a long scroll filled, and always kept the newest two
  entries even past that (two deep-zoom pages are 128 MB). Now 96 MB and 16 MB (about 20 pages
  at fit-width; a page re-renders in tens of milliseconds), and they're ceilings: only the
  bitmap just rendered (64 MB at most) is kept when it alone would break one. A canvas that
  leaves the view gives back its pixels at once rather than when it's garbage collected.
- **Memory after a large file:** MuPDF's WebAssembly memory starts at 22 MB and grows with the
  largest file (it keeps a copy) and the pictures it has decoded, and WebAssembly memory never
  shrinks. The worker now reports its size (`PdfWorkerClient.memoryBytes`), and when it's over
  128 MB the next file opens in a fresh worker (`bloated`, like `troubled` for damaged files),
  which takes about 0.2 s. Closing a document also empties MuPDF's cache of decoded pictures
  and fonts, so the next file reuses that memory.
- **Already fine, unchanged:** the app's script is 403 KB (126 KB gzipped, two thirds React),
  the stylesheet 5 KB gzipped, the worker's scripts 80 KB gzipped, MuPDF's .wasm 10.4 MB (4.6
  MB as the live site serves it); signing (437 KB) was already loaded only when used. A 2,000-
  page file shows page 1 in about 0.2 s and its last page 0.06 s after jumping there; the 120 MB
  file in 0.8 s; the 500-page fixture in 0.15 s. Rotating a page of the 2,000-page file takes
  10 ms in the engine, an incremental save of the 120 MB file 0.2 s. The page's JavaScript heap
  stays at 4 MB, nothing leaks after a document is replaced, and viewing makes no object URLs.
- **In CI** (`apps/web-e2e/e2e/performance.e2e.ts`, the `web` job, about 15 s): they count
  rather than time. A 2,000-page file opens (within 30 s), with at most 6 page canvases, 20
  thumbnails and 30 renders, and jumping to its end renders at most 30 more; scrolling it
  from top to bottom, waiting at each of 60 stops for the pages there to render (so over 256
  MB of page bitmaps are made), keeps at most 6 page canvases and 20 thumbnails and at most
  128 MB of live bitmaps (108 MB now; 282 MB with the old caches); opening another file leaves only its own bitmaps and canvases; and after a 120 MB
  file, the next one gets a fresh worker. A size budget fails the build when the app's script
  (145 KB gzipped), stylesheet (8 KB), the worker's scripts (92 KB) or the .wasm (7.5 MB since our own build, 12 MB before) grow
  past it, or when the engine's prefetch hints or the year-long caching of `/assets/*` go.
- **Not covered:** loading rarely used dialogs (signing, form building, export, text editing)
  only when needed: they're about 50 KB of the app's script (15 KB gzipped), worth about 25 ms
  on a phone-speed CPU, and loading them later would delay the focus going into a dialog the
  first time it opens; the 0.8 s to open a 120 MB file (reading it, the nesting check and
  MuPDF's copy); search over 2,000 pages takes 0.6 s, during which pages don't render; the app
  has no Close button, so a document's memory is given back when the next file opens; Firefox
  and Safari weren't measured (Safari ignores prefetch hints, so it starts as before); and
  phones and the desktop app need a person (TESTING.md).

### 25. Phase 7: offline support (2026-12-05)

**Still open (needs a person):** the "Phase 7: offline" checks in [TESTING.md](./TESTING.md):
Firefox, Safari, an iPhone and an Android phone, a really bad connection, and an update on the
live site. Tick the Web release box once they pass. **For the repo owner:** the app can be installed (a web app manifest), using the
desktop app's existing icon at 512 and 256 px. There's no 192 px or "maskable" icon (one with
room around the logo, which Android crops into a circle or squircle), so on Android the icon
may show small on a white background. That needs a design decision, not code.

After one visit (once the PDF engine has loaded), the whole app works without a network:
opening, editing, signing, saving. The service worker (`apps/web/public/sw.js`, from #45) was
already there; this pass proved it in CI and filled the gaps.

- **Fixed in the service worker:**
  - A missing built file (`/assets/…`) comes back from the live site as the HTML page with
    status 200 (single-page-app fallback). Installing already refused that, but at run time it
    was cached under the file's name and served from then on. Now it's answered with a 404 and
    never cached, and so is a missing icon or manifest; nothing but the page is ever cached as
    HTML, and an HTML copy an earlier version stored is skipped. A server error keeps its
    status.
  - The page is network first, and waited for the network however long it took: on a
    connection that hardly answers, the app didn't open. It now uses the saved copy after 4 s,
    or straight away when the server answers with an error.
  - A tab reloaded while a new version waits gets the new page (network first) from the old
    service worker, whose cache doesn't have the new files it loads later (such as the signing
    code). It now also looks in the waiting version's cache, which has them all (for icons
    and the manifest too, when offline).
- **Updates** (`apps/web/src/serviceWorker.ts`): an open tab checks for a new version hourly
  and when the connection comes back. When one has installed and waits, the status bar says
  "A new version of PDFoctopus is ready. Reload the page to update." in a polite live region
  of its own (announced once, without interrupting; checked by axe), with a **Reload now**
  button. Nothing reloads by itself. The button refuses, saying why, while anything would be
  lost: unsaved changes (or a form answer being typed), a note or text box being typed, a line
  of text being edited, a stamp or signature being placed, or a task still running. (Dialogs
  are modal, so it can't be pressed while one is open.) Otherwise, if this is the only
  PDFoctopus tab, the new version takes over (`skipWaiting`, asked for by a message; the
  service worker counts the tabs itself) and the page reloads; with other tabs open it only
  reloads, and the new version takes over once they're closed, so they keep the files they
  need. If a window opens just as the new version takes over, the old version's cache is kept
  (and still served) until only one window is left. An update is noticed whether or not the
  page has a controller (after a hard reload it has none).
- **What needs the network, and what it says offline** (`apps/web/src/offline.ts`):
  - The PDF engine, on a first visit that goes offline before it has loaded: "You're offline,
    and the PDF engine hasn't been saved on this device yet. Connect to the internet and try
    again. After one visit online, PDFoctopus works offline." (It follows the connection, so it
    is right even when the browser notices a moment after the download fails.)
  - The signing code, loaded when first needed: "The signing tools couldn't be loaded: you're
    offline, and they haven't been saved on this device yet." (online: "…couldn't be loaded.
    Check your connection and try again, or reload the page.", which also covers a file gone
    after an update), instead of the browser's "Failed to fetch dynamically imported module".
  - Trusted timestamps (desktop app only) ask a timestamp server. The request is always tried
    (the webview's idea of being offline isn't the native side's); if it fails while the device
    seems offline, the app says "DigiCert's timestamp server couldn't be reached (this device
    is offline)" and asks whether to sign without one, as before.
  - Nothing else uses the network: fonts are bundled, nothing comes from a CDN, signatures are
    checked without revocation (OCSP/CRL) lookups, and the Office conversion server
    (`services/convert`, Phase 4) isn't built yet. When it is, it must say clearly that it
    needs the internet (and ask before any file is sent, as Phase 4 already says).
- **Installable:** `apps/web/public/manifest.webmanifest` (name, colours, icons; see above).
- **In CI** (`apps/web-e2e/e2e/offline.e2e.ts`, the `web` job, about 15 s): a small server
  (`server.ts`) serves the build like the live site (its `_headers`, single-page-app fallback)
  and can be stopped, switched to another build, made to fail or have its network dropped. The
  tests wait on the service worker's own states, never on time. (1) After one visit, offline
  (`setOffline` and the server stopped) a reload loads the app and the engine, opens a PDF,
  rotates a page, saves it (the saved file starts with the original bytes: still incremental)
  and checks a signed file's signatures; the empty status bar takes no room. (2) A first visit
  that loses the connection says so. (3) A new deploy in which the signing chunk, and every
  file that refers to it, has a new name, as a real deploy gives them: the tab is told, axe
  finds nothing, "Reload now" refuses while a note is being typed (the note is kept) and with
  unsaved changes, the old tab keeps editing and loads the old signing code (gone from the
  server) from its cache, a second tab gets the new page and, with the network down, loads the
  new signing code from the waiting version's cache, and once it's the only tab "Reload now"
  lets the new version take over and the old cache is deleted. (4) A missing asset or icon gets
  a 404 and a failing one keeps its 500, none cached; a deploy listing a file the server
  doesn't have fails to install and leaves the running version alone; a page request that
  fails or never answers gets the saved copy. The other browser tests still block the service
  worker.
- **Not covered:** Firefox, Safari and phones (TESTING.md). Saved files can be deleted by the
  browser when storage runs short (Safari also after weeks without a visit); the app then needs
  one visit online again. The app doesn't ask for persistent storage, nor show whether it's
  ready to work offline. Keeping the old cache when a window opens just as "Reload now" takes
  over is a race CI can't set up reliably, so it isn't tested.

### 26. Phase 7: desktop release, pipeline and updates (2026-12-05)

**Still open (needs a person):** the steps below (the `release` environment and the `v*` tag
ruleset, code signing, the updater key, the first runs on GitHub) and the "Phase 7: desktop release" checks in [TESTING.md](./TESTING.md) on a
real Windows PC. None of the four Desktop release boxes is ticked yet: each needs one of
these. Tick them as they pass.

The Windows installer, a release workflow that drafts GitHub Releases, optional code signing
and in-app updates are in place. How to cut a release is in [RELEASING.md](./RELEASING.md);
what changed is summarised in the new [CHANGELOG.md](./CHANGELOG.md).

- **Installer** (`apps/desktop/src-tauri/tauri.conf.json`): NSIS only, installed for the
  current user (`%LOCALAPPDATA%\PDFoctopus`, no admin rights), showing the AGPL licence
  (`LICENSE`), with a Start menu entry, the app's icon, publisher, copyright and "Open with"
  for PDFs. Uninstalling leaves the user's files alone, and keeps the app's own data
  (remembered signatures, settings) unless its "Delete the application data" box, unticked by
  default, is ticked. No downgrades over a newer version. **No MSI:** Tauri's MSI installs
  for all users with admin rights, and two installers would fight over one app.
- **One version:** `apps/desktop/package.json`; `tauri.conf.json` reads it
  (`"version": "../package.json"`). The workflow refuses a tag that isn't `v` + that version,
  or a version with a suffix.
- **Release workflow** (`.github/workflows/release.yml`): a run for a `v*` tag (since 0.1.1,
  `tag-release.yml` makes the tag when a merge to `main` raises the version) runs CI's own
  jobs (`ci.yml` can now be called by other workflows), checks that the commit is on `main`
  (`git merge-base --is-ancestor`; a dry run may only start from `main`), checks the version, takes the notes
  from the version's CHANGELOG.md section, builds the app on `windows-latest`, makes the
  installer, signs what can be signed, and creates a **draft** release with the installer and
  `SHA256SUMS.txt`, plus the update signature and `latest.json` when the updater key is set. Run by hand it's a dry run: everything is kept as the
  `release-dry-run` workflow artifact and nothing is published. Actions are pinned to commit
  SHAs (in `ci.yml` too); each job gets only the permissions it needs (`contents: write` only
  for the jobs that make the tag and the draft); no Rust cache in release
  builds. The only job that sees the signing secrets runs in the GitHub environment `release`
  and only after the `main` check.
- **Code signing (optional):** separate steps that run only when the SignPath secret and
  variables exist, and otherwise warn and carry on unsigned. Built for SignPath's GitHub
  Actions connector, which signs workflow artifacts: the app is built without the installer
  (`tauri build --no-bundle`), uploaded, signed, put back; then the installer is made
  (`tauri bundle --no-binary-patching`, so Tauri doesn't change the signed app), uploaded,
  signed and put back, and both signatures are checked with `Get-AuthenticodeSignature`.
- **Updates** (Tauri's updater plugin): the release's `latest.json` names the installer and
  its minisign signature, made by `tauri signer sign --app-version` only when
  `TAURI_SIGNING_PRIVATE_KEY` and its password exist, after code signing. The app requires the version to be
  inside the signature (`requireSignedVersion`), so an old installer can't be offered as a new
  version. The public key in `tauri.conf.json` is a placeholder for now; while it is (or
  while it isn't a key minisign can read), `updates_configured` (`lib.rs`) says no, the plugin isn't even loaded and the app never
  mentions updates.
- **Asking first** (`apps/web/src/desktopUpdate.ts`): the app makes no network request for
  updates until the user agrees. At first start a notice asks "Look for updates when
  PDFoctopus starts?" (Yes / No); the footer has "Look for updates at start" and "Check for
  updates". A check fetches only `latest.json` from GitHub. A newer version shows "PDFoctopus
  X is available (you have Y)" with **Download and install**, **Not now** and its notes;
  nothing is downloaded before the click, and installing refuses (with the same rules as the
  web app's "Reload now", now shared in `whyNotNow`) while unsaved changes or half-done work
  would be lost. The app stays usable while the update downloads, so this is asked again just
  before the installer starts: if something was changed meanwhile, the update waits, downloaded,
  with **Install now**. Then the installer runs without questions and the app restarts. The
  download shows a progress bar; screen readers hear "Downloading PDFoctopus X…" once, not
  every percent (`updateAnnouncement`). The notes are shown as headings, lists and paragraphs
  of plain text (`ReleaseNotes.tsx`, `releaseNoteBlocks`), never as HTML. A failed
  check at start says nothing; one the user asked for says why. **Why ask rather than check by
  default:** README promises files stay on the device, and telemetry is still undecided
  (Launch, below); a check sends no file but tells GitHub this computer runs PDFoctopus, and
  `latest.json`'s download count would be a rough usage counter. So the user decides, as with
  trusted timestamps.
- **Tests:** `apps/web/src/desktopUpdate.test.ts` (asking, remembering the answer, no check
  before a yes or after a no, a build without a key doing nothing, manual checks, progress,
  refusing while work would be lost, before downloading and again before installing (edits
  made during the download), a failed or tampered download, every discarded update freed (on
  "Not now", a newer check, a failed check, a failed download or install), the footer's
  update items showing before the first check ends, release notes as plain text, the web
  app's reload messages unchanged); `apps/desktop/release/release.test.ts`
  (tag and version, CHANGELOG sections, `latest.json`, and that the config keeps one version,
  per-user install, the licence, only GitHub as the update source, the signed version and
  updater permissions matching the calls `desktopUpdate.ts` makes);
  `updates_only_with_a_real_updater_key` in `lib.rs`.
- **Checked here (Linux):** `bun run check`, `bun run build`, `cargo clippy --all-targets -D
  warnings`, `cargo test` and `cargo fmt --check` for the desktop crate, `tauri build
  --no-bundle` (the config, with the version read from package.json, is accepted and the app
  builds), actionlint with shellcheck on the workflows, the release helpers run by hand
  (version, notes, `latest.json` from a throwaway key's signature), and `tauri signer sign
  --app-version` writing the version into the signature's trusted comment.
- **Not checked:** the Windows build, the installer and the updater themselves (no Windows
  here), and the workflow on GitHub (it only runs on a tag or by hand). The first dry run is
  the first real test.

**Step by step, for the repository owner:**

1. **Dry run.** Once this is merged, and after setting up the `release` environment and the
   tag ruleset (step 6; RELEASING.md): Actions → Release → Run workflow (on `main`), and
   approve the run if the environment has required reviewers. It should finish with three
   warnings (not code-signed, no update signature, no latest.json). Download the
   `release-dry-run` artifact and install it on a Windows PC: TESTING.md, "Phase 7: desktop
   release", the Installing and Uninstalling parts. If it fails, open an issue with the log.
2. **Choose code signing.** SignPath Foundation is free for open source and the workflow is
   built for it; a paid certificate means a cloud signing service (about $10–$500 a year)
   and replacing the two signing steps. To go with SignPath: apply at
   <https://signpath.org> (this is also the Phase 0 SignPath task), and once accepted follow
   RELEASING.md, "Code signing": the project, the GitHub trusted build system, the artifact
   configuration (the XML is in RELEASING.md), a CI user and its API token; then add the
   secret `SIGNPATH_API_TOKEN` and the variables `SIGNPATH_ORGANIZATION_ID`,
   `SIGNPATH_PROJECT_SLUG` and `SIGNPATH_SIGNING_POLICY_SLUG` to the `release` environment
   (Settings → Environments). Run the dry run again: it must pass the signature check, and the
   installer's Properties → Digital Signatures must show the certificate. Then tick "Code
   signing".
3. **Make the updater key**, on your own computer:
   `bun run --cwd apps/desktop tauri signer generate -w ~/.tauri/pdfoctopus-updater.key`
   with a long password. Back up the key file and the password (losing either means installed
   copies can never update). Add the secrets `TAURI_SIGNING_PRIVATE_KEY` (the whole key
   file) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to the `release` environment. In a pull request, put the whole content of
   `~/.tauri/pdfoctopus-updater.key.pub` in place of `REPLACE_WITH_THE_UPDATER_PUBLIC_KEY` in
   `tauri.conf.json`. Never commit the private key.
4. **First release** (RELEASING.md, "Cutting a release"): a pull request setting the version
   to `0.1.0` and moving the CHANGELOG's Unreleased notes under `## [0.1.0]`; then tag
   `v0.1.0`, check the draft, install it (TESTING.md), and publish it. Tick "Windows installer"
   and "Release pipeline" once that works.
5. **Updates:** release `0.1.1` the same way and check that 0.1.0 offers it, installs it after
   asking, and restarts as 0.1.1 (TESTING.md, "Upgrading over an older version"). Then tick
   "Auto-update".
6. **Before the dry run (step 1) and the first tag:** the `release` environment (signing secrets in it, required
   reviewers, only `main` and `v*`) and a `v*` tag ruleset that only admins can bypass for
   updating or deleting tags (creating them too, until the owner lets `tag-release.yml` do it; RELEASING.md, "The
   `release` environment and the tag ruleset").

### 27. Phase 7: user guide and privacy statement (2026-12-06)

**Still open (for the repo owner):** the questions at the end of this section. Nothing else
needs a person.

- **Privacy statement** (`docs/PRIVACY.md`): short and user-facing, written from an audit of
  the code, not from plans. Every network request the apps can make, and when:
  - **Web app:** only same-origin requests to the host (the app's files, the PDF engine, the
    service worker's hourly update check, `apps/web/public/sw.js` and
    `apps/web/src/serviceWorker.ts`). No `fetch` anywhere else in `apps/web` or `packages`;
    fonts are bundled; no analytics or CDN. PDFs are never fetched or sent.
  - **Desktop app:** the webview's CSP allows `connect-src` only to itself and IPC
    (`tauri.conf.json`). The native side makes two kinds of request: trusted timestamps
    (`timestamp_request` in `lib.rs`; off by default, desktop only, a SHA-256 hash and a nonce
    to DigiCert over plain http or Sectigo over https) and the updater (only after a yes,
    or "Check for updates"; one static URL on GitHub, user agent
    `tauri-plugin-updater/<version>`, no app version or machine details in the request,
    checked in the plugin's source). The installer fetches WebView2 from Microsoft only when
    it's missing (`webviewInstallMode`).
  - **Signatures:** checked locally, no OCSP/CRL lookups in `packages/sign`. The digital ID
    and its password are never stored.
  - **Stored on the device** (localStorage): `pdfoctopus.savedSignatures.v1` (only with
    "Remember on this device"), `pdfoctopus.theme`, `pdfoctopus.timestampServer`,
    `pdfoctopus.updateChecks`; plus the service worker's cache of the app's own files. No
    IndexedDB, no recent-files list.
  - **Conversion server:** not built, so nothing is uploaded; the page says what Phase 4
    promises and that it will be updated first.
  - **Hosting:** Cloudflare and GitHub, each under its own privacy policy. Cloudflare Web
    Analytics (cookieless visit counts) and Workers Logs (up to 7 days) are on in the
    dashboard, and PRIVACY.md says what each records; `wrangler.jsonc` adds nothing.
  - **Telemetry:** none in the apps today; any change is announced in CHANGELOG.md and the
    page is updated before release.
- **User guide** (`docs/user-guide.md`): task by task (opening and viewing, saving, pages,
  signing and digital IDs, annotating and redaction, text editing, forms, password /
  compress / export / new PDFs), keyboard shortcuts (from `App.tsx`'s key handler, the
  thumbnail list and placement keys), offline use, installing, updating and uninstalling the
  desktop app, and an FAQ. Button names are as in the app. The web address is the temporary
  `pdfoctopus.app` (registered 2026-12-06; `wrangler.jsonc` routes it and `www` to the Worker).
- **In the app:** the footer (`packages/ui/src/Footer.tsx`) now has **Help** and **Privacy**
  links next to **Source code**, to the two pages on GitHub (`main`). The footer wraps on
  narrow screens; `a11y.e2e.ts` checks the links in the accessibility tree, and its 320 px
  test still finds nothing past the edge.
- **Links in the desktop app** (found in review): the webview can't open new windows, so a
  `target="_blank"` link did nothing there, including the AGPL's **Source code** link. Now
  `apps/web/src/externalLinks.ts` (desktop only; the web app is unchanged) sends left clicks on
  http(s) links to other sites to Tauri's opener plugin (`tauri-plugin-opener` 2.7.3 and
  `@tauri-apps/plugin-opener`), which opens them in the default browser. The plugin's own
  click script is off (`lib.rs`), and its permission (`capabilities/default.json`) allows
  opening only `https://github.com/AndersonDesign1/pdfoctopus` and pages under it.
  `release.test.ts` pins that scope and checks the footer's links are inside it;
  `externalLinks.test.ts` covers which clicks are routed. Not tried on Windows yet
  (TESTING.md, "Phase 7: desktop release").
- **README.md** links both; CHANGELOG.md has an Unreleased entry.

**Questions for the repo owner:**

1. **Cloudflare dashboard (answered 2026-12-06):** Workers Logs and Web Analytics are on.
   PRIVACY.md says so, under Hosting. The apps themselves still contain no analytics code.
2. **Privacy contact (answered 2026-12-06):** hello@andersonjoseph.com, in PRIVACY.md next
   to GitHub issues and private vulnerability reporting.
3. **Where the docs live (2026-12-07):** the site renders the guide and privacy page from
   the Markdown in `docs/` (Next up #31). The app's own footer links still go to GitHub.

### 28. Phase 4: Office to PDF with the installed Microsoft Office (2026-12-06)

**Still open (needs a person):** the "Phase 4: Office to PDF (desktop)" checks in
[TESTING.md](./TESTING.md) on a Windows PC with Office: every format, password-protected,
damaged and macro files, a large file, cancelling, and a PC without Office. No conversion has
run yet: there's no Windows or Office here. The Phase 4 box is ticked for the code; untick it
if the hand checks fail.

In the desktop app on Windows, opening a Word, Excel or PowerPoint file (Open, drag and drop,
or "Open with") converts it to PDF with the Office installed on the PC, offline, and opens the
PDF as a new unsaved document. The web app gives these files a message and uploads nothing.

- **Native side** (`apps/desktop/src-tauri/src/office/`): `mod.rs` holds everything that
  isn't COM and is tested on every platform; `com.rs` (`#[cfg(windows)]`) drives Office; on
  other platforms a stub says "not supported". Three commands in `lib.rs`: `office_apps`
  (which apps are installed), `convert_office` and `cancel_office_conversion`, each with its
  own permission and nothing else added to the capability.
  - **Why COM through the `windows` crate:** late binding through `IDispatch`, as VBScript
    or PowerShell would, needs no Office type libraries to build, works with Office 2010 and
    later (32- or 64-bit, Click-to-Run or MSI), and `windows` 0.62 was already in the app
    (Tauri, WebView2), so only its features were added. The calls are Office's documented
    object model with named arguments: Word `Documents.Open` + `ExportAsFixedFormat`
    (headings become bookmarks, tagged), Excel `Workbooks.Open` + `ExportAsFixedFormat`,
    PowerPoint `Presentations.Open` (no window) + `SaveAs` as PDF (its `ExportAsFixedFormat`
    is unreliable through late binding).
  - **No dialogs:** invisible, `DisplayAlerts` off, `AutomationSecurity` =
    `msoAutomationSecurityForceDisable` (macros don't run), read-only, Word and Excel links not updated,
    no MRU entries, `OpenAndRepair` off; a dummy password is passed wherever Office would
    ask for one, so a protected file fails instead of prompting. Otherwise only properties of
    the automation session are set; Word's saved options that update links and fields
    (`UpdateLinksAtOpen`, `UpdateLinksAtPrint`, `UpdateFieldsAtPrint`) are turned off for the
    conversion and put back before Word quits (not if Word had to be ended). Calls Office
    turns away while busy are retried. **Not controlled here:** Excel data connections set to
    refresh on open and PowerPoint's linked objects; for 2007+ files these are now cleaned
    out of the copy before Office opens it (#29 below).
  - **Cleanup:** the document is closed without saving and Office is quit whatever happens
    (`Session`'s Drop), every COM object is released before `CoUninitialize`. If Quit fails,
    or a call never returns (5 minutes, or Cancel), the Office process this conversion
    started is ended. Its id is known before any call is made to Office: the app's processes
    running before and after starting it (ToolHelp), or, if two started at once, its main
    window (Word: a unique caption found with `FindWindow`; Excel and PowerPoint: their
    `Hwnd`). A conversion that can't tell stops with an error. Before ending it, it's checked
    to still be WINWORD.EXE / EXCEL.EXE / POWERPNT.EXE. **An Office the user is using is never
    quit or ended:** PowerPoint runs only once, so it isn't used at all while it's running
    (the user is asked to close it); and nothing is quit or ended once a main window of that
    process is showing or it has other files open (the user opened something in it during
    the conversion), or when Office can't say whether it's in use. PowerPoint can't be
    hidden, so the main windows it shows before and right after opening the file are
    recorded as the conversion's own and don't count (`someone_elses_window`,
    `leave_running`, both tested). A conversion counts as running (new ones get "busy") until its worker
    has really ended, even after a timeout or cancel has been reported.
  - **Files:** the web app sends the bytes (raw IPC body, the name in a URI-encoded header),
    never a path, so every way of opening goes the same way and Office never sees the
    original. The copy and the PDF are written to a new folder under `%TEMP%`
    (`pdfoctopus-office-<pid>-…`, created with `create_dir` so it's always new), named after
    the file with Windows-unsafe characters and device names removed, and deleted when the
    conversion ends; folders a crash left behind are deleted after an hour.
  - **Errors** (`OfficeError`, sent as `{ code, message, app }`): not supported, not
    installed, in use, password-protected, damaged, timeout, cancelled, busy (one at a time),
    too large (512 MB), failed (with Office's own words). Password-protected and broken
    files are mostly caught before Office starts (`inspect_input`: an encrypted 2007+ file is
    a Compound File with an `EncryptionInfo` stream, PowerPoint 97-2003 has
    `EncryptedSummary`, a `.docx` that isn't a ZIP is broken); the rest from Word's error
    numbers (5408, 5792), Office's English messages, and any other failure while opening
    being reported as a damaged file (so a non-English Office still gets a sensible message).
  - **Off the main thread:** `convert_office` is async and blocks a pool thread, which runs
    the COM work on a thread of its own (an STA) and waits with a time limit
    (`run_with_limit`).
  - **Which apps are installed** is read from the registry without starting anything:
    `HKCR\<ProgID>\CLSID`, then the class's `LocalServer32`, whose program must exist (both
    the 64- and 32-bit registry).
- **Web side:** `apps/web/src/office/convert.ts` (the extension list, routing, messages,
  the IPC calls) and `ConvertingDialog.tsx` (an indeterminate progress bar, Cancel,
  Escape). A cancel always takes effect (`startOfficeConversion`): pressed while the file is
  still being read, Office is never started; before the native side has registered the
  conversion, the cancel is sent again until it has; a PDF that arrives afterwards is
  dropped. In `App.tsx`, `openFile` routes each file: PDFs open, Office files convert
  (desktop) or get a message (web), anything else is refused as before. The Open dialog
  lists the Office types this PC can convert; the drop hint and the start screen mention
  them only then. Unsaved changes are asked about before converting.
- **Drag and drop on Windows:** Tauri's own drag and drop handling was on, which on Windows
  keeps dropped files from the page, so dropping even a PDF on the desktop app's window
  probably did nothing there. `dragDropEnabled` is now off (`tauri.conf.json`); see TESTING.md.
- **File associations:** not added. Registering for `.docx` and the others would put
  PDFoctopus in every Office file's "Open with" list (also on PCs without Office) and risks
  taking over Office's own icons; "Open with → Choose another app" works without it, as the
  startup file now accepts Office files too.
- **Tests:** `office/mod.rs` (the extension table, error codes and messages, classifying
  Office's failures, spotting encrypted and broken files, safe file names, percent-decoding,
  the temporary folders and their cleanup, the time limit, cancelling, one conversion at a
  time, the registry check), `lib.rs` (which startup files open), `convert.test.ts` (the
  extension list matches the Rust table, routing on the web and desktop, the Open dialog's
  types, the IPC call and its errors, nothing sent from the browser), `release.test.ts` (each
  command has exactly one permission, and drag and drop stays with the page).
- **Checked here (Linux):** `bun run check`, `cargo fmt --check`, `cargo clippy --all-targets
  -D warnings` and `cargo test` for the desktop crate, and `cargo clippy` of the office module
  for `x86_64-pc-windows-msvc` (so `com.rs` compiles against the real Windows APIs; the whole
  app can't be built for Windows here). CI's `desktop` job builds it all on Windows.
- **Not covered:** Office's progress (there is none, so the bar is indeterminate); converting
  several files at once; the conversion server fallback for PCs without Office (the next
  Phase 4 box); `PRIVACY.md` is unchanged because nothing new goes over the network.

### 29. Office conversion: links cut before Office opens the file (2026-12-06)

**Still open (needs a person):** the "Links are cut" checks in [TESTING.md](./TESTING.md) on a
Windows PC with Office, watching the network with Resource Monitor or Fiddler. Nothing has
been tried with real Office yet: the cleaning is unit-tested on Linux only.

Office used to follow some links in the file it converted: Excel data connections set to
refresh on open, PowerPoint's linked objects, linked pictures, attached templates. Now the
temporary copy of a 2007+ file is cleaned as it's written, before Office starts, so Office
uses what the file has saved.

- **Where:** `apps/desktop/src-tauri/src/office/sanitize.rs` (not `cfg(windows)`, so it's
  built and tested everywhere), called from `write_copy` in `office/mod.rs`. The copy is
  now written (and cleaned) on the conversion's worker thread, under the 5-minute limit and
  with the conversion slot held; the cleaning asks the job's cancel flag between parts and
  every 256 KB unpacked, so Cancel and the time limit stop it. Which files: a ZIP with an
  OOXML extension (`.docx`, `.docm`, `.xlsx`, `.xlsm`, `.xlsb`, `.pptx`, `.pptm`, `.ppsx`,
  templates) **or**, whatever its extension, a `[Content_Types].xml` (a `.docx` renamed `.doc`
  is still cleaned: Office goes by the content); a ZIP whose directory can't be read is sent
  to the cleaning too, which refuses it. `.xlsb`: relationships only. Everything else
  (OpenDocument, old binary formats, RTF) is written as it was.
- **What changes:** relationships with `TargetMode="External"` other than hyperlinks get the
  target `pdfoctopus-removed-link`, a relative name that doesn't exist in the conversion's
  own temporary folder. The relationship is kept (removing it would leave dangling `r:id`s
  and make Office offer a repair). Excel: `refreshOnLoad` and `interval` on connections,
  `refreshOnLoad` on pivot caches and query tables, `refreshAllConnections` on `workbookPr`
  set to `0`. Linked objects set to update automatically switched to manual: PowerPoint
  `p:link updateAutomatic`, Word `w:objectLink w:updateMode` and VML `o:OLEObject
  UpdateMode`, Excel `oleObject oleUpdate`, chart `c:autoUpdate`. Hyperlinks are unchanged.
- **Which parts:** every `.rels`; every `.xml` part (including `customXml/`); every part
  `[Content_Types].xml` gives an XML content type (Override or Default, part names
  percent-decoded); and every part an internal relationship points at, except pictures,
  media, fonts and embedded objects. So a connections part named `customXml/conn.bin` is
  still found. Attribute values are compared with character and entity references decoded
  (`TargetMode="&#73;nternal"` is internal, a `.../hyperlin&#107;` type is a hyperlink).
- **How:** each part is first scanned as it's unpacked, in 256 KB chunks, without keeping it;
  only a part that mentions one of the settings (as an attribute or element name), or holds
  a NUL byte (UTF-16, with or without a BOM), is unpacked into memory and parsed
  (quick-xml). Only the start tags that change are rewritten and the rest of the part is
  copied as it was; every other part is copied byte for byte, still compressed
  (`raw_copy_file`).
- **Limits:** at most 20,000 parts; 2 GB unpacked in total (as declared, and as actually
  unpacked by the scan); 64 MB for a part held in memory (one that needs cleaning, a `.rels`
  or `[Content_Types].xml`), which keeps peak memory around a few hundred MB on top of the
  file itself. A package over a limit, that isn't a readable ZIP, or that has a part to change
  that isn't readable XML stops the conversion with "couldn't check this one for links" (code
  `failed`) rather than falling back to the uncleaned file. A large sheet with nothing to
  clean is only scanned, so big workbooks still convert.
- **Dependencies:** `zip` 9 (no default features, Deflate through flate2's pure-Rust backend)
  and `quick-xml` 0.42, both already in the lockfile (the updater uses `zip`, Tauri's build
  tooling `quick-xml`), so nothing new is downloaded or audited.
- **Tests** (`sanitize.rs`): a `.docx` with an external picture, OLE link, subdocument,
  attached template and a hyperlink; a `.xlsx` with connections, pivot cache, query table,
  workbook setting, OLE object, linked chart and an external workbook link; a `.pptx` with a
  linked OLE object and linked video. Each checks what changed, that hyperlinks and every
  other part are unchanged, cleaning twice changes nothing. Also: detection by content
  (renamed `.docx`, OpenDocument, damaged ZIP), parts found by relationship and content type,
  decoded references, UTF-16 with and without a BOM, quote escaping, damaged packages, the
  limits (a ZIP bomb, a big part that only needs scanning, the scanned total), cancelling,
  and `write_copy` (cleaned copy, RTF unchanged, damaged file refused).
- **Still not covered:**
  - The older binary formats (`.doc`, `.xls`, `.ppt`, `.pps`), RTF and OpenDocument aren't
    cleaned. Word's link options and Excel's `UpdateLinks:=0` still apply to them.
  - `.xlsb` connections and pivot caches (binary parts).
  - Excel formulas that fetch data themselves (`WEBSERVICE`, `IMAGE`, `RTD`) if Excel
    recalculates on open. Switching calculation to manual would show stale or empty values
    in files that rely on recalculation, so it wasn't done.
  - Word field codes (`INCLUDETEXT`, `INCLUDEPICTURE`, `LINK`) aren't rewritten. Their
    pictures are external relationships, which are cut; otherwise they rely on Word's
    `UpdateFieldsAtPrint` and `UpdateLinksAtOpen` being off (as before).
  - A part held in memory (one that needs cleaning, a `.rels` or `[Content_Types].xml`) and
    bigger than 64 MB: the conversion is refused rather than streamed. Rare (connections, relationships and slides are small); a sheet with a
    linked OLE object would have to be that big.
  - Links inside embedded OLE objects' own binary data, and external references inside SVG
    pictures.
  - Microsoft's own Office diagnostic data is out of PDFoctopus's control (PRIVACY.md).

### 30. Phase 4: PDF to Word, beta, in the desktop app (2026-12-06)

**Still open (needs a person):** the "Phase 4: PDF to Word, beta (desktop)" checks in
[TESTING.md](./TESTING.md), above all opening the results in **Microsoft Word** (nothing here
has Word: they open in LibreOffice on Linux) and the app's size and memory on a real Windows
PC. The Phase 4 box is ticked for the code; untick it if Word refuses the files.

In the desktop app, **Export → Word document (beta)** saves the chosen pages as `.docx`, or
`.odt` (File type), made on the computer by MuPDF's own DOCX/ODT writer. The browser build
shows the option greyed out with "only in the desktop app for now": the MuPDF the web app uses
(npm `mupdf` 1.28.1) is built without the writer (its `.wasm` says "DOCX/ODT writer not
enabled"), and nothing is uploaded.

- **Why the `mupdf` crate** (`mupdf` 0.8.0 / `mupdf-sys` 0.8.0, pinned with `=`): it builds
  MuPDF 1.27.2 from the source it bundles (make on Linux and macOS, MSBuild with MSVC on
  Windows) and has a `docx-output` feature that builds MuPDF's `extract` library and turns the
  writer on (`FZ_ENABLE_DOCX_OUTPUT`). So nothing is vendored or patched here. AGPL-3.0, like
  MuPDF and the app. Default features off: only `docx-output` and `base14-fonts` (no
  JavaScript, other input formats or `font-kit` system fonts). On Windows the crate builds
  `libmupdf` from MuPDF's own Visual Studio solution, which compiles its third-party libraries
  whatever the features. `[profile.dev.package.mupdf-sys] opt-level = 2` so `cargo test` and
  `tauri dev` get an optimised MuPDF, and on Windows not the debug C runtime next to Rust's
  release one.
- **Build needs:** a C/C++ compiler, `make` and libclang (bindgen) on Linux; Visual Studio's
  C++ tools and LLVM on Windows (GitHub's `windows-latest` has both). The first build of
  MuPDF takes about a minute on Linux, several on Windows; the Rust cache keeps it.
- **Size:** the Linux release binary (stripped) went from 15.4 MB to 21.8 MB (+6.5 MB, of which
  the writer itself is about 0.2 MB: MuPDF is most of it). Not measured on Windows yet: the
  MSVC build of MuPDF includes more (its OCR writer pulls in Tesseract), so expect more there.
  Check the installer size in the next release dry run.
- **Native side** (`apps/desktop/src-tauri/src/word/`): `mod.rs` (formats, errors, limits,
  `write_word`, `convert`), `device.rs` (the drawing device below), `package.rs` (fixes to the
  package), `tests.rs`. Two commands in `lib.rs`, `convert_to_word` (raw IPC body = the PDF,
  `x-word-format: docx|odt` header) and `cancel_word_conversion`, each with its own permission.
  - The web app sends `extractPages(pages)` of the open document: the chosen pages as they
    are now (unsaved changes included), without a password. MuPDF opens it from memory, each
    page is drawn into the writer, and the document is written to a new folder under the
    temporary folder (`pdfoctopus-word-<pid>-…`, `JobDir::create_named`), read back and the
    folder deleted; folders a crash left are deleted after an hour. The web app saves the
    bytes where the user chose in the Save dialog (plugin-fs, scoped to that path), so the
    native side never takes a path from the web app.
  - **Pictures:** MuPDF's writer copies a picture's data as the PDF stores it, so anything but
    a JPEG became a part Word can't show (`image/flate`, `raw`, `fax`, `lzw`, `jpx`, seen with
    the py-pdf and Internet Archive fixtures). `ToWord` (`device.rs`, a `NativeDevice` in
    front of the writer's device) draws every picture into a white grey or RGB pixmap (at most
    16 megapixels, scaled down beyond) and passes it on as a PNG; stencil masks
    (black-and-white scans), which the writer skips, come through the same way. It passes on
    text, paths, structure (tagged PDFs) and the clips the writer reads (text as a clip), and
    keeps those balanced.
  - **Package fixes** (`package.rs`): font sizes (`w:sz`, `w:szCs`) are written as
    `39.980000`; the schema allows whole half points only, so they're rounded (a strict
    reader could refuse the file). The ODT's `mimetype` part is moved to the front,
    uncompressed, as the spec asks. Reading the package back is also the check that the
    writer finished: MuPDF's writer closes on drop and reports nothing if that fails.
  - **Cancel and the time limit:** the same machinery as Office conversion. `run_with_limit`
    became a wrapper around a generic `office::run_job` (worker thread, 5-minute limit,
    Cancel, `Halt` reason mapped to each side's error); the worker now gets an 8 MB stack
    (MuPDF can recurse deeply). The device asks the job's cancel flag before every drawing
    call and does nothing more once it's set, and `write_word` checks between pages, so
    Stop takes effect within a page. One conversion at a time (its own slot, separate from
    Office's).
  - **Limits:** 512 MB in (as Office), 512 MB out (pictures are counted as they're made, so
    a huge scan fails early with "would be bigger than 512 MB"), 16 megapixels per picture.
  - **Errors** (`WordError`, sent as `{ code, message }`): unknown format, too large, output
    too large, busy, corrupt (not readable as a PDF), password, no pages, timeout, cancelled,
    failed (with details).
- **Web side:** `apps/web/src/export/word.ts` (the formats, names, `canExportWord`, the IPC
  call, `startWordConversion` with the same cancel-until-registered retry as Office), the
  Word option and File type in `ExportDialog.tsx`, `exportWord` in `App.tsx` (save dialog
  first, then extract, convert, write; Stop cancels).
- **Tests:** `word/tests.rs`: the contract becomes a DOCX whose `word/document.xml` has the
  text of both pages; ODT with `mimetype` first; every picture (Flate, raw, CCITT, LZW, CMYK,
  JPEG, JPEG 2000) becomes a PNG with the right content type and relationships; non-PDFs,
  an HTML file and an encrypted PDF are refused; Cancel before and during a page; `convert`
  returns the document and leaves no folder; too large and busy; the package check; whole
  font sizes. `package.rs` and `device.rs` have their own. `export/word.test.ts`: the option
  is enabled with the beta note in the desktop app and disabled with the explanation in the
  browser (rendered with `react-dom/server`), names, the IPC call and errors, Stop's retry,
  nothing sent in the browser, and the error codes and format names match the Rust side.
  CI's `desktop` job now also runs `cargo test --lib word::` on Windows, so MuPDF is linked
  with MSVC and the conversions run there.
- **Checked here (Linux):** `bun run check`, `cargo fmt --check`, `cargo clippy --all-targets
  -- -D warnings`, `cargo test`; the DOCX and ODT of four fixtures (contract, invoice, a
  Google Docs PDF with a picture, a scan) open in LibreOffice 24.2 (`soffice --convert-to pdf`).
- **Not covered:** Word itself (see above); tables (the writer can detect some, but the
  result is mostly paragraphs) and columns; headers and footers become ordinary text; text
  colours aren't kept; no OCR for scans; progress within the conversion (the dialog shows
  "Making the Word document from N pages…"); the web app (needs the conversion server, the
  next box). `PRIVACY.md` is unchanged: nothing goes over the network.

### 31. Phase 4: the conversion server and the web app's consent dialog (2026-12-07)

**Still open (needs a person):** Cloudflare Containers need the **Workers Paid** plan. Once
it's on, the next deploy (Workers Builds, as before) builds the container image and starts
using it; conversions stay off until `CONVERSIONS_ENABLED` is set to `true` in the dashboard
(services/convert/README.md, "Turning it on and off"). Then try the three routes by hand
(`curl`, as in the README) and the "Conversion server" checks in the browser: open a `.docx`,
`.xlsx` and `.pptx`, export pages to Word, Cancel in the consent dialog sends nothing (network
tab), and the limits' messages. Until it's switched on, the web app's consent dialog says
conversions are switched off and offers only Cancel. The new CI job `convert` could join the
required checks.

Instead of the planned Oracle VM, Gotenberg and Cloudflare Tunnel + Access, everything runs
on Cloudflare next to the web app, from the same `wrangler.jsonc`, so there is no server to
look after, no tunnel token, and nothing reachable except through the Worker:

- **Worker** (`services/convert/worker`, only `/api/*` runs it: `run_worker_first`; every
  other path is still a static file): `GET /api/convert/status`, `POST
  /api/convert/office-to-pdf?type=…` and `POST /api/convert/pdf-to-word?format=docx|odt`. In
  order: the kill switch, the route, the size (25 MB, from `Content-Length` and while
  reading), the bytes look like the kind of file claimed, 3 a minute per address (Rate
  Limiting binding), then the daily counts and a free server (`ConvertLimits` Durable
  Object: 20 a day per address, 300 for everyone, UTC days, addresses kept only as a salted
  hash with a salt deleted each day). Counted once a server is reserved; handed back if no
  server ran it. Errors are JSON with one of the API's reasons, and `Retry-After` where
  waiting helps.
- **Conversion servers** (`services/convert/server`, Rust, three Cloudflare Containers,
  `standard-1`, no internet access): Office → PDF with headless LibreOffice after the same
  link cleaning as the desktop app (`crates/convert` `ooxml`, now shared), and PDF → Word
  with the desktop app's own MuPDF code (`crates/convert` `word`), in a child process. One
  conversion at a time ("busy" otherwise), 60 seconds and then the whole process group is
  killed, a temporary folder per request deleted however the request ends (and leftovers at
  start), a fresh LibreOffice profile each time, nothing about files logged. Image: Debian
  trixie slim, LibreOffice `-nogui` packages and Office-compatible fonts, non-root.
- **Web app** (`apps/web/src/convertServer`): `client.ts` (the requests, refusals turned into
  messages, 25 MB checked before sending, Stop aborts the upload) and `ConsentDialog.tsx`,
  shown before every upload: what is sent (never the name), that it's deleted after
  converting and the server has no internet, and how many are left today (`/status`, asked
  only once the dialog is open). "Send and convert" appears only when conversions are on and
  some are left. In the browser, opening a Word, Excel or PowerPoint file (Open, drop) and
  **Export → Word document (beta)** now go through it; the desktop app is unchanged. The
  service worker never caches `/api/`. `docs/PRIVACY.md` and the user guide say exactly what
  is sent and when.
- **Shared:** `packages/convert-api` (routes, limits, reasons, headers, the Office types: one
  place, so what the user is told is what's enforced); `crates/convert` (used by the desktop
  app and the server).
- **Tests:** Worker and API in `bun run test` (validation, every refusal, counting and
  hand-back, timeouts, the daily book and its rollover); the web client and consent dialog
  (`convertServer/client.test.ts`: routes, no name sent, size refused unsent, cancel,
  offline, every reason's message, the dialog's states), and the browser paths in
  `office/convert.test.ts` and `export/word.test.ts`. In Chromium (`apps/web-e2e/e2e/convert.e2e.ts`, the
  API faked): Cancel sends nothing, Send uploads only the bytes and kind (not the name) and the
  PDF opens, nothing can be sent while switched off, and axe passes on the dialog. Server: `cargo test` (routes,
  busy, size, errors, a process group killed on time, folders cleaned) and
  `tests/server.rs` (the built server converting real files over HTTP, Office files where
  LibreOffice is installed); `smoke-test.sh` against the image. CI's new `convert` job runs
  fmt, clippy, the shared crate's and the server's tests (LibreOffice required), builds the
  image and runs the smoke test.
- **Checked here (Linux):** `bun run check`; `bun run e2e`; `cargo fmt`, `clippy -D warnings` and `cargo
  test` for both crates (LibreOffice 24.2); the image built (235 MB compressed) and the smoke
  test passed; `wrangler types` and a `wrangler deploy --dry-run` bundle the Worker with
  every binding.
- **Not covered:** a real deploy (nothing has run on Cloudflare yet), so the web app has
  never talked to the real server (only to fakes in tests); the desktop fallback for PCs
  without Office; the per-minute limit is
  per Cloudflare location, so approximate; CJK fonts aren't in the image (pages in those
  scripts may show boxes); uptime monitoring beyond `/health`.

### Where things are

- **Engine:** `packages/core` (MuPDF in a Web Worker, plus a promise-based client). Tests:
  `bun run test` (Vitest, Node).
- **Browser tests:** `apps/web-e2e` (Playwright: axe, keyboard and performance checks of the
  built app). `bun run build && bun run e2e`.
- **Viewer:** `apps/web/src/viewer`. Layout maths is in `layout.ts` (unit-tested), render
  scheduling in `renderQueue.ts`, and the bitmap cache in `renderer.ts`.
- **App shell** (settings, opening files, updates): `apps/web/src/App.tsx` and `src/shell`.
  **What a document is** (engine, history, opening, saving, recovery copies; no React):
  `src/session`. **What's done to it** (a hook and components for each job, dialogs, shortcuts):
  `src/workspace`. Styles: a file for each part in `src/styles`.
- **Desktop:** `apps/desktop/src-tauri` (Tauri v2; the Rust commands are in `src/lib.rs`).
  Releases: `.github/workflows/release.yml`, its helpers in `apps/desktop/release`, and
  [RELEASING.md](./RELEASING.md). Updates in the app: `apps/web/src/desktopUpdate.ts`.
- **Conversion server:** `services/convert` (the Worker and the container's Rust server;
  README there), `packages/convert-api` (what the web app and the Worker agree on) and
  `crates/convert` (shared with the desktop app).
- **Before every PR:** run `bun run check` and sign off every commit with `git commit -s`.
  CI, DCO, Socket and the cubic review all run on each PR, and Cloudflare deploys a preview.

---

### 31. Landing page at the root, the web app at /app/ (2026-12-07)

`apps/site` is the landing page, built with Astro: nav, hero, the use-case tour with real
screens, text editing, the tool bento, why, questions, the closing call to action and the
footer. Content (use cases, questions, links) is in `apps/site/src/data.ts`. It also has
`/guide/`, `/privacy/` and `/changelog/`, rendered from `docs/user-guide.md`,
`docs/PRIVACY.md` and `CHANGELOG.md` (so those stay the one place to edit them; links between
them point at the site's pages), and `/download/`. On narrow screens the nav folds into a
menu.

The web app moved from `/` to `/app/`. `bun run build` now also runs
`scripts/build-site.ts`, which puts the landing page in `dist/` and builds the web app a
second time with base `/app/` into `dist/app/`; `wrangler.jsonc` serves `dist/`, with the
landing page's 404 page for missing paths. The app's own build (`apps/web/dist`) keeps base
`/`, so the desktop app and the browser tests are unchanged. The base is set with
`PDFOCTOPUS_BASE` (vite.config.ts); the service worker takes its paths from its scope, and
registers with scope `/app/` on the site.

For people who used the app at `/` before:

- **The old service worker** at `/sw.js` (scope `/`) is replaced by one that removes itself
  once every tab of the old app has closed, so open tabs keep working and nothing unsaved is
  lost. The app's new worker deletes the old version's cache.
- **Installed apps (PWA)** keep their identity: the manifest's `id` is still `/`, and its
  `start_url` and `scope` are now `/app/`, which browsers pick up on their next manifest
  update.

**Still open (needs a person):** check on the branch preview and then live: the landing page
in Chrome, Safari and Firefox, on a phone; `/app/` opens the app, and `/app` redirects to it;
an app installed from the old address opens `/app/` after an update; and a browser that had
the old app at `/` shows the landing page, not a cached copy of the app.

**Question for the repo owner:** whether the site's content (copy, questions, the user guide
and the changelog) should come from Graft later. For now it's in `data.ts` and the pages.

### 32. Smaller downloads (2026-12-13)

The download is the first thing people see, so it should be small: the plan is a Windows
installer of about 3 to 4 MB (Acrobat Reader's offline installer is several hundred MB) and a PDF
engine of about 1 MB compressed. Three steps, one PR each:

1. **Done: the quick wins (this PR).**
   - **The desktop app has one MuPDF, not two.** PDF to Word used native MuPDF (`mupdf-sys`,
     #30) next to the web app's WebAssembly one. It's gone, with its commands, permissions and
     tests (`src/word/`), so the desktop app doesn't offer PDF to Word for now: the option is
     greyed out with a note. The web app still makes Word documents on the conversion server.
     `crates/convert`'s `word` module is now a feature (on by default, so the server is
     unchanged); the desktop app turns it off. 17 crates left the desktop build, `bindgen`
     and MuPDF's MSVC build (Tesseract included) among them, so desktop CI is faster too.
   - **One HTTP client.** Timestamp requests use `reqwest`, which the updater already brings in,
     instead of `ureq` and its own Mozilla root certificates (`webpki-roots`). Same limits (30
     seconds, no redirects, 256 KB answers, now read in pieces). Certificates now come from
     the system, as for the updater. The live test against both servers passes.
   - **Built for size:** `[profile.release]` with `opt-level = "z"`, LTO, one codegen unit and
     symbols stripped. Panics still unwind, so a bug fails one action, not the whole app.
     **Measured on Linux** (`cargo build --release`, the Rust side only: the web app is
     embedded the same way in both by `tauri build`): `main` 29.9 MB (21.8 MB stripped), this
     PR 7.7 MB; compressed with xz, as the installer's LZMA does, 7.2 MB → 2.5 MB. `"z"` came
     out 0.7 MB smaller than `"s"`. Windows (MSVC) will differ: check the next dry run.
   - Tried and dropped: taking the `name` section (C function names) out of MuPDF's `.wasm`
     after the build (275,679 bytes less). Changing the file after Vite has named it from its
     contents keeps the old name, so browsers that already had the full file would have kept
     it. Our own build (step 2) leaves the names out from the start.
   - **Signature fonts as `.woff2` only**, registered with the FontFace API
     (`sign/signatureFonts.ts`) instead of the packages' stylesheets, which also built `.woff`
     copies (217 KB the service worker cached and the desktop app carried).
   - **Landing page:** the screenshots are WebP (568 KB → 317 KB, no visible change), the
     unused `dark.jpg` is gone, and the three fonts are Latin `.woff2` only, declared in
     `Base.astro` (13 `.woff2` and 5 `.woff` files before, 3 now). The built site went from
     1.46 MB to 0.83 MB.
   - Not done: leaving `sw.js`, the manifest and the large icons out of the desktop app. They
     are 46 KB together, compressed in the app: not worth a separate build step.
2. **Our own MuPDF WebAssembly build (`packages/mupdf`).** `build.sh` builds MuPDF 1.28.1
   from its source release (checksum pinned) with Emscripten 4.0.8, PDF only: no XPS, SVG,
   CBZ, EPUB, MOBI, FB2, images-as-documents, Office or Markdown input, no hyphenation, OCR
   output, brotli or JavaScript (`mujs`). The HTML engine stays (it makes PDFs from text,
   Markdown and HTML), and so does `extract` (Word output, step 3). The CJK fallback font
   (`-DTOFU_CJK`) is a separate file, `DroidSansFallback.ttf`, which the worker reads
   (`packages/core/src/cjkFallback.ts`, through MuPDF.js's font callback) only when a PDF
   needs it; the service worker keeps it once fetched (and a new version copies it over from the
   old cache) but doesn't precache it.
   - The build is reproducible (two clean builds are byte-identical) and its JavaScript and
     type declarations are identical to npm's `mupdf` 1.28.1, so the app's code is unchanged.
     The built files are committed; CI rebuilds them when `packages/mupdf` changes and fails
     if they differ.
   - **Sizes** (`.wasm`): 10,134,143 bytes (3.55 MB brotli) with npm's configuration, now
     6,477,161 (6.5 MB; 2.9 MB gzipped, 2.2 MB brotli); the font is 3.6 MB (1.3 MB brotli),
     downloaded only for CJK text without an embedded font. The hoped-for 1 MB was not
     reachable: what's left is the PDF code (3.9 MB of code), the HTML engine (0.9 MB
     uncompressed, measured without it) and the CJK character maps (about 1.4 MB, which
     MuPDF has no callback to load later).
   - Tested: `cjkFallback.test.ts` (ordinary and CJK PDFs render without reading the font;
     a PDF naming a CJK font it doesn't embed reads it once and its text comes back, and so does
     CJK text in a new PDF) and an end-to-end test (`offline.e2e.ts`: the font is downloaded
     only for CJK text, cached, kept by a new version, and used offline).
3. **PDF to Word with that build**, on the device in both apps: back in the desktop app, and
   the web app no longer sends the pages to the conversion server (no consent dialog: nothing
   leaves the device).
   - **Engine** (`packages/core/src/word.ts`): `WordWriter` opens a copy of the chosen pages
     (`pagesForConversion`, as the server path did: unsaved changes in, no password) and
     drives MuPDF's own DOCX/ODT writer (`DocumentWriter`, which our build keeps) through a
     JavaScript device, a page per request, so **Stop** works between pages and the progress
     says "page X of N". The device passes text and paths through, and draws every picture
     (and image mask) into a PNG at its own size, at most 16 megapixels, as the native code
     did: Word can't show JPEG 2000, JBIG2 or CMYK pictures, and the writer would otherwise
     copy them as they are. A picture that can't be read is left out and counted ("2 pictures
     couldn't be read and were left out"). Limits as before: 256 MB of pictures, then "too
     large". Clips, shadings, groups and masks aren't passed on (the writer ignores them
     anyway).
   - **Differences from the native code:** MuPDF.js devices have no structure callbacks, so a
     tagged PDF's structure (its headings and lists as marked in the file) doesn't reach the
     writer; the writer still finds paragraphs and tables from the layout.
   - **Package fixes** (`tidyWordPackage`, unchanged in purpose and extended): whole `w:sz`
     sizes, the ODT `mimetype` first and stored, and now **pictures' sizes**. MuPDF's writer
     (its `extract` library) leaves out `wp:extent` and `a:ext` for DOCX pictures, which the
     format requires: LibreOffice showed a scan as a dot on a blank page. The PNG's resolution
     now carries the picture's size on the PDF page, and the tidy step writes both from it;
     in an ODT, the writer took the pixels for points (a 150 dpi scan came out twice its
     size), and the frame gets the same size. Pictures larger than a page's text area with
     one-inch margins (6.25 × 9 in, which fits A4 and Letter) are scaled down to fit, since
     the writer sets no page size. Checked in LibreOffice: `scanned-invoice.pdf` is now one
     page with the whole scan, in both formats.
   - **Protocol:** `wordStart`, `wordPage`, `wordFinish` (the bytes are transferred) and
     `wordStop`; the worker loads `word.ts` only when needed. `PdfClient.toWord()` loops
     the pages and always stops a conversion it didn't finish.
   - **Web app:** the Word export calls it in both apps; the consent dialog, the server call
     and the greyed-out desktop option are gone. The server's `pdf-to-word` route and the
     client's `word` job were then removed too (step 4).
   - Tested: `word.test.ts` (the contract's text in order with whole sizes, the ODT's
     `mimetype`, scans as PNG with their size, fitted to the page, in both formats; password
     PDFs refused; picture limits and orientation; the package fixes) and
     `word.e2e.ts` (Chromium: Export → Word saves a `.docx` with no request but GETs).

4. **The server's PDF to Word removed.** The conversion server does Office → PDF only: the
   `pdf-to-word` route is gone from the Worker, the Rust server and `packages/convert-api`
   (along with the `no_pages` detail), and the web client has only the `office` job.
   `crates/convert` is just the `ooxml` link cleaning, with no MuPDF, so the server image no
   longer needs libclang to build. The server's tests check that the old route answers 404,
   and that password-protected and damaged Office files are refused before LibreOffice runs.

**Still open (needs a person):** the installer size in the next release dry run, and the
desktop app on a Windows PC (Export → Word works there; timestamps still work). The PDF to
Word checks in TESTING.md (Word and LibreOffice).

### 33. December features (2026-12-19, PRs #80 to #86)

One PR each. This entry was written after all of them were reviewed; merge it after they are
merged, and fix anything here that changed in review.

- **Dark pages (#80).** `renderPage(index, scale, dark)` in the worker
  (`packages/core/src/darkPages.ts`): one colour matrix (invert plus a 180° hue turn, squeezed
  into the dark theme's surface and text colours), skipping the boxes of pictures found by
  structured text (pictures with transparency are darkened, since the matrix can't keep
  their edges right). A picture covering more than 80% of the page is treated as a scan and
  darkened with it. Display only: no save or export path passes `dark`. About 3 times a plain
  render's time, off the main thread.
- **Crash recovery (#81, `apps/web/src/recovery/`).** After each edit (debounced 1 s) the
  incremental save is kept in the Origin Private File System (IndexedDB as a fallback), with a
  SHA-256 checked on read, written atomically, the 5 most recent documents, at most 256 MiB
  each. Offered on start and when the same file is opened again; a tab holds a Web Lock so its
  live snapshot isn't offered as lost elsewhere. Deleted on save, discard or opening another
  file. Not kept: password-protected files, documents with applied redactions, a pending
  password change. The snapshot stays on the device, so it's within the privacy statement as
  it is.
- **Command line and MCP server (#82, `packages/cli`).** `pdfoctopus <command>` over
  `PdfEngine`, run with Bun, `--json` on every command, passwords only from a file or stdin,
  changes only with `-o` or `--in-place`, incremental unless the operation must rewrite
  (redact, compress, password), which the output says. `pdfoctopus mcp` serves the same
  operations over stdio (official MCP SDK); `--root` confines every path, with realpath
  checks.
- **Compress to a target size (#83).** `sizeBreakdown.ts` splits a file's bytes into parts
  that always sum to its size; `compressTarget.ts` tries the three presets, then a binary
  search over 16 lower settings (at most 8 compressions), and Stop works between tries.
- **Redaction that checks itself, and patterns (#84).** `redactionCheck.ts` reads every
  redacted page back (letters, picture pixels, annotations) and rolls back with an error if
  anything is left; `redactText.ts` removes glyphs MuPDF's pass missed, such as a scan's
  invisible OCR layer stretched with `Tz`. `patterns.ts`: email, phone, IBAN, card (Luhn),
  date, web address, behind a Patterns menu in the find bar. Not handled yet: text inside
  form XObjects (such pages are refused, not left unchecked).
- **Text edits that check themselves (#85, `textVerify.ts`).** Typed glyphs are really drawn,
  the text reads back as typed (and the old words are gone), and nothing outside the edit
  changed (text and pixels, renders capped at 16M pixels). A failed check puts the page back
  and says why. Lines drawn in several colours are rewritten op by op, so each part keeps its
  colour and stays under shapes drawn after it. Still open: paragraph edits use the first
  op's colour for the whole paragraph; making a grey hint longer than its slot on the IRS
  1040 is refused.
- **Linux desktop app (#86).** AppImage, `.deb` and `.rpm` (x86_64) from `ubuntu-22.04` in
  the release workflow; the AppImage is signed for the updater (`linux-x86_64-appimage` in
  `latest.json`); the packages don't self-update. CI's `desktop-linux` job checks and tests
  the Rust side. Office conversion stays Windows only. **Still open (needs a person):** run
  the app on a Linux desktop (it was built and its packages checked, but not launched), and
  the next release dry run with the Linux job.
- **CI:** the CJK font end-to-end test could time out when the start screen was still on its
  way out as it clicked "Make a new PDF" (#87); it now retries until the dialog is up.

### 34. Preparing 0.1.0 (2026-12-24)

- **Updater key: done.** The public key is in `tauri.conf.json`; the private key and its
  password are secrets in the `release` environment. The owner must keep a backup of both.
- **0.1.0 goes out unsigned.** SignPath only accepts projects that have already made a release
  and can show some public use, so apply after 0.1.0 is out. Its other conditions are met or
  prepared: GitHub two-factor login is on, and the
  [code signing policy](./docs/CODE-SIGNING.md) is linked from every page of the site.
- **Tests on Windows:** the command line's tests pass there and now run in CI's Windows job.
  `.gitattributes` keeps LF line endings, so `bun run check` works on Windows too.
- **Tried on a real Windows 11 PC:** installed from a local build, then edited, marked up,
  signed, redacted, compressed, protected and reopened a 3-page handout, a 178-page slide deck
  and the W-9 form. Fixed on the way:
  - Every "are you sure?" question counted as "yes" in the desktop app, because Tauri's dialog
    plugin makes `window.confirm` return a promise. Use `askUser.ts`; Biome's `noAlert` rule
    now stops new ones. Closing the window with unsaved changes asks too.
  - Text typed in a text edit was lost if you saved or moved on before applying it.
  - A form box clicked straight after typing in a field wasn't ticked.
  - "Redact all" now opens Protect, where Apply redactions is.
  - Still open: see Problems found in [TESTING.md](./TESTING.md).
- **Messages slide in at the side** (`ui/Toast.tsx`) instead of a plain line of text under the
  top bar, so they're noticed and the page doesn't move. Errors and "Saving…" stay until closed
  or replaced; the rest leave after a time that depends on their length, and wait while the
  pointer or the keyboard is on them. Screen readers get them as before.
- **0.1.0 was published on 2026-12-24.**
- **Still open:** the weekly fuzz run fails (5 variants each week); see whether any can reach
  users.

### 35. 0.1.1 and the Linux checks (2026-12-24)

- **Linux:** the packages were installed and used on Ubuntu 24.04, Debian 13, Fedora 45 and
  openSUSE Tumbleweed (under WSL), new and as an upgrade from 0.1.0. Fixed on the way: the package
  name (`pdfoctopus`, not `pd-foctopus`) and the zoom menu's cut-off text.
- **Word export** keeps line breaks.
- **Downloads** on the site start straight away, from release files with fixed names.
- **Updating works:** 0.1.0 on Windows found 0.1.1, installed it and started again as 0.1.1.
- **Releases start on merge:** `tag-release.yml` makes the tag. 0.1.1 was still tagged by hand, so
  the next version is its first real try.
- **Still open:** the AppImage crash on Fedora (TESTING.md, Problems found), the AppImage updating
  itself, GNOME and KDE desktops, printing, a GPG signature for the `.rpm`, and code signing.

### 36. 0.1.3: tabs, recent files, printing and smaller files (2026-12-31)

- **Structure.** `App.tsx`, `styles.css`, the engine and the desktop app's Rust files were each split by
  job, and the lint now stops a file at 800 lines. CONTRIBUTING.md, "Code structure", says where things
  go. Entries above name files as they were then: what was in `engine.ts` is in `engine/`, and `textEdit.ts`,
  `paragraphs.ts` and `signatureCheck.ts` have their parts beside them. Ultracite's rules are on in `biome.jsonc`; Outtrue's interface rules run on Oxlint; Clippy runs with `pedantic` lints.
- **Pop-ups.** `welcome/` has the two the start screen may open with, once each: what's new
  (`WhatsNew.tsx`, rewritten per release) and, on the web, whether to keep recent files. An update is
  a pop-up only when nothing is open: over a document it would take the focus, so there it's a card.
- **State outside React.** `session/documentSession.ts` holds one open document with its own engine;
  `session/documentTabs.ts` holds the tabs. Both are an `Observable` that components follow. A hidden
  tab stays mounted in React's `<Activity>`, keeps its page and zoom, and gives back its drawn pages.
- **Tabs (#123).** The strip shows with two or more. A file already open is found by its place or by
  name, size and date. Ids in the page get the tab's number (`ui/tabScope.ts`).
- **Recent files (#124, `apps/web/src/recent/`).** Desktop: `recent-files.json` in the app's data folder,
  kept by the Rust side, on by default. Web: file handles in IndexedDB, off by default, offered when
  `showOpenFilePicker` exists.
- **Opening and saving by place.** The page only gets places the user opened or chose, as records from
  `files/opened.rs`. A second start hands its files to the app that's running. `files/replace.rs` writes
  the new file beside the old one, then swaps them.
- **Printing (#116, `apps/web/src/print/`).** The engine draws each page for the printer, at 300 dpi, or less
  for long documents, into a hidden frame that's handed to the print window.
- **Save by itself (#117, `session/autosave.ts`).** Off by default. The rules on what waits for the user are
  at the top of that file.
- **Long chains (#121).** Rewriting them is safe with our MuPDF patch `mark-chains.patch`.

## Overview

| #   | Phase                                                             | Estimate | Status         |
| --- | ----------------------------------------------------------------- | -------- | -------------- |
| 0   | [Foundations](#phase-0-foundations)                               | 1–2 wks  | 🟨 In progress |
| 1   | [Core viewer + page tools](#phase-1-core-viewer--page-tools)      | 2–3 wks  | 🟨 In progress |
| 2   | [Sign, annotate & forms](#phase-2-sign-annotate--forms)           | 3–4 wks  | 🟨 In progress |
| 3   | [Security, compress & create](#phase-3-security-compress--create) | 2–3 wks  | 🟨 In progress |
| 4   | [Conversion](#phase-4-conversion)                                 | 2–3 wks  | 🟨 In progress |
| 5   | [Certificate signatures](#phase-5-certificate-signatures-pades)   | 2–3 wks  | 🟨 In progress |
| 6   | [True text editing](#phase-6-true-text-editing)                   | 4–8+ wks | 🟨 In progress |
| 7   | [Polish & launch](#phase-7-polish--launch)                        | 2–3 wks  | 🟨 In progress |
| —   | [Later (post-launch)](#later-post-launch)                         | —        | ⬜ Not started |

---

## Phase 0: Foundations

**Goal:** a working monorepo where the web and desktop apps both open, render and save a PDF.

### Accounts & admin

- [x] Choose and register the domain on Cloudflare: `pdfoctopus.app` (2026-12-06)
- [ ] Apply to SignPath's free code-signing program for open source
- [x] ~~Create an Oracle Cloud account and try to claim an Always Free ARM VM~~ No longer
      needed: the conversion server runs on Cloudflare Containers (Phase 4)
- [x] Quick trademark check on the name (2026-12-24): no mark for "pdfoctopus" or "pdf octopus"
      in the US register or TMview. A quick look, not legal advice; Nigeria's register wasn't
      searched

### Repository

- [x] GitHub repo created
- [x] `LICENSE` file (AGPL-3.0-or-later)
- [x] `README.md` describing the project
- [x] `CONTRIBUTING.md` with DCO sign-off instructions
- [x] `PHASES.md` (this file)
- [x] Enable a DCO check on pull requests (e.g. the DCO GitHub App)
- [x] Branch protection on `main` (require CI + review)
- [x] Issue and PR templates

### Monorepo & tooling

- [x] Bun + Turbo monorepo with workspaces
- [x] `apps/web`: Vite + React + TypeScript
- [x] `apps/desktop`: Tauri v2 shell pointing at `apps/web`
- [x] `packages/core`, `packages/sign`, `packages/ui` scaffolded
- [x] `services/convert` placeholder (Docker Compose)
- [x] `fixtures/` folder
- [x] Shared TypeScript config
- [x] Linting + formatting (Biome)
- [x] Test runner (Vitest)
- [x] CI on GitHub Actions: lint, typecheck, test, build
- [x] `SPDX-License-Identifier: AGPL-3.0-or-later` header in every source file
- [x] "Source code" link in the app footer (AGPL network clause)

### PDF engine

- [x] `mupdf` (WebAssembly) installed in `packages/core`
- [x] MuPDF runs inside a Web Worker
- [x] Open a PDF and render page 1 in the web app
- [x] Save a PDF back to disk (download in web, native save in desktop)
- [x] Lazy-load the WebAssembly with a loading/progress indicator
- [x] Cache the WebAssembly with a service worker
- [x] Recover gracefully if the worker crashes on a bad file

### Test files

- [x] Collect 30+ real-world PDFs in `fixtures/` (invoices, contracts, forms, scans, CJK,
      encrypted, signed, very large, malformed)
- [x] Document the source and licence of each fixture

### Exit criteria

- [ ] `bun install && bun run dev` opens the web app and renders a PDF
- [ ] `bun run desktop` opens the same app in a native Windows window
- [ ] CI is green on `main`

---

## Phase 1: Core viewer + page tools

**Goal:** a fast, pleasant viewer and every page-level operation.

### Viewer

- [x] Open files by drag-and-drop, file picker and (desktop) "Open with"
- [x] Render all pages with virtual scrolling (only visible pages rendered)
- [x] Zoom (fit width, fit page, custom %) and pinch-to-zoom
- [x] Thumbnail sidebar
- [x] Text search with highlighted results and next/previous
- [x] Page navigation (go to page, keyboard shortcuts)
- [x] Dark mode
- [x] Show document properties (title, author, page count, size)

### Page tools

- [x] Merge multiple PDFs
- [x] Split by range, every N pages, or into single pages
- [x] Reorder pages by drag-and-drop in the thumbnail view
- [x] Rotate pages
- [x] Delete pages
- [x] Insert pages (blank or from another PDF)
- [x] Extract pages into a new PDF
- [x] Undo / redo for all page operations

### Saving

- [x] Incremental save by default (edits appended, original bytes untouched)
- [x] When a file can't be saved incrementally, ask the user before rewriting it
- [x] Automated test: the original bytes stay identical after an incremental save
- [x] "Save as" a new file

### Exit criteria

- [x] Every page tool works on all `fixtures/` without crashing
- [x] A 500-page PDF scrolls smoothly
- [ ] Saved files open correctly in Adobe Reader and a browser PDF viewer

---

## Phase 2: Sign, annotate & forms

**Goal:** everyday signing, markup and form filling.

### Simple signatures

- [x] Draw a signature (mouse, pen, touch) with smoothing
- [x] Type a signature with a choice of handwriting fonts
- [x] Upload a signature image
- [x] Automatic background removal for photos of paper signatures
- [x] Save signatures and initials for reuse (stored locally)
- [x] Date stamps
- [x] Place, resize and move signatures on the page

### Annotations

- [x] Highlight, underline, strikethrough
- [x] Sticky-note comments
- [x] Freehand drawing
- [x] Shapes (rectangle, ellipse, line, arrow)
- [x] Add text boxes and images (overlay edits)
- [x] White-out
- [x] Stamps (Approved, Draft, Confidential, custom)
- [x] Edit and delete existing annotations

### Redaction

- [x] Mark areas or search results for redaction
- [x] Apply redactions (true removal of text and images underneath, not black boxes)
- [ ] Test: redacted text can't be found or copied afterwards (automated tests pass; the
      search-and-copy check in Adobe Reader, in TESTING.md, is still to do)

### Forms

- [x] Fill AcroForm fields (text, checkbox, radio, dropdown, date) (date fields are filled in
      as text; form scripts don't run)
- [x] Create new fields: text, checkbox, radio, dropdown, signature, date
- [x] Edit field properties (name, required, default value) (moving and resizing fields come
      later)
- [x] Flatten forms
- [x] Detect XFA forms and show a clear warning (hybrid forms are filled in and their XFA copy
      removed; XFA-only forms get a warning when opened)

### Exit criteria

- [ ] Signed, annotated and filled PDFs display correctly in Adobe Reader
- [ ] Redaction verified as true removal on all relevant fixtures

---

## Phase 3: Security, compress & create

**Goal:** passwords, smaller files and making new PDFs.

### Password & permissions

- [x] Add an open password (AES-256)
- [x] Remove a password (when the user knows it; with the permissions password if the file
      restricts anything)
- [x] Set permissions: print, copy, edit, annotate, fill forms, assemble
- [x] Verify output with qpdf (opens with password, refuses without, reports AES-256) (checked
      by hand with libqpdf 11 through pikepdf; not in CI yet)
- [ ] Verify output in Adobe Acrobat and Adobe Reader

### Compress

- [x] Presets: High quality, Balanced, Smallest
- [x] Image downsampling for the "Smallest" preset (and "Balanced", at a higher resolution)
- [x] Show file size before and after
- [x] Optional "optimise and rebuild" save (High quality: rebuilt, pictures untouched)

### Create

- [x] Blank PDF (choose page size and count)
- [x] Images → PDF (JPG, PNG, multiple images, page order)
- [x] HTML → PDF (laid out by MuPDF's HTML engine: basic CSS, nothing fetched)
- [x] Plain text → PDF
- [x] Markdown → PDF

### Exit criteria

- [ ] Encrypted files open in Acrobat with the password and are refused without it
- [x] Compression never makes a file larger (fall back to the original if it would): a copy
      that isn't at least 1% smaller isn't offered for saving

---

## Phase 4: Conversion

**Goal:** get content out of PDFs and Office files into PDFs.

### PDF → other formats (in the browser)

- [x] PDF → PNG / JPG (choose resolution, pages)
- [x] PDF → HTML
- [x] PDF → plain text
- [x] PDF → SVG
- [x] Download multiple outputs as a ZIP

### PDF → Word (DOCX / ODT), labelled "beta"

- [x] Desktop: made on the computer. Built with native MuPDF via the Rust layer (2026-12-06,
      Next up #30), taken out to make the installer smaller, and back with our own
      WebAssembly build of MuPDF (2026-12-13, Next up #32)
- [x] Web: made in the browser with the same engine, nothing uploaded (2026-12-13, Next up
      #32; it used the conversion server, with consent, from 2026-12-07, Next up #31)
- [x] Clear note that tables may come through as plain text (desktop and web)

### Office → PDF (Word, Excel, PowerPoint)

- [x] Desktop: use the installed Microsoft Office (COM automation) (2026-12-06, Next up #28);
      the hand checks on a Windows PC with Office (TESTING.md) are still open
- [ ] Desktop fallback when Office isn't installed: conversion server
- [x] Web: conversion server (LibreOffice) with explicit opt-in consent (2026-12-07, Next up
      #31; works once the server is switched on)

### Conversion server

Moved from an Oracle VM with Gotenberg behind Cloudflare Tunnel and Access to Cloudflare
Containers behind a Worker (2026-12-07, Next up #31).

- [x] Conversion servers on Cloudflare Containers (LibreOffice), reachable only
      through the PDFoctopus Worker, with no internet access; nothing secret ships in the apps
- [ ] Switched on: Workers Paid plan, deployed, `CONVERSIONS_ENABLED` set (needs the owner)
- [x] Kill switch (`CONVERSIONS_ENABLED`)
- [x] Files deleted immediately after conversion; no request logging of file contents
- [x] Size limits, timeouts and rate limiting (25 MB, 60 s, 3 a minute and 20 a day per
      address, 300 a day for everyone)
- [x] Rebuild-from-scratch instructions (stateless: a deploy; services/convert/README.md)
- [ ] Health check / uptime monitoring (`/health` is there; nothing watches it yet)

### Exit criteria

- [ ] Every conversion works on representative fixtures
- [ ] The web app never uploads a file without the user's explicit consent
- [ ] The desktop app converts fully offline when Office is installed

---

## Phase 5: Certificate signatures (PAdES)

**Goal:** legally meaningful digital signatures that validate in Adobe Reader.

### Signing engine (`packages/sign`)

- [x] Create a signature field and reserve space for the signature with MuPDF
- [x] Build the CMS / PKCS#7 signature with PKI.js
- [x] Follow the PAdES baseline (B-B) profile
- [x] Optional: trusted timestamp (B-T) via a public timestamp server
- [x] Always save incrementally so earlier signatures stay valid
- [x] Link the visible signature appearance to the cryptographic signature

### Certificate sources

- [x] Web: load a `.p12` / `.pfx` file and sign in the browser (WebCrypto + PKI.js)
- [ ] Desktop: Windows certificate store (Rust)
- [ ] Desktop: USB smart cards / tokens (Rust)

### Validation

- [x] Signature panel listing signatures in a document and whether each is valid
- [x] Detect if a document was changed after signing

### Exit criteria

- [ ] Adobe Reader's signature panel shows "valid" for our signatures
- [ ] A second signature added later leaves the first one valid

---

## Phase 6: True text editing

**Goal:** edit existing text in place without breaking the layout. This is our differentiator.

### Step 1: single-line edits

- [x] Find text runs with structured-text extraction
- [x] Click-to-edit a line of text
- [x] Check the embedded font has the glyphs needed
- [x] Replace the run in the page content using the same embedded font
- [x] Fall back to the closest system font by metrics when glyphs are missing, and warn the user

### Step 2: paragraph reflow

- [x] Detect paragraphs and their bounding boxes
- [x] Reflow text inside the paragraph's box without shifting anything else on the page
- [x] Warn when edited text no longer fits

### Step 3: complex layouts

- [x] Multi-column text
- [x] Right-to-left and CJK text

### Quality

- [x] Regression tests against every fixture (render before/after and compare)
      (`textRegression.test.ts`: a line and a paragraph edited and undone on the first two pages
      of every fixture with text that can be edited)
- [x] Clear in-app explanation of what can and can't be edited

### Exit criteria

- [ ] Single-line and paragraph edits work on invoices and contracts in `fixtures/`
- [ ] No edit ever changes content outside the edited paragraph

---

## Phase 7: Polish & launch

**Goal:** a trustworthy v1 that people can install and use.

### Quality

- [x] Fuzz the engine with malformed PDFs; no crashes reach the user
- [ ] Accessibility pass (keyboard navigation, screen readers, contrast): the automated pass is
      done (2026-12-02, Next up #23); the hand checks in TESTING.md (real screen readers,
      Windows High Contrast, zoom, phones) are still open
- [ ] Performance pass (startup time, large files, memory use): the measured pass and its CI
      guards are done (2026-12-04, Next up #24); the hand checks in TESTING.md (low-end phones,
      the desktop app) are still open
- [ ] Final check of every feature in Adobe Reader / Acrobat

### Desktop release

- [x] Windows installer (NSIS): built on GitHub and installed on a real Windows 11 PC
      (2026-12-24, Next up #26 and #34)
- [ ] Code signing (SignPath or paid certificate): the optional SignPath steps are in the
      release workflow (Next up #26); choosing and setting up the certificate is still open
- [x] Auto-update, asking the user first: 0.1.0 updated itself to 0.1.1 on Windows (2026-12-24,
      Next up #26 and #35)
- [x] Release pipeline on GitHub Actions publishing to GitHub Releases: used for 0.1.0 and 0.1.1
      (2026-12-24, Next up #26 and #35)

### Web release

- [x] GitHub repo connected to Cloudflare Workers Builds (auto-deploys `main`)
- [x] First successful deploy of the web app from `main`
- [x] Live at `pdfoctopus.josanderson25.workers.dev` (temporary address)
- [x] Point the chosen domain at it: `pdfoctopus.app` via `routes` in `wrangler.jsonc` (2026-12-06)
- [ ] Offline support (service worker): the automated pass is done (2026-12-05, Next up #25);
      the hand checks in TESTING.md (other browsers, phones, a live deploy) are still open

### Docs & site

- [x] Landing page on the chosen domain: `apps/site` (Astro), with the web app moved to `/app/`
      (Next up #31); live once merged
- [x] User guide / FAQ: [docs/user-guide.md](./docs/user-guide.md) (2026-12-06, Next up #27)
- [x] Privacy statement (what stays local, what is uploaded and when):
      [docs/PRIVACY.md](./docs/PRIVACY.md) (2026-12-06, Next up #27); update it before any
      change to what the app sends
- [ ] Screenshots and a short demo video

### Launch

- [ ] Decide on telemetry (none, or opt-in crash reports only)
- [ ] Set up GitHub Sponsors / donations (optional)
- [ ] Post on GitHub, Product Hunt, Hacker News ("Show HN"), Reddit (r/opensource, r/sysadmin)

### Exit criteria

- [ ] Signed Windows installer installs without a SmartScreen warning
- [ ] Web app live on the chosen domain
- [ ] v1.0.0 tagged and released

---

## Later (post-launch)

- [ ] OCR for scanned PDFs (Tesseract)
- [ ] PDF → Excel tables
- [ ] PDF/A (archival) output
- [ ] Batch processing
- [x] Command-line tool (2026-12-19, Next up #33)
- [ ] macOS desktop build (Linux: done, #86)
- [ ] Our own WebAssembly build with DOCX output (removes the server for web DOCX). Moved up:
      Next up #32, steps 2 and 3
- [ ] Translations / non-English UI

## Open questions

- [ ] Monetisation later? (donations, GitHub Sponsors, paid support for businesses)
- [ ] macOS desktop build in v1 or later?
- [ ] Translations in v1?
- [ ] Telemetry: none, or opt-in anonymous crash reports only?
