// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Helpers for the tests of editing text: opening files (closed after each test), finding a line
// and editing it.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as mupdf from "mupdf";
import { afterEach } from "vitest";
import type { TextEditResult } from "./engine";
import { PdfEngine } from "./engine";
import type { TextLineInfo } from "./textMatch";

export const fixtures = join(import.meta.dirname, "..", "..", "..", "fixtures");
export const fixture = (name: string) => new Uint8Array(readFileSync(join(fixtures, name)));

const opened: PdfEngine[] = [];
afterEach(() => {
  for (const engine of opened.splice(0)) {
    engine.close();
  }
});

export function open(bytes: Uint8Array, password?: string): PdfEngine {
  const engine = new PdfEngine();
  opened.push(engine);
  const result = engine.open(bytes);
  if (result.needsPassword) {
    engine.authenticate(password ?? "");
  }
  return engine;
}

export function lineWith(engine: PdfEngine, text: string, page = 0): TextLineInfo {
  const line = engine.listTextLines(page).lines.find((l) => l.text === text);
  if (!line) {
    throw new Error(`No line "${text}"`);
  }
  return line;
}

export function edit(engine: PdfEngine, from: string, to: string, page = 0): TextEditResult {
  const line = lineWith(engine, from, page);
  return engine.editTextLine(page, line.id, line.text, to);
}

/** The page's decoded content streams, joined. */
export function contentBytes(bytes: Uint8Array, page = 0): string {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf");
  try {
    const pdf = doc.asPDF() as mupdf.PDFDocument;
    const contents = pdf.findPage(page).get("Contents");
    const streams = contents.isArray()
      ? Array.from({ length: contents.length }, (_, i) => contents.get(i))
      : [contents];
    return streams.map((s) => s.readStream().asString()).join("\n");
  } finally {
    doc.destroy();
  }
}
