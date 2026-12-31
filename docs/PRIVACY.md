<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# Privacy

_Last updated: 2026-12-31. This describes what the code does today, in the web app and the
desktop app for Windows and Linux._

**In short:** your files never leave your device unless you agree, for that file, to convert
it on PDFoctopus's conversion server (web app only; see
[Conversion server](#conversion-server-web-app)). PDFoctopus has no accounts, and the apps'
own code has no tracking, telemetry or analytics. The website is different: its host,
Cloudflare, counts visits and keeps request logs for up to 7 days (see [Hosting](#hosting)).
Apart from that, the only things that go over the network are the app itself being
downloaded (the font for Chinese, Japanese and Korean text only when a PDF first needs it,
from the same place), the web app checking for a new version of itself, a few small requests in the
desktop app that you switch on yourself, links you click, and, when you convert an Office file
in the desktop app, a few kinds of link inside that file that PDFoctopus can't switch off yet
(see [Office conversion](#office-conversion)).

## What stays on your device

- **Your files.** PDFs are opened, edited, signed and saved on your own computer or in your own
  browser tab. They are never uploaded, by the web app or the desktop app, except a file you
  agree to send to the conversion server (web app only, below).
- **Digital IDs.** A `.p12` / `.pfx` file and its password are used in memory to sign and then
  forgotten. They are never stored or sent anywhere.
- **What the app remembers**, in your browser's local storage (in the desktop app, its own
  storage on your PC):
  - signatures and initials you chose to keep with **Remember on this device** (✕ next to one
    forgets it);
  - the light or dark theme you picked;
  - which timestamp server you chose last (see below);
  - desktop app only: your answer to "Look for updates when PDFoctopus starts?";
  - whether you turned off the "Need a hand?" card;
  - whether you turned on **Save by itself**;
  - which version's "What's new" you've seen, and that you were asked about recent files.

  Clearing the site's data
  in your browser removes all of this. Uninstalling the desktop app keeps it unless, on Windows,
  you tick **Delete the application data**.

- **The list of recent files**, on the start screen. It holds each file's name, size, place, when
  you last opened it and whether you pinned it: never its contents, a picture of its pages or its
  password. It is never sent anywhere.
  - **Desktop app:** on until you turn it off, in a file in the app's own data folder.
  - **Web app:** off until you say yes to **Keep a list of recent files**. The browser then keeps a
    link to each file (a "file handle") in its storage for this site. The link only works in your
    browser on this device, and the browser may ask you before the app can read the file again.
  - **Remove** takes one file off the list, **Clear** empties it, and **Turn off** empties it and
    stops keeping it. None of them touch the files themselves.

- **Recovery copies of unsaved work.** While you have unsaved changes, the app keeps a copy of
  the document (your file plus your edits) in your browser's private storage on this device, so
  a crash or a closed tab doesn't lose them. It is never sent anywhere and never written to your
  own file. Each open document keeps its own copy, so two with the same file don't overwrite
  each other. The copy is deleted when you save the document or close it without saving.
  Copies that were offered after a crash and
  not restored stay until you choose **Discard**, the browser evicts them, or you clear the
  site's data in your browser. Only the five most recent documents are kept. Nothing is kept for
  password-protected files or files over 256 MiB. Once a redaction has been applied or a
  password change is pending, the copy stops being updated: an earlier copy may remain, but
  it won't have those changes.

- **Printing.** The pages are made ready on your device and handed to your browser's or system's
  print window. What happens then is up to your printer: a network or cloud printer gets the pages
  as from any other program.

- **The web app's offline copy.** After your first visit the browser keeps a copy of the app's
  own files (not your PDFs) so it works offline. Clearing the site's data removes it.

## What goes over the network, and when

| What                                     | When                                                                                                                                                                                                                                                                                             | Sent to                                                  | What's sent                                                                                   |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Loading the web app                      | Automatically: when you open the site, then a check for a new version every hour while it's open and when your connection comes back                                                                                                                                                             | The site's host, Cloudflare                              | Ordinary web requests for the app's files. No PDF.                                            |
| Visit counting (website only)            | When a page of the site loads, if Cloudflare adds its counting script to it                                                                                                                                                                                                                      | Cloudflare Web Analytics                                 | The page address, the referring site, and browser and device type. No cookies, no PDF.        |
| Trusted timestamp (desktop app only)     | Only when you tick **Add a trusted timestamp** while signing (off by default)                                                                                                                                                                                                                    | DigiCert or Sectigo, whichever you choose                | A fingerprint (SHA-256 hash) of the signature and a random number. Never the file.            |
| Update check (desktop app only)          | Only if you said yes to checking at start, or click **Check for updates**                                                                                                                                                                                                                        | GitHub (the project's release page)                      | A request for one small file listing the newest version. Nothing about you or your files.     |
| Downloading an update (desktop app only) | Only when you click **Download and install**                                                                                                                                                                                                                                                     | GitHub                                                   | A normal download request.                                                                    |
| Installing the desktop app               | Only on a PC without Microsoft Edge WebView2 (rare on Windows 10 and 11)                                                                                                                                                                                                                         | Microsoft                                                | The installer downloads WebView2, which the app needs to run.                                 |
| Office conversion (desktop app only)     | Only when you convert an Office file with a link that isn't switched off: mostly older formats (`.doc`, `.xls`, `.ppt`), RTF and OpenDocument files with a data connection or linked object set to update, and workbooks whose formulas fetch data (see [Office conversion](#office-conversion)) | Wherever that connection or link points                  | What the file's connection or link asks for, sent by Microsoft Office itself. Never your PDF. |
| Conversion server (web app only)         | Only when you open a Word, Excel or PowerPoint file and then press **Send and convert** in the dialog that asks first. Opening that dialog asks the server how many conversions are left (no file is sent)                                                                                       | PDFoctopus's conversion server, on Cloudflare            | The file's contents and its kind (such as `docx`), never its name.                            |
| Links you click                          | When you click one (for example **Source code** in the footer)                                                                                                                                                                                                                                   | Wherever the link goes (GitHub, for the app's own links) | A normal visit to that page.                                                                  |

Like any server you connect to, each of these sees your IP address and the usual request
details (such as your browser or app type and the address requested). Apart from the
conversion server, none of them receives any of your files.

Some details worth knowing:

- **Timestamps.** DigiCert's timestamp server only works over plain `http`, so the hash it
  receives isn't encrypted on the way. A hash can't be turned back into your document. The
  web app can't add timestamps at all (browsers aren't allowed to reach these servers).
- **Updates.** The desktop app asks the first time it starts whether to look for updates, and
  makes no update request before you answer. A check tells GitHub that a computer at your IP
  address is running PDFoctopus; that's why it's your choice.
- **Checking signatures.** Signatures in a PDF are checked on your device. PDFoctopus does not
  contact certificate authorities (no OCSP or CRL lookups).
- **Links.** In the desktop app, the app's own links (Source code, Help, Privacy) open in your
  default browser; it can't open any other web address.
- **Fonts and code** are bundled with the app. Nothing is loaded from other websites or CDNs.

## Hosting

The website and the web app are served by Cloudflare (at
`pdfoctopus.app`, the app under `/app/`). Cloudflare handles every request for the app's files,
as any web host does, and processes data such as IP addresses to deliver the site and protect
it from abuse. Two Cloudflare features are switched on for the site:

- **Web Analytics**, which counts visits (pages viewed, the referring site, country, browser
  and device type) without cookies, so the project can see roughly how many people use the
  site. It doesn't see your files.
- **Workers Logs**, which record each request to the site (time, address requested, response
  and request details such as IP address and browser) for up to 7 days, to find and fix
  problems.

Neither runs in the desktop app. Cloudflare's own privacy policy covers what it does with
this data. The source code and desktop downloads are
hosted on GitHub, under GitHub's privacy policy.

## Office conversion

The Windows app converts Word, Excel and PowerPoint files with the Microsoft Office installed
on your PC. PDFoctopus sends nothing anywhere: Office works on a temporary copy on your device,
which is deleted afterwards.

Before Office opens that copy, PDFoctopus cleans it if it's a Word, Excel or PowerPoint 2007 or
later file (`.docx`, `.docm`, `.xlsx`, `.xlsm`, `.xlsb`, `.pptx`, `.pptm`, `.ppsx`, told apart by
what's inside, so a renamed one counts too), so that Office uses what the file has saved
instead of fetching anything:

- Links to other files or websites (linked pictures, linked objects, attached templates,
  subdocuments, links to other workbooks, linked audio and video, mail merge data sources) are
  pointed at a file that doesn't exist.
- Excel data connections, pivot tables and queries are set not to refresh when the file opens
  or on a timer.
- Linked objects and linked charts are set not to update automatically. Where the file has a
  saved picture of them, that picture is used.

Hyperlinks are kept as they are: Office doesn't follow them while converting, and they stay
clickable in the PDF. Your own file isn't changed, only the temporary copy. If a file can't be
cleaned (because it's damaged, or a part it has to read to check the file, such as one
holding links or refresh settings or the file's list of parts, is bigger than 64 MB, or the file
unpacks to far more data or has far more parts than a real document), it isn't converted.

What isn't cleaned, so Office may still reach another file or the network:

- Files in the older formats (`.doc`, `.xls`, `.ppt`, `.pps`), RTF and OpenDocument (`.odt`,
  `.ods`, `.odp`). Word's "update links" options are still turned off during a conversion and
  Excel still doesn't update links to other workbooks, but a data connection or linked object
  in these files can still refresh or update.
- In `.xlsb` workbooks, data connections and pivot tables (they're stored in a binary form);
  their links to other files are cleaned.
- Excel formulas that fetch data themselves, such as `WEBSERVICE`, `IMAGE` or `RTD`, if Excel
  recalculates them while opening the file.
- Word field codes such as `INCLUDETEXT` and `LINK`, which are left as they are. Word's
  options to update fields and links are off during a conversion, so Word shouldn't update
  them; pictures from `INCLUDEPICTURE` are cleaned like other linked pictures.
- Links stored inside an embedded object's own data or inside an SVG picture, which PDFoctopus
  doesn't look into.

The [user guide](user-guide.md) says how to remove these first.

Office also sends Microsoft its own diagnostic data while it works, as it does whenever you use
it. How much depends on your Office version and its privacy settings (in Office: **File >
Account > Account Privacy**). PDFoctopus doesn't control or see that data.

## Conversion server (web app)

A browser can't convert Word, Excel or PowerPoint files to PDF by itself. For that job only,
the web app can send the file to PDFoctopus's conversion server, which runs on Cloudflare at
`pdfoctopus.app/api/convert/`. The desktop app never uses it. PDF to Word doesn't use it
either: both apps make Word documents on your device.

- **You're asked every time.** Before a file is sent, a dialog says what will be sent and what
  happens to it. Opening the dialog asks the server how many conversions are left (a request
  with no file, no name and no cookies); the file is sent only if you press **Send and
  convert**. Cancel, Escape or closing the dialog sends nothing more.
- **What's sent:** the file's contents and its kind (such as `docx`), over HTTPS. Never its
  name, and no cookies.
- **What happens to it:** it's converted and the result is sent back to your browser. The file
  is held in memory and in a temporary folder of its own, which is deleted as soon as the
  answer is ready, also after an error or a timeout. Nothing is kept and nothing about the
  file is logged: the server's own logs say only which kind of conversion ran, how it ended
  and how long it took. Cloudflare's request logs (see [Hosting](#hosting)) record the request
  as for any other page, not the file.
- **Cut off:** the conversion servers have no internet access, so a link or picture in a
  document can't fetch anything while it's converted. In a Word, Excel or PowerPoint 2007+
  file (`.docx`, `.xlsx`, `.pptx` and their variants), links to other files and websites are
  also cut before LibreOffice opens it, as in the desktop app (above); clickable hyperlinks are
  kept and stay links in the PDF. Older formats, RTF and OpenDocument files are converted as
  they are: their links can't reach the internet, and a link to a file could reach only the
  conversion server's own program files, never another person's file (each server converts
  one file at a time and deletes it before the next).
- **Limits, without storing who you are:** 3 conversions a minute (counted per Cloudflare
  location, so roughly) and 20 a day per IP address, 300 a day for everyone, files up to
  25 MB. The daily counts, and the key the per-minute limit is counted under, are made from a
  hash of your IP address with a secret random value made for that day. That value is deleted
  when the day ends (UTC), with the counts, so neither can be traced back to an address
  afterwards.
- **Cancelling** stops the upload, or the wait for the answer. A conversion the server had
  already started is stopped too, but it still counts towards the limits.

The code is in [`services/convert`](../services/convert/README.md). The owner can switch the
server off at any time; the app then says conversions are unavailable, and sends nothing.

## Changes

If anything here changes (for example, if opt-in crash reports are ever added), it will be
announced in the [changelog](../CHANGELOG.md) and this page will be updated before the change
is released. The code is open: everything above can be checked in the
[source code](https://github.com/AndersonDesign1/pdfoctopus).

Questions? Email [hello@andersonjoseph.com](mailto:hello@andersonjoseph.com) or open an
issue on [GitHub](https://github.com/AndersonDesign1/pdfoctopus/issues).
To report a privacy or security problem without posting it publicly, use GitHub's
[private vulnerability reporting](https://github.com/AndersonDesign1/pdfoctopus/security/advisories/new)
(the repository's **Security** tab → **Report a vulnerability**).
