// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Every text edit is checked before it's kept (textVerify.ts). Each check is made to fail on
// purpose, by changing the page right after the edit is made (the engine's `textEditTamper`),
// and the edit must then be undone inside the engine: the page and the history as they were.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as mupdf from "mupdf";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PdfEngine } from "./engine";
import { EDIT_REFUSED_PREFIX } from "./textLimits";

const invoice = new Uint8Array(
  readFileSync(join(import.meta.dirname, "..", "..", "..", "fixtures", "generated", "invoice.pdf")),
);

const opened: PdfEngine[] = [];
afterEach(() => {
  for (const engine of opened.splice(0)) {
    engine.close();
  }
});

function open(): PdfEngine {
  const engine = new PdfEngine();
  opened.push(engine);
  engine.open(invoice.slice());
  return engine;
}

/** The page's content streams, decoded and joined. */
function content(engine: PdfEngine): string {
  // biome-ignore lint/suspicious/noExplicitAny: the engine's open document, for reading.
  const pdf = (engine as any).ctx.requirePdf() as mupdf.PDFDocument;
  const contents = pdf.findPage(0).get("Contents");
  const streams = contents.isArray()
    ? Array.from({ length: contents.length }, (_, i) => contents.get(i))
    : [contents];
  return streams.map((st) => (st.isStream() ? st.readStream().asString() : "")).join("\n");
}

/** Add a stream of drawing operators after the page's content. */
function drawMore(pdf: mupdf.PDFDocument, index: number, operators: string, before = false) {
  const page = pdf.findPage(index);
  const old = page.get("Contents");
  const extra = pdf.addStream(operators, pdf.newDictionary());
  const list = pdf.newArray();
  const existing = old.isArray() ? Array.from({ length: old.length }, (_, i) => old.get(i)) : [old];
  for (const part of before ? [extra, ...existing] : [...existing, extra]) {
    list.push(part);
  }
  page.put("Contents", list);
}

/** Draw the text the edit wrote (a hex-string TJ) in render mode 3, so it shows nothing. */
function hideRewrittenText(pdf: mupdf.PDFDocument, index: number) {
  const contents = pdf.findPage(index).get("Contents");
  const parts = contents.isArray()
    ? Array.from({ length: contents.length }, (_, i) => contents.get(i))
    : [contents];
  for (const part of parts) {
    const text = part.readStream().asString();
    part.writeStream(text.replace(/\[<[0-9A-Fa-f]+>\]\s*TJ/g, (op) => `3 Tr ${op} 0 Tr`));
  }
}

/**
 * Draw only the first glyph of the text the edit wrote (a hex-string TJ) in render mode 3, by
 * splitting the TJ in two, so the other letters of the edit show.
 */
function hideFirstRewrittenGlyph(pdf: mupdf.PDFDocument, index: number) {
  const contents = pdf.findPage(index).get("Contents");
  const parts = contents.isArray()
    ? Array.from({ length: contents.length }, (_, i) => contents.get(i))
    : [contents];
  for (const part of parts) {
    const text = part.readStream().asString();
    part.writeStream(
      text.replace(
        /\[<([0-9A-Fa-f]{2})([0-9A-Fa-f]+)>\]\s*TJ/g,
        (_, first, rest) => `3 Tr [<${first}>] TJ 0 Tr [<${rest}>] TJ`,
      ),
    );
  }
}

