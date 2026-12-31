// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The CJK fallback font, given to MuPDF only when it needs one: for Chinese, Japanese or
// Korean text in a PDF that doesn't embed its font, and for CJK text the app writes itself.
// Our MuPDF build (packages/mupdf) leaves the font out of its .wasm, where it was a third of the
// download, and asks for it through MuPDF.js's font callback instead. The callback is
// synchronous, so the file is read synchronously: from disk in Node, and in the browser with a
// synchronous request, which workers may make (the engine runs in one). It's read once, and the
// browser keeps it like the app's other files (the service worker caches it once it's used).
// If it can't be read (offline before it was ever used), MuPDF draws that text as boxes, as it
// would for any font it doesn't have.
//
// Imported for its side effect by engine/engine.ts and create.ts (which the worker loads on its own).

import * as mupdf from "mupdf";
import { cjkFontUrl } from "mupdf/cjk-font";

/** What MuPDF passes as the script when it wants a CJK font (platform/wasm/lib/mupdf.c). */
const CJK_SCRIPTS = new Set(["SC", "TC", "JP", "KR"]);

let font: mupdf.Font | null | undefined;
let reads = 0;

/** How many times the font file was read: once at most, unless reading it failed. */
export function cjkFontReads(): number {
  return reads;
}

function readFont(url: string): Uint8Array | null {
  reads++;
  if (url.startsWith("file:")) {
    const fs = (
      globalThis as {
        process?: { getBuiltinModule?(id: "node:fs"): typeof import("node:fs") };
      }
    ).process?.getBuiltinModule?.("node:fs");
    return fs ? new Uint8Array(fs.readFileSync(new URL(url))) : null;
  }
  if (typeof XMLHttpRequest === "undefined") {
    return null;
  }
  const request = new XMLHttpRequest();
  request.open("GET", url, false);
  // Bytes as text, one character per byte: the only way a synchronous request can return
  // binary data outside a worker too.
  request.overrideMimeType("text/plain; charset=x-user-defined");
  request.send();
  if (request.status !== 200 && !(request.status === 0 && request.responseText)) {
    return null;
  }
  const text = request.responseText;
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    bytes[i] = text.charCodeAt(i) & 0xff;
  }
  return bytes;
}

function cjkFont(): mupdf.Font | null {
  if (font !== undefined) {
    return font;
  }
  try {
    const bytes = readFont(cjkFontUrl);
    // Kept for as long as the engine runs: MuPDF holds on to the fonts it's given.
    font = bytes ? new mupdf.Font("DroidSansFallback", bytes) : null;
  } catch {
    font = null;
  }
  // Not found (offline, say): asked again next time, so the text shows once it can be read.
  const found = font;
  if (!found) {
    font = undefined;
  }
  return found;
}

mupdf.installLoadFontFunction((_name, script) => (CJK_SCRIPTS.has(script) ? cjkFont() : null));
