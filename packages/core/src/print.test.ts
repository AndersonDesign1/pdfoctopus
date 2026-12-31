// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Pages as pictures for a printer (print.ts): size, sharpness, what's on them, and files whose
// permissions limit printing.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as mupdf from "mupdf";
import { afterEach, describe, expect, it } from "vitest";
import { PdfEngine } from "./engine";
import { mostlyFlat } from "./print";
import type { PrintPage } from "./printRules";
import { LOW_PRINT_DPI, MAX_PRINT_PIXELS, printScale } from "./printRules";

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

const fixture = (name: string) =>
  readFileSync(join(import.meta.dirname, "../../../fixtures/generated", name));

/** A page with one grey square, and what `change` does to the document. */
function pdfWith(change: (pdf: mupdf.PDFDocument, page: mupdf.PDFObject) => void): Uint8Array {
  const pdf = new mupdf.PDFDocument();
  const page = pdf.addPage([0, 0, 200, 100], 0, null, "0.5 g 0 0 20 20 re f");
  pdf.insertPage(-1, page);
  change(pdf, page);
  const out = pdf.saveToBuffer("").asUint8Array().slice();
  pdf.destroy();
  return out;
}

/** An annotation drawn as a filled square in `colour`, with the flags given (/F). */
function square(pdf: mupdf.PDFDocument, page: mupdf.PDFObject, flags: number, x: number) {
  const look = pdf.addStream("1 0 0 rg 0 0 20 20 re f", {
    Type: pdf.newName("XObject"),
    Subtype: pdf.newName("Form"),
    BBox: [0, 0, 20, 20],
  });
  const annot = pdf.addObject({
    Type: pdf.newName("Annot"),
    Subtype: pdf.newName("Stamp"),
    Rect: [x, 40, x + 20, 60],
    F: flags,
    AP: { N: look },
  });
  let annots = page.get("Annots");
  if (!annots.isArray()) {
    annots = page.put("Annots", pdf.newArray());
  }
  annots.push(annot);
}

/** The colour at a point of a printed page (in points from its top-left corner). */
function colourAt(printed: PrintPage, x: number, y: number): number[] {
  const pixmap = new mupdf.Image(printed.bytes).toPixmap();
  try {
    const scale = pixmap.getWidth() / printed.width;
    const n = pixmap.getNumberOfComponents();
    const at = Math.floor(y * scale) * pixmap.getStride() + Math.floor(x * scale) * n;
    const pixels = Array.from(pixmap.getPixels().slice(at, at + n));
    return n === 1 ? [pixels[0], pixels[0], pixels[0]].map(Number) : pixels;
  } finally {
    pixmap.destroy();
  }
}

function pixelSize(printed: PrintPage) {
  const image = new mupdf.Image(printed.bytes);
  return { width: image.getWidth(), height: image.getHeight() };
}

/** The file, limited to the permissions in `bits` (/P), as another program would write it. */
function limited(bytes: Uint8Array, bits: number, method = "aes-256"): Uint8Array {
  const pdf = mupdf.Document.openDocument(bytes, "application/pdf").asPDF() as mupdf.PDFDocument;
  const out = pdf.saveToBuffer(`encrypt=${method},permissions=${bits},owner-password=owner`);
  return out.asUint8Array().slice();
}

const PRINT = 1 << 2;
const PRINT_HIGH = 1 << 11;