/** Make the edit fail the check, and prove nothing was kept. */
function refused(
  tamper: (pdf: mupdf.PDFDocument, index: number, original: mupdf.PDFObject) => void,
  message: RegExp,
) {
  const engine = open();
  const line = engine.listTextLines(0).lines.find((l) => l.text === "Northwind Paper Co.");
  if (!line) {
    throw new Error("no line");
  }
  const lines = engine.listTextLines(0).lines;
  const streams = content(engine);
  const history = engine.history();
  const pixels = engine.renderPage(0, 1).pixels;
  // biome-ignore lint/suspicious/noExplicitAny: the engine's open document, for reading.
  const original = ((engine as any).ctx.requirePdf() as mupdf.PDFDocument)
    .findPage(0)
    .get("Contents");
  engine.textEditTamper = (pdf, index) => tamper(pdf, index, original);
  let thrown: Error | null = null;
  try {
    engine.editTextLine(0, line.id, line.text, "Northwind Paper Ltd.");
  } catch (err) {
    thrown = err as Error;
  }
  engine.textEditTamper = undefined;
  expect(thrown?.message).toMatch(message);
  expect(thrown?.message.startsWith(EDIT_REFUSED_PREFIX)).toBe(true);
  // As it was: content, listed text, pixels and history.
  expect(content(engine)).toBe(streams);
  expect(engine.listTextLines(0).lines).toEqual(lines);
  expect(Buffer.from(engine.renderPage(0, 1).pixels).equals(Buffer.from(pixels))).toBe(true);
  expect(engine.history()).toEqual(history);
  expect(history.canUndo).toBe(false);
  expect(engine.undo()).toBeNull();
  // And the same edit made normally afterwards is kept and can be undone and redone.
  const done = engine.editTextLine(0, line.id, line.text, "Northwind Paper Ltd.");
  expect(done.history.undoLabel).toBe("Edit text");
  engine.undo();
  expect(content(engine)).toBe(streams);
  engine.redo();
  expect(engine.listTextLines(0).lines.some((l) => l.text === "Northwind Paper Ltd.")).toBe(true);
}

describe("verifying a text edit", () => {
  it("keeps an edit that passes every check", () => {
    const engine = open();
    const line = engine.listTextLines(0).lines.find((l) => l.text === "Northwind Paper Co.");
    if (!line) {
      throw new Error("no line");
    }
    const result = engine.editTextLine(0, line.id, line.text, "Northwind Paper Ltd.");
    expect(result.history.canUndo).toBe(true);
  });

  it("refuses an edit that changes another part of the page, and puts the page back", () => {
    refused(
      (pdf, index) => drawMore(pdf, index, "q 0 g 400 300 40 40 re f Q", true),
      /would have changed other parts of the page/,
    );
  });

  it("refuses an edit that moves other text, and puts the page back", () => {
    // A shift of the whole page content: every character outside the edit is somewhere else.
    refused(
      (pdf, index) => drawMore(pdf, index, "q 1 0 0 1 3 0 cm", true),
      /would have changed other parts of the page/,
    );
  });

  it("refuses an edit whose characters aren't drawn, and says which", () => {
    // Text drawn invisibly (render mode 3) is what a glyph the font draws blank looks like.
    refused((pdf, index) => drawMore(pdf, index, "3 Tr", true), /wouldn't look right.*N/);
  });

  it("refuses an edit that doesn't show what was typed", () => {
    // The page's old content put back under the new: it reads as it did, not as typed.
    refused(
      (pdf, index, original) => pdf.findPage(index).put("Contents", original),
      /wouldn't show what you typed/,
    );
  });
});

describe("verifying a text edit: more cases", () => {
  it("refuses a shortened line when the old line is left in place", () => {
    const engine = open();
    const line = engine.listTextLines(0).lines.find((l) => l.text === "Northwind Paper Co.");
    if (!line) {
      throw new Error("no line");
    }
    // biome-ignore lint/suspicious/noExplicitAny: the engine's open document, for reading.
    const original = ((engine as any).ctx.requirePdf() as mupdf.PDFDocument)
      .findPage(0)
      .get("Contents");
    const streams = content(engine);
    engine.textEditTamper = (pdf, index) => pdf.findPage(index).put("Contents", original);
    expect(() => engine.editTextLine(0, line.id, line.text, "Northwind")).toThrow(
      /wouldn't show what you typed/,
    );
    // Deleting a line outright, with the old one still there, is refused the same way.
    expect(() => engine.editTextLine(0, line.id, line.text, "")).toThrow(
      /wouldn't show what you typed/,
    );
    engine.textEditTamper = undefined;
    expect(content(engine)).toBe(streams);
    // Shortening and deleting normally still work.
    engine.editTextLine(0, line.id, line.text, "Northwind");
    expect(engine.listTextLines(0).lines.some((l) => l.text === "Northwind")).toBe(true);
    engine.undo();
    engine.editTextLine(0, line.id, line.text, "");
    expect(engine.listTextLines(0).lines.some((l) => l.text === "Northwind Paper Co.")).toBe(false);
  });
});

describe("verifying a text edit: a check that throws", () => {
  /** An open engine, its line, and a count of the objects deleted when an edit is dropped. */
  function setup() {
    const engine = open();
    const line = engine.listTextLines(0).lines.find((l) => l.text === "Northwind Paper Co.");
    if (!line) {
      throw new Error("no line");
    }
    // biome-ignore lint/suspicious/noExplicitAny: the engine's open document, for reading.
    const pdf = (engine as any).ctx.requirePdf() as mupdf.PDFDocument;
    const deleted = vi.spyOn(pdf, "deleteObject");
    return { engine, line, pdf, deleted, streams: content(engine) };
  }

  it("puts the page back and deletes what it made when the test hook throws", () => {
    const { engine, line, deleted, streams } = setup();
    engine.textEditTamper = () => {
      throw new Error("hook failed");
    };
    expect(() => engine.editTextLine(0, line.id, line.text, "Northwind Paper Ltd.")).toThrow(
      /hook failed/,
    );
    engine.textEditTamper = undefined;
    expect(content(engine)).toBe(streams);
    expect(deleted).toHaveBeenCalled();
    expect(engine.history().canUndo).toBe(false);
  });

  it("deletes what it made when the page can't be rendered before the edit", () => {
    const { engine, line, pdf, deleted, streams } = setup();
    const load = pdf.loadPage.bind(pdf);
    let failed = false;
    pdf.loadPage = (index: number) => {
      if (!failed) {
        failed = true;
        throw new Error("render failed");
      }
      return load(index);
    };
    expect(() => engine.editTextLine(0, line.id, line.text, "Northwind Paper Ltd.")).toThrow(
      /render failed/,
    );
    expect(deleted).toHaveBeenCalled();
    expect(content(engine)).toBe(streams);
    expect(engine.history().canUndo).toBe(false);
  });
});

/** A 400 pt page with Helvetica as F1 and the given content. */
function makePage(content: string): Uint8Array {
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
    pdf.insertPage(-1, pdf.addPage([0, 0, 400, 400], 0, resources, content));
    return pdf.saveToBuffer("").asUint8Array().slice();
  } finally {
    pdf.destroy();
  }
}

