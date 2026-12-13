// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Where the CJK fallback font is: the font MuPDF draws Chinese, Japanese and Korean text with
// when a PDF doesn't embed its own. MuPDF's npm build carries it inside the .wasm (a third of
// the file); this build has it as a file of its own, read only when a PDF needs it (see
// packages/core/src/cjkFallback.ts). Written like MuPDF.js finds its .wasm, so bundlers copy
// the file with the app and Node finds it on disk.

export const cjkFontUrl = new URL("built/DroidSansFallback.ttf", import.meta.url).href;
