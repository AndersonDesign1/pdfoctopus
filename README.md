# PDFoctopus

> Eight arms. Every PDF job.

**Status: early release.** Use it in your browser at [pdfoctopus.app](https://pdfoctopus.app), or
get the Windows or Linux app from [Releases](https://github.com/AndersonDesign1/pdfoctopus/releases).
Keep a copy of important files. See [PHASES.md](./PHASES.md) to follow progress.

---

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
