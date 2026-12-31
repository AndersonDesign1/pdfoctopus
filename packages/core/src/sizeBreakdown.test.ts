// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The size breakdown: its parts always add up to the file's size, pictures and fonts land in
// their own parts, and old saved versions are counted as such.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as mupdf from "mupdf";
import { afterEach, describe, expect, it } from "vitest";
import { PdfEngine } from "./engine";
import type { SizeBreakdown } from "./sizeBreakdown";
import { scanObjects, sizeBreakdown } from "./sizeBreakdown";

const opened: PdfEngine[] = [];
afterEach(() => {
  for (const engine of opened.splice(0)) {
    engine.close();
  }
});
function open(bytes: Uint8Array): PdfEngine {
  const engine = new PdfEngine();
  opened.push(engine);
  engine.open(bytes);
  return engine;
}

/** What the app does: the engine makes the bytes, and something else measures them. */
function measure(engine: PdfEngine): SizeBreakdown {
  const { bytes, password } = engine.sizeSource();
  return sizeBreakdown(bytes, password);
}

const fixtures = join(import.meta.dirname, "..", "..", "..", "fixtures");

function sumOf(b: SizeBreakdown): number {
  return b.images + b.fonts + b.content + b.forms + b.other + b.superseded + b.overhead;
}

/** A page with a noisy picture, an embedded-looking font and some text. */
function sample(): Uint8Array {
  const pdf = new mupdf.PDFDocument();
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 300, 300], false);
  const px = pix.getPixels();
  let seed = 7;
  for (let i = 0; i < px.length; i++) {
    seed = (seed * 1_103_515_245 + 12_345) & 0x7f_ff_ff_ff;
    px[i] = (seed >> 16) & 255;
  }
  const resources = pdf.newDictionary();
  const xobjects = pdf.newDictionary();
  resources.put("XObject", xobjects);
  xobjects.put("Photo", pdf.addImage(new mupdf.Image(pix)));
  const fonts = pdf.newDictionary();
  fonts.put("F1", pdf.addSimpleFont(new mupdf.Font("Helvetica")));
  resources.put("Font", fonts);
  const content = "q 300 0 0 300 50 400 cm /Photo Do Q BT /F1 12 Tf 72 72 Td (Hello) Tj ET";
  pdf.insertPage(-1, pdf.addPage([0, 0, 612, 792], 0, resources, content));
  return pdf.saveToBuffer("").asUint8Array().slice();
}

