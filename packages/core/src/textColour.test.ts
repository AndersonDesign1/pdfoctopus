// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Text edits on made-up pages with colour and size to them: coloured backgrounds, huge pages,
// and (below) lines whose glyphs are drawn in different colours.

import * as mupdf from "mupdf";
import { afterEach, describe, expect, it } from "vitest";
import { PdfEngine } from "./engine";

const opened: PdfEngine[] = [];
afterEach(() => {
  for (const engine of opened.splice(0)) engine.close();
});

/** A page of the given size with Helvetica as F1 and the given content. */
export function makePdf(content: string, size = 400): Uint8Array {
  const pdf = new mupdf.PDFDocument();
  try {
    const helv = pdf.newDictionary();
    helv.put("Type", pdf.newName("Font"));
    helv.put("Subtype", pdf.newName("Type1"));
    helv.put("BaseFont", pdf.newName("Helvetica"));
    helv.put("Encoding", pdf.newName("WinAnsiEncoding"));
    const fonts = pdf.newDictionary();
    fonts.put("F1", helv);
    const resources = pdf.newDictionary();
    resources.put("Font", fonts);
    const page = pdf.addPage([0, 0, size, size], 0, resources, content);
    pdf.insertPage(-1, page);
    return pdf.saveToBuffer("").asUint8Array().slice();
  } finally {
    pdf.destroy();
  }
}

export function open(bytes: Uint8Array): PdfEngine {
  const engine = new PdfEngine();
  opened.push(engine);
  engine.open(bytes);
  return engine;
}

describe("verifying edits of coloured text and big pages", () => {
  it("keeps an edit of red text on a black background", () => {
    // The darkest channel is 0 everywhere here (red on black); only the red channel shows ink.
    const engine = open(
      makePdf("0 g 0 0 400 400 re f 1 0 0 rg BT /F1 24 Tf 40 300 Td (Hello world) Tj ET"),
    );
    const line = engine.listTextLines(0).lines.find((l) => l.text === "Hello world");
    if (!line) throw new Error("no line");
    engine.editTextLine(0, line.id, line.text, "Hello there");
    expect(engine.listTextLines(0).lines.some((l) => l.text === "Hello there")).toBe(true);
  });

  it("edits a page far too big to draw at a pixel a point", () => {
    // 14400 pt square is 207 million pixels at scale 1 (over 600 MB, twice per edit).
    const engine = open(makePdf("0 g BT /F1 200 Tf 1000 7000 Td (Big page) Tj ET", 14400));
    const line = engine.listTextLines(0).lines.find((l) => l.text === "Big page");
    if (!line) throw new Error("no line");
    engine.editTextLine(0, line.id, line.text, "Big pages");
    expect(engine.listTextLines(0).lines.some((l) => l.text === "Big pages")).toBe(true);
    engine.undo();
    expect(engine.listTextLines(0).lines.some((l) => l.text === "Big page")).toBe(true);
  }, 60_000);
});