describe("printing a page", () => {
  it("gives the page's size and draws it at the resolution asked", () => {
    const engine = open(fixture("invoice.pdf"));
    const printed = engine.printPage(0, 300);
    expect(printed).toMatchObject({ page: 0, mime: "image/png" });
    expect(printed.width).toBeCloseTo(594.96, 1);
    expect(printed.height).toBeCloseTo(841.92, 1);
    const size = pixelSize(printed);
    expect(Math.abs(size.width - (594.96 * 300) / 72)).toBeLessThan(2);
    expect(Math.abs(size.height - (841.92 * 300) / 72)).toBeLessThan(2);
  });

  it("gives a rotated page's size as it's shown", () => {
    const engine = open(pdfWith((_pdf, page) => page.put("Rotate", 90)));
    expect(engine.printPage(0, 72)).toMatchObject({ width: 100, height: 200 });
  });

  it("includes unsaved changes", () => {
    const engine = open(pdfWith(() => {}));
    const before = engine.printPage(0, 72);
    expect(colourAt(before, 98, 50)).toEqual([255, 255, 255]);
    engine.addAnnotation({
      kind: "rectangle",
      page: 0,
      rect: [90, 30, 130, 70],
      color: [0, 0, 1],
      width: 20,
    });
    expect(colourAt(engine.printPage(0, 72), 98, 50)).toEqual([0, 0, 255]);
  });

  it("follows what the file marks as for paper or for the screen only", () => {
    const [print, noView] = [4, 32];
    const engine = open(
      pdfWith((pdf, page) => {
        square(pdf, page, print, 0);
        square(pdf, page, 0, 50); // screen only
        square(pdf, page, print | noView, 100); // paper only
      }),
    );
    const printed = engine.printPage(0, 72);
    const red = [255, 0, 0];
    expect(colourAt(printed, 10, 50)).toEqual(red);
    expect(colourAt(printed, 60, 50)).toEqual([255, 255, 255]);
    expect(colourAt(printed, 110, 50)).toEqual(red);
  });

  it("uses JPEG for a scan, where PNG would be several times bigger", () => {
    const printed = open(fixture("scanned-invoice.pdf")).printPage(0, 150);
    expect(printed.mime).toBe("image/jpeg");
  });

  it("refuses pages and resolutions that don't exist", () => {
    const engine = open(pdfWith(() => {}));
    expect(() => engine.printPage(1, 300)).toThrow("There's no such page");
    expect(() => engine.printPage(0, 5)).toThrow("Choose a resolution from 36 to 600 dpi");
    expect(() => engine.printPage(0, Number.NaN)).toThrow("Choose a resolution");
  });
});

describe("permission to print", () => {
  const page = pdfWith(() => {});

  it("refuses a file that doesn't allow printing, until it's unlocked", () => {
    const engine = open(limited(page, 0));
    expect(() => engine.printPage(0, 72)).toThrow("This file doesn't allow printing");
    expect(engine.unlockPermissions("owner")?.security.printing).toBe("full");
    expect(engine.printPage(0, 72).width).toBe(200);
  });

  it("keeps to a low resolution when that's all the file allows, until it's unlocked", () => {
    const engine = open(limited(page, PRINT));
    expect(pixelSize(engine.printPage(0, 300)).width).toBe(Math.ceil((200 * LOW_PRINT_DPI) / 72));
    expect(pixelSize(engine.printPage(0, 72)).width).toBe(200);
    expect(engine.unlockPermissions("owner")?.security.printing).toBe("full");
    expect(pixelSize(engine.printPage(0, 288)).width).toBe(800);
  });

  it("prints in full when the file allows it, whatever else it withholds", () => {
    const engine = open(limited(page, PRINT | PRINT_HIGH));
    expect(pixelSize(engine.printPage(0, 288)).width).toBe(800);
  });

  it("doesn't look for the high-quality permission in the oldest encryption", () => {
    const engine = open(limited(page, PRINT, "rc4-40"));
    expect(pixelSize(engine.printPage(0, 288)).width).toBe(800);
  });

  it("says what's allowed in the file's security", () => {
    const printing = (bytes: Uint8Array) => {
      const engine = new PdfEngine();
      opened.push(engine);
      const result = engine.open(bytes);
      return result.needsPassword ? undefined : result.security.printing;
    };
    expect(printing(page)).toBe("full");
    expect(printing(limited(page, 0))).toBe("none");
    expect(printing(limited(page, PRINT))).toBe("low");
    expect(printing(limited(page, PRINT | PRINT_HIGH))).toBe("full");
    expect(printing(fixture("restricted-permissions.pdf"))).toBe("none");
  });
});

describe("limits", () => {
  it("draws a very large page smaller", () => {
    expect(printScale(595, 842, 300)).toBeCloseTo(300 / 72);
    const poster = printScale(2384, 3370, 300);
    expect(2384 * poster * 3370 * poster).toBeLessThanOrEqual(MAX_PRINT_PIXELS + 1);
  });

  it("tells flat pages from photos", () => {
    const flat = new Uint8Array(300 * 32).fill(255);
    expect(mostlyFlat(flat, 300, 32)).toBe(true);
    const noise = flat.map((_, i) => (i * 7919) % 251);
    expect(mostlyFlat(noise, 300, 32)).toBe(false);
  });
});
