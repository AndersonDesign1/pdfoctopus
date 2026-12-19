// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Every text edit is checked before it's kept (textVerify.ts). Each check is made to fail on
// purpose, by changing the page right after the edit is made (the engine's `textEditTamper`),
// and the edit must then be undone inside the engine: the page and the history as they were.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type * as mupdf from "mupdf";
import { afterEach, describe, expect, it } from "vitest";
import { PdfEngine } from "./engine";
import { EDIT_REFUSED_PREFIX } from "./textLimits";

const invoice = new Uint8Array(
  readFileSync(join(import.meta.dirname, "..", "..", "..", "fixtures", "generated", "invoice.pdf")),
);

const opened: PdfEngine[] = [];
afterEach(() => {
  for (const engine of opened.splice(0)) engine.close();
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
  const pdf = (engine as any).requirePdf() as mupdf.PDFDocument;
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
  for (const part of before ? [extra, ...existing] : [...existing, extra]) list.push(part);
  page.put("Contents", list);
}

/** Make the edit fail the check, and prove nothing was kept. */
function refused(
  tamper: (pdf: mupdf.PDFDocument, index: number, original: mupdf.PDFObject) => void,
  message: RegExp,
) {
  const engine = open();
  const line = engine.listTextLines(0).lines.find((l) => l.text === "Northwind Paper Co.");
  if (!line) throw new Error("no line");
  const lines = engine.listTextLines(0).lines;
  const streams = content(engine);
  const history = engine.history();
  const pixels = engine.renderPage(0, 1).pixels;
  // biome-ignore lint/suspicious/noExplicitAny: the engine's open document, for reading.
  const original = ((engine as any).requirePdf() as mupdf.PDFDocument).findPage(0).get("Contents");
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
    if (!line) throw new Error("no line");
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
    if (!line) throw new Error("no line");
    // biome-ignore lint/suspicious/noExplicitAny: the engine's open document, for reading.
    const original = ((engine as any).requirePdf() as mupdf.PDFDocument)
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