describe("sizeBreakdown", () => {
  it("adds up to the file size, with the picture counted as pictures", () => {
    for (const options of ["", "compress", "garbage,compress,objstms"]) {
      const doc = mupdf.Document.openDocument(sample(), "application/pdf");
      const bytes = (doc.asPDF() as mupdf.PDFDocument).saveToBuffer(options).asUint8Array().slice();
      const b = sizeBreakdown(bytes);
      expect(b.total).toBe(bytes.length);
      expect(sumOf(b)).toBe(b.total);
      expect(b.overhead).toBeGreaterThanOrEqual(0);
      expect(b.updates).toBe(0);
      expect(b.superseded).toBe(0);
      // 300x300 RGB noise: the picture is nearly all of the file (270 KB raw, less compressed).
      if (options === "") {
        expect(b.images).toBeGreaterThan(260_000);
      }
      expect(b.images).toBeGreaterThan(b.content);
    }
  });

  it("adds up for every kind of fixture", () => {
    const names = [
      "public-domain/opm-form-sf86.pdf",
      "public-domain/irs-form-1040.pdf",
      "generated/invoice.pdf",
      "generated/annotated-contract.pdf",
      "generated/incremental-updates.pdf",
      "generated/scanned-invoice.pdf",
      "generated/signed-then-annotated.pdf",
      "generated/report-500-pages.pdf",
    ];
    let checked = 0;
    for (const name of names) {
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(readFileSync(join(fixtures, name)));
      } catch {
        continue;
      }
      const b = sizeBreakdown(bytes);
      expect(sumOf(b), name).toBe(b.total);
      expect(b.overhead, name).toBeGreaterThanOrEqual(0);
      checked++;
    }
    expect(checked).toBe(names.length);
  });

  it("counts form fields and annotations as forms, and fonts as fonts", () => {
    const engine = open(sample());
    engine.addAnnotation({
      kind: "rectangle",
      page: 0,
      rect: [72, 100, 200, 140],
      color: [1, 0, 0],
      width: 2,
    });
    const b = measure(engine);
    expect(sumOf(b)).toBe(b.total);
    expect(b.forms).toBeGreaterThan(0);
    expect(b.updates).toBe(1);
  });

  it("finds earlier versions that a later update replaced", () => {
    const engine = open(sample());
    const first = engine.save();
    // Reopen the saved file and change a page, which adds an update with the page replaced.
    const again = open(first);
    again.rotatePages([0], 90);
    const updated = again.save();
    expect(updated.length).toBeGreaterThan(first.length);
    const b = sizeBreakdown(updated);
    expect(sumOf(b)).toBe(b.total);
    expect(b.updates).toBe(1);
    expect(b.superseded).toBeGreaterThan(0);
    // Only the page dictionary was replaced: a few hundred bytes, not the picture.
    expect(b.superseded).toBeLessThan(2000);
    expect(b.images).toBeGreaterThan(200_000);
  });

  it("skips object-like text inside streams, and stays fast on a file full of it", () => {
    // A 4.5 MB uncompressed stream that is nothing but "1 0 obj" lines (as an attached text file
    // might be), in a file that has an update. Taking each for an object and searching on for
    // its "endobj" would be quadratic.
    const pdf = new mupdf.PDFDocument();
    const junk = new TextEncoder().encode("\n1 0 obj\n".repeat(500_000));
    const dict = pdf.newDictionary();
    dict.put("Type", pdf.newName("EmbeddedFile"));
    const stream = pdf.addStream(junk, dict);
    const page = pdf.addPage([0, 0, 612, 792], 0, pdf.newDictionary(), "");
    page.put("Junk", stream);
    pdf.insertPage(-1, page);
    const first = pdf.saveToBuffer("").asUint8Array().slice();
    const again = open(first);
    again.rotatePages([0], 90);
    const updated = again.save();
    expect(updated.length).toBeGreaterThan(4_000_000);

    const started = performance.now();
    const b = sizeBreakdown(updated);
    expect(performance.now() - started).toBeLessThan(3000);
    expect(sumOf(b)).toBe(b.total);
    expect(b.updates).toBe(1);
    // Only the page dictionary was replaced; the stream's lines aren't objects.
    expect(b.superseded).toBeGreaterThan(0);
    expect(b.superseded).toBeLessThan(2000);
    expect(b.other).toBeGreaterThan(4_000_000);
  });

  it("counts the old picture when a picture was replaced by an update", () => {
    const base = sample();
    const doc = mupdf.Document.openDocument(base, "application/pdf");
    const pdf = doc.asPDF() as mupdf.PDFDocument;
    // Find the picture object and replace its bytes with something small.
    for (let i = 1; i < pdf.countObjects(); i++) {
      const o = pdf.newIndirect(i);
      if (o.isStream() && o.get("Subtype").toString() === "/Image") {
        o.writeStream(new Uint8Array(300 * 300 * 3));
      }
    }
    const updated = pdf.saveToBuffer("incremental,compress").asUint8Array().slice();
    const b = sizeBreakdown(updated);
    expect(sumOf(b)).toBe(b.total);
    expect(b.updates).toBe(1);
    expect(b.superseded).toBeGreaterThan(250_000);
  });

  it("the engine's breakdown matches the file as it would be saved", () => {
    const engine = open(sample());
    engine.rotatePages([0], 90);
    const b = measure(engine);
    expect(b.total).toBe(engine.save().length);
  });

  it("counts what an object points to, not the reference to it", () => {
    // An array held by a reference: "N 0 R" is 5 bytes, the array's text several thousand.
    const pdf = new mupdf.PDFDocument();
    const list = pdf.newArray();
    for (let i = 0; i < 2000; i++) {
      list.push(pdf.newInteger(1000 + i));
    }
    pdf.addObject(list);
    pdf.insertPage(-1, pdf.addPage([0, 0, 612, 792], 0, pdf.newDictionary(), ""));
    const b = sizeBreakdown(pdf.saveToBuffer("").asUint8Array().slice());
    expect(sumOf(b)).toBe(b.total);
    expect(b.other).toBeGreaterThan(8000);
  });

  it("sees an update after a linearized file's first-page section", () => {
    const original = new Uint8Array(
      readFileSync(join(fixtures, "public-domain/irs-form-1040.pdf")),
    );
    expect(new TextDecoder("latin1").decode(original.slice(0, 1024))).toContain("/Linearized");
    const b = sizeBreakdown(original);
    expect(sumOf(b)).toBe(b.total);
    expect(b.updates).toBe(1);
    expect(b.superseded).toBeGreaterThan(0);
  });
});

describe("scanObjects", () => {
  const sizes = (text: string) => [...scanObjects(text)].map((o) => [o.number, o.size]);

  it("doesn't take stream or endobj inside a string for the real thing", () => {
    const a = "1 0 obj\n<< /Title (upstream) /Note (an \\) endobj (nested) one) >>\nendobj\n";
    const b = "2 0 obj\n<< /Length 3 >>\nstream\nabc\nendstream\nendobj\n";
    expect(sizes(a + b)).toEqual([
      [1, a.length - 1],
      [2, b.length - 1],
    ]);
  });

  it("ignores the words in comments and names", () => {
    const a = "1 0 obj\n<< /Kind /stream /Other /endobj >> % stream endobj\nendobj\n";
    expect(sizes(a)).toEqual([[1, a.length - 1]]);
  });
});
