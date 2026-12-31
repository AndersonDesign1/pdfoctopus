<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# MuPDF.js, built for PDFoctopus

The PDF engine, built from [MuPDF](https://mupdf.com)'s source release with MuPDF's own
WebAssembly build (`platform/wasm`), keeping only what PDFoctopus uses. It's the same MuPDF.js,
with the same API as the `mupdf` package on npm, and is imported the same way
(`import * as mupdf from "mupdf"`). The files in `built/` are what the app ships; `build.sh` makes
them.

## What's different from the npm package

|                                 | npm `mupdf` 1.28.1                                                | This build                                                       |
| ------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------- |
| CJK fallback font               | Inside the `.wasm` (3.5 MB)                                       | `built/DroidSansFallback.ttf`, read only for a PDF that needs it |
| Documents it opens              | PDF, HTML, CBZ, pictures, FB2, MOBI, EPUB, Office, text, Markdown | PDF and HTML                                                     |
| Word and OpenDocument writer    | No                                                                | Yes (for PDF to Word)                                            |
| Function names (`name` section) | Yes                                                               | No                                                               |

**Fixes to MuPDF** are in `patches/`, which `build.sh` applies:

- `structure-tree.patch`: when a tagged PDF's structure tree is damaged, MuPDF repairs it while
  drawing. If the repair failed, it freed the same memory twice, and the engine crashed later; and
  elements that are each other's parents made it loop for ever. Found by fuzzing (issue 98).
- `mark-chains.patch`: rewriting a file leaves out the objects nothing refers to. MuPDF found the
  others by calling itself for every reference, so a long chain of objects, such as thousands of
  bookmarks on one level, overflowed the stack. It now keeps a list of what's still to be looked at
  (issues 98 and 121).

Everything else is as in MuPDF's build: no JavaScript in PDFs, Brotli, XPS, SVG documents,
hyphenation, OCR or barcodes, and the Base 14 fonts built in.

**The CJK fallback font** is what MuPDF draws Chinese, Japanese and Korean text with when a PDF
doesn't embed its own font, and what the app writes CJK text with. `cjk-font.js` says where the
file is (bundlers copy it with the app, like the `.wasm`), and
`packages/core/src/cjkFallback.ts` gives it to MuPDF the first time it asks for one. Most PDFs
never need it, so most people never download it.

## Rebuilding

After changing `build.sh`, or to update MuPDF:

```bash
git clone https://github.com/emscripten-core/emsdk ~/emsdk
```

```bash
EMSDK=~/emsdk bash packages/mupdf/build.sh
```

It downloads MuPDF's source release, checks its SHA-256, builds it with the Emscripten version
MuPDF uses, and replaces `built/` (with `SHA256SUMS`). Commit `built/`. The build is
reproducible, and CI's `mupdf` job rebuilds it whenever this folder changes and fails if the
result isn't what's committed.

To update MuPDF: drop the patches the new version no longer needs, change `MUPDF_VERSION` and `MUPDF_SHA256`, and the Emscripten, TypeScript
and Terser versions to the ones in the new release's `platform/wasm/tools/build.sh` and
`package.json`. Then rebuild and run `bun run check` and the browser tests. MuPDF isn't on
Dependabot's list any more, so check for new releases by hand.

Don't use MuPDF 1.28.6: it changed how incremental saves treat objects in the open document,
so saving while an annotation is undone destroyed it, and repeated saves broke the file (see
"survives saving while an annotation is undone" in `packages/core/src/annotations.test.ts` and
`save.test.ts`). Later versions must pass those tests.

## Licence

MuPDF is © Artifex Software, under the GNU AGPL v3 or later (`built/COPYING`), as PDFoctopus
is. DroidSansFallback is © The Android Open Source Project, under the Apache License 2.0
(`built/DroidSansFallback-NOTICE`), and comes with MuPDF's source.
