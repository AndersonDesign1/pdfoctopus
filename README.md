# PDFoctopus

[![An invoice open in PDFoctopus with the Sign tools showing, in front of a contract in dark mode](./docs/images/pdfoctopus.png)](https://pdfoctopus.app)

**[Open it in your browser](https://pdfoctopus.app/app/)** · [Download](https://pdfoctopus.app/download/) ·
[User guide](./docs/user-guide.md) · [What's new](./CHANGELOG.md)

**Status: early release.** Keep a copy of important files. See [PHASES.md](./PHASES.md) to follow
progress.

## Get it

| Where                    | How                                                                                                                           |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| **Browser**              | [pdfoctopus.app/app](https://pdfoctopus.app/app/): nothing to install, and it works offline after the first visit             |
| **Windows**              | [Installer](https://github.com/AndersonDesign1/pdfoctopus/releases/latest/download/PDFoctopus-windows-x64-setup.exe) (64-bit) |
| **Debian, Ubuntu, Mint** | [.deb](https://github.com/AndersonDesign1/pdfoctopus/releases/latest/download/PDFoctopus-linux-amd64.deb)                     |
| **Fedora, openSUSE**     | [.rpm](https://github.com/AndersonDesign1/pdfoctopus/releases/latest/download/PDFoctopus-linux-x86_64.rpm)                    |
| **Other Linux**          | [AppImage](https://github.com/AndersonDesign1/pdfoctopus/releases/latest/download/PDFoctopus-linux-x86_64.AppImage)           |

The Windows installer isn't code-signed yet, so Windows may warn that the publisher is unknown. The
[user guide](./docs/user-guide.md) has the install steps for each Linux system, and the
[code signing policy](./docs/CODE-SIGNING.md) shows how to check a download.

## What it is

PDFoctopus is a free, open-source, all-in-one PDF tool for everyday work. It runs as a
desktop app (Windows and Linux) and in the web browser.

It edits, signs, fills, locks, compresses, creates and converts PDFs, all in one place and
without breaking the original layout.

## Why

Most free PDF tools either damage your document (fonts move, layouts shift, quality drops) or
upload your files to someone else's server. The tools that get it right are expensive
subscriptions. PDFoctopus aims to fix that.

## What it promises

1. **Your layout stays intact.** Wherever possible, changes are added on top of the original
   file instead of rebuilding it, and you're asked before a file is ever rebuilt.
2. **Your files stay with you.** Work happens on your own computer or in your own browser.
3. **Everything in one place.** No more jumping between five different websites.
4. **Free and open source.** Forever.

## The eight arms

| Arm             | What it does                                                                        |
| --------------- | ----------------------------------------------------------------------------------- |
| ✏️ **Edit**     | Change existing text, add text, images, shapes, highlights, comments and redactions |
| ✍️ **Sign**     | Draw, type or upload a signature, or sign with a digital certificate                |
| 📝 **Forms**    | Fill in, create and flatten PDF forms                                               |
| 🔒 **Password** | Add or remove passwords and set what others are allowed to do                       |
| 🗜️ **Compress** | Make files smaller while keeping them readable                                      |
| 🔄 **Convert**  | Turn PDFs into images, web pages, text or Word documents                            |
| 📄 **Create**   | Make PDFs from scratch, from images, web pages, text or Office files                |
| 📚 **Merge**    | Combine, split, reorder, rotate and extract pages                                   |

## What it's been tested on

- **Every change** runs the automated tests, including browser tests of the web app.
- **Windows 11:** installing, updating from 0.1.0 to 0.1.1 inside the app, and opening, rotating,
  saving and exporting to Word. Editing, signing, redacting, compressing and passwords were tried by
  hand before 0.1.0.
- **Linux:** the 0.1.1 packages were installed over 0.1.0 and checked on Ubuntu 24.04, Debian 13,
  Fedora 45 and openSUSE Tumbleweed, running under WSL on Windows. For 0.1.2, closing the app and the
  AppImage's Save window were checked there too.

Not tested yet: full GNOME and KDE desktops, and Word, Excel and PowerPoint files on a PC with
Office. The Linux app could crash while closing, after the file was saved. 0.1.2 fixed the cause we
could reproduce; a rarer one, inside WebKit, may remain
([#99](https://github.com/AndersonDesign1/pdfoctopus/issues/99)). [TESTING.md](./TESTING.md) has the full list. If something
breaks for you, please [open an issue](https://github.com/AndersonDesign1/pdfoctopus/issues).

## Who it's for

People who work with PDFs every day (contracts, invoices, forms, reports) and want one
dependable tool that respects their documents and their privacy.

## Using it

- [User guide and FAQ](./docs/user-guide.md): opening, page tools, signing, annotating,
  forms, keyboard shortcuts, offline use and the desktop app.
- [Privacy](./docs/PRIVACY.md): what stays on your device, and the few things that use the
  network, and when.
- [Terms](./docs/TERMS.md): the short terms for using the site, the apps and the conversion server.
- [Code signing policy](./docs/CODE-SIGNING.md): who builds and approves releases, and how to
  check a download.
- [Command line and MCP server](./packages/cli/README.md): run PDFoctopus's engine from a
  terminal, a script or an AI agent, all on your own computer.

## Contributing

PDFoctopus is in its early days. Contributions are welcome. Please read
[CONTRIBUTING.md](./CONTRIBUTING.md) first.

## Licence

[AGPL-3.0-or-later](./LICENSE)

Notable third-party parts of the app, under their own licences (the full list of
dependencies is in each `package.json`):

- [MuPDF](https://mupdf.com) (`mupdf` on npm), the PDF engine: AGPL-3.0-or-later
- The handwriting fonts for typed signatures, from [Fontsource](https://fontsource.org):
  Dancing Script, Great Vibes and Caveat, under the
  [SIL Open Font License 1.1](https://openfontlicense.org)