function openPage(content: string): PdfEngine {
  const engine = new PdfEngine();
  opened.push(engine);
  engine.open(makePage(content));
  return engine;
}

function lineOf(engine: PdfEngine, text: string) {
  const line = engine.listTextLines(0).lines.find((l) => l.text === text);
  if (!line) {
    throw new Error(`no line ${text}`);
  }
  return line;
}

describe("verifying a text edit: glyphs on a busy background", () => {
  // Black and white squares of 8 pt under the text, which is red.
  const squares = Array.from({ length: 50 * 50 }, (_, k) => [k % 50, Math.floor(k / 50)])
    .filter(([x, y]) => ((x as number) + (y as number)) % 2 === 0)
    .map(([x, y]) => `${(x as number) * 8} ${(y as number) * 8} 8 8 re`)
    .join(" ");
  const page = `0 g ${squares} f 1 0 0 rg BT /F1 24 Tf 40 300 Td (Hello) Tj ET`;

  it("refuses added text drawn invisibly, though the background varies under it", () => {
    const engine = openPage(page);
    const line = lineOf(engine, "Hello");
    const streams = content(engine);
    // The new letters are in the font and in place, but nothing is drawn for them.
    engine.textEditTamper = (pdf, index) => drawMore(pdf, index, "3 Tr", true);
    expect(() => engine.editTextLine(0, line.id, line.text, "Hello there")).toThrow(
      /wouldn't look right/,
    );
    engine.textEditTamper = undefined;
    expect(content(engine)).toBe(streams);
    expect(engine.history().canUndo).toBe(false);
  });

  it("refuses a replacement drawn invisibly over the old text, on the same background", () => {
    const engine = openPage(page);
    const line = lineOf(engine, "Hello");
    const streams = content(engine);
    // Only the rewritten text is hidden, and every new letter sits where old ones were, so
    // nothing outside the old text changes: the new letters' own ink is what must be missing,
    // the a and also the letters rewritten in place.
    engine.textEditTamper = (pdf, index) => hideRewrittenText(pdf, index);
    expect(() => engine.editTextLine(0, line.id, line.text, "Hallo")).toThrow(
      /“a”.*wouldn't show on the page/,
    );
    engine.textEditTamper = undefined;
    expect(content(engine)).toBe(streams);
    expect(engine.history().canUndo).toBe(false);
  });

  it("refuses a rewritten letter drawn invisibly where the same letter was, beside a visible one", () => {
    const engine = openPage(page);
    const line = lineOf(engine, "Hello");
    const streams = content(engine);
    // Hello to Hallo: the H is rewritten in place (same letter, same position) and hidden,
    // the new a is drawn. Only the H's own ink is missing.
    engine.textEditTamper = (pdf, index) => hideFirstRewrittenGlyph(pdf, index);
    expect(() => engine.editTextLine(0, line.id, line.text, "Hallo")).toThrow(
      /“H” wouldn't show on the page/,
    );
    engine.textEditTamper = undefined;
    expect(content(engine)).toBe(streams);
    expect(engine.history().canUndo).toBe(false);
  });

  it("keeps a replacement drawn over the old text, on the same background", () => {
    const engine = openPage(page);
    const line = lineOf(engine, "Hello");
    engine.editTextLine(0, line.id, line.text, "Hallo");
    expect(engine.listTextLines(0).lines.some((l) => l.text === "Hallo")).toBe(true);
    engine.undo();
    expect(engine.listTextLines(0).lines.some((l) => l.text === "Hello")).toBe(true);
  });

  it("keeps the same edit when the new letters are drawn", () => {
    const engine = openPage(page);
    const line = lineOf(engine, "Hello");
    engine.editTextLine(0, line.id, line.text, "Hello there");
    expect(engine.listTextLines(0).lines.some((l) => l.text === "Hello there")).toBe(true);
  });
});

describe("verifying a text edit: exactly what was typed", () => {
  const page = "0 g BT /F1 24 Tf 40 300 Td (Hello world) Tj ET";
  // "Hi" is 22.66 pt wide at 24 pt: an "x" right after it reads as "Hix".
  const extra = "0 g BT /F1 24 Tf 62.7 300 Td (x) Tj ET";

  it("refuses an edit that reads back as the text typed plus more", () => {
    const engine = openPage(page);
    const line = lineOf(engine, "Hello world");
    const streams = content(engine);
    engine.textEditTamper = (pdf, index) => drawMore(pdf, index, extra);
    expect(() => engine.editTextLine(0, line.id, line.text, "Hi")).toThrow(
      /wouldn't show what you typed/,
    );
    engine.textEditTamper = undefined;
    expect(content(engine)).toBe(streams);
    expect(engine.history().canUndo).toBe(false);
    // Without the extra letter, "Hi" is kept.
    engine.editTextLine(0, line.id, line.text, "Hi");
    expect(engine.listTextLines(0).lines.some((l) => l.text === "Hi")).toBe(true);
  });

  it("keeps an edit beside a hint the page lists in the same line or apart from it", () => {
    // A label, then grey text further along the row: split into pieces or joined, the label
    // is read as typed and the hint is left out of the comparison.
    for (const gap of [60, 14]) {
      const engine = openPage(
        `0 g BT /F1 12 Tf 40 300 Td (Label) Tj ET 0.5 g BT /F1 12 Tf ${40 + gap + 24} 300 Td (hint) Tj ET`,
      );
      const line = engine.listTextLines(0).lines.find((l) => l.text.startsWith("Label"));
      if (!line) {
        throw new Error("no line");
      }
      engine.editTextLine(0, line.id, line.text, line.text.replace("Label", "Lab"));
      expect(engine.listTextLines(0).lines.some((l) => l.text.includes("hint"))).toBe(true);
    }
  });
});
