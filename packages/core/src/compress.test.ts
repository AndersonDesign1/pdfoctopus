// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Compress: a smaller copy with pictures scaled down (and left alone where re-encoding would
// be unsafe), the open document left as it was, and passwords carried over or refused.

import * as mupdf from "mupdf";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CompressSetting } from "./compress";
import { CompressCancelled, compressToTarget, MAX_ATTEMPTS } from "./compressTarget";
import { PdfEngine } from "./engine";
import { ALL_PERMISSIONS } from "./security";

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

/** A pixmap of noise-like colour, which compresses poorly losslessly (as photos do). */
function photo(width: number, height: number, gray = false): mupdf.Pixmap {
  const cs = gray ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB;
  const pix = new mupdf.Pixmap(cs, [0, 0, width, height], false);
  const px = pix.getPixels();
  let seed = 1;
  for (let i = 0; i < px.length; i++) {
    seed = (seed * 1_103_515_245 + 12_345) & 0x7f_ff_ff_ff;
    // Smooth gradients plus a little noise.
    px[i] = ((i / 3) % width) / 4 + ((seed >> 16) & 31);
  }
  return pix;
}

/**
 * A one-page letter PDF showing pictures: a big photo stored losslessly, optionally a photo
 * with a soft mask, and a 1-bit picture (like a scan).
 */
function pdfWithPictures(
  options: { mask?: boolean; bilevel?: boolean; small?: boolean } = {},
): Uint8Array {
  const pdf = new mupdf.PDFDocument();
  const resources = pdf.newDictionary();
  const xobjects = pdf.newDictionary();
  resources.put("XObject", xobjects);
  let content = "";

  // "small" is a quarter of the pixels, for tests that compress many times.
  const big = pdf.addImage(new mupdf.Image(options.small ? photo(1200, 1500) : photo(2400, 3000)));
  xobjects.put("Big", big);
  content += "q 612 0 0 792 0 0 cm /Big Do Q\n";

  if (options.mask) {
    const mask = new mupdf.Image(photo(1600, 1600, true));
    const masked = pdf.addImage(new mupdf.Image(photo(1600, 1600), mask));
    xobjects.put("Masked", masked);
    content += "q 200 0 0 200 50 50 cm /Masked Do Q\n";
  }
  if (options.bilevel) {
    // An uncompressed 1-bit picture, 2000x2000.
    const dict = pdf.newDictionary();
    dict.put("Type", pdf.newName("XObject"));
    dict.put("Subtype", pdf.newName("Image"));
    dict.put("Width", 2000);
    dict.put("Height", 2000);
    dict.put("BitsPerComponent", 1);
    dict.put("ColorSpace", pdf.newName("DeviceGray"));
    const data = new Uint8Array((2000 / 8) * 2000).map((_, i) => (i % 7 === 0 ? 0xaa : 0xff));
    xobjects.put("Scan", pdf.addStream(data, dict));
    content += "q 100 0 0 100 400 600 cm /Scan Do Q\n";
  }
  content += "BT /F1 24 Tf 72 72 Td (Quarterly report) Tj ET";
  const fonts = pdf.newDictionary();
  fonts.put("F1", pdf.addSimpleFont(new mupdf.Font("Helvetica")));
  resources.put("Font", fonts);
  pdf.insertPage(-1, pdf.addPage([0, 0, 612, 792], 0, resources, content));
  const out = pdf.saveToBuffer("compress").asUint8Array().slice();
  pdf.destroy();
  return out;
}

/** Every picture in a saved file: its size and filter. */
function pictures(bytes: Uint8Array) {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf");
  const pdf = doc.asPDF() as mupdf.PDFDocument;
  expect(pdf.wasRepaired()).toBe(false);
  const found: { w: number; h: number; filter: string; bpc: number }[] = [];
  for (let i = 1; i < pdf.countObjects(); i++) {
    const o = pdf.newIndirect(i);
    if (!o.isStream() || o.get("Subtype").toString() !== "/Image") {
      continue;
    }
    found.push({
      w: o.get("Width").asNumber(),
      h: o.get("Height").asNumber(),
      filter: o.get("Filter").toString(),
      bpc: o.get("BitsPerComponent").asNumber(),
    });
  }
  const text = doc.loadPage(0).toStructuredText("preserve-whitespace").asText();
  doc.destroy();
  return { found: found.sort((a, b) => b.w * b.h - a.w * a.h), text };
}

describe("compressedCopy", () => {
  it("scales big pictures down for 'smallest', keeping the text, and changes nothing open", () => {
    const original = pdfWithPictures();
    const engine = open(original.slice());
    const result = engine.compressedCopy("smallest");
    expect(result.images).toBe(1);
    expect(result.bytes.length).toBeLessThan(original.length / 4);
    const { found, text } = pictures(result.bytes);
    // 120 dpi over an 11-inch page: at most 1320 pixels on the long side.
    expect(Math.max(found[0]?.w ?? 0, found[0]?.h ?? 0)).toBeLessThanOrEqual(1320);
    expect(found[0]?.filter).toBe("/DCTDecode");
    expect(text).toContain("Quarterly report");

    // The open document still has the full-size picture.
    expect(engine.history().canUndo).toBe(false);
    expect(pictures(engine.save({ incremental: false })).found[0]).toMatchObject({ w: 2400 });
  });

  it("'balanced' keeps more detail than 'smallest'", () => {
    const engine = open(pdfWithPictures());
    const balanced = pictures(engine.compressedCopy("balanced").bytes).found[0];
    const smallest = pictures(engine.compressedCopy("smallest").bytes).found[0];
    expect(balanced?.h).toBeGreaterThan(smallest?.h ?? Number.POSITIVE_INFINITY);
    expect(balanced?.h).toBeLessThanOrEqual(2200); // 200 dpi over 11 inches
  });

  it("leaves pictures exactly as they are for 'high'", () => {
    const engine = open(pdfWithPictures());
    const result = engine.compressedCopy("high");
    expect(result.images).toBe(0);
    expect(pictures(result.bytes).found[0]).toMatchObject({ w: 2400, h: 3000 });
  });

  it("leaves masks and 1-bit pictures alone", () => {
    const engine = open(pdfWithPictures({ mask: true, bilevel: true }));
    const { found } = pictures(engine.compressedCopy("smallest").bytes);
    // The soft mask keeps its exact size; the 1-bit picture stays 1-bit.
    expect(found.some((p) => p.w === 1600 && p.h === 1600)).toBe(true);
    expect(found.some((p) => p.bpc === 1 && p.w === 2000)).toBe(true);
  });

  it("skips a picture MuPDF can't read, but lets a crash through", () => {
    const engine = open(pdfWithPictures());
    const spy = vi.spyOn(mupdf.PDFDocument.prototype, "loadImage");
    try {
      spy.mockImplementation(() => {
        throw new Error("cannot decode image");
      });
      expect(engine.compressedCopy("smallest").images).toBe(0);
      spy.mockImplementation(() => {
        throw new WebAssembly.RuntimeError("memory access out of bounds");
      });
      expect(() => engine.compressedCopy("smallest")).toThrow(WebAssembly.RuntimeError);
    } finally {
      spy.mockRestore();
    }
  });

  it("includes unsaved changes", () => {
    const engine = open(pdfWithPictures());
    engine.rotatePages([0], 90);
    const doc = mupdf.Document.openDocument(engine.compressedCopy("high").bytes, "application/pdf");
    expect((doc.asPDF() as mupdf.PDFDocument).findPage(0).get("Rotate").asNumber()).toBe(90);
    doc.destroy();
  });

  it("protects the copy with a password set in the Password dialog", () => {
    const engine = open(pdfWithPictures());
    engine.setPassword({ openPassword: "reader", permissions: ALL_PERMISSIONS });
    const doc = mupdf.Document.openDocument(
      engine.compressedCopy("smallest").bytes,
      "application/pdf",
    );
    expect(doc.needsPassword()).toBe(true);
    expect(doc.authenticatePassword("reader")).not.toBe(0);
    doc.destroy();
  });

  it("refuses a file with a password that isn't being changed, and allows removing it", () => {
    const first = open(pdfWithPictures());
    first.setPassword({ openPassword: "reader", permissions: ALL_PERMISSIONS });
    const engine = open(first.save());
    engine.authenticate("reader");
    expect(() => engine.compressedCopy("high")).toThrow(/has a password/);
    engine.removePassword();
    const doc = mupdf.Document.openDocument(engine.compressedCopy("high").bytes, "application/pdf");
    expect(doc.needsPassword()).toBe(false);
    doc.destroy();
  });
});

describe("compressToTarget", () => {
  /** Runs compressions on the engine, like the worker does, and records each setting. */
  function runner(engine: PdfEngine, tried: unknown[] = []) {
    return async (setting: CompressSetting) => {
      tried.push(setting);
      return engine.compressedCopy(setting);
    };
  }

  it("stops at the first preset that fits, the least lossy one", async () => {
    const engine = open(pdfWithPictures());
    const tried: unknown[] = [];
    const balanced = engine.compressedCopy("balanced").bytes.length;
    const result = await compressToTarget(runner(engine, tried), balanced + 1000);
    expect(result.reached).toBe(true);
    expect(result.setting).toBe("balanced");
    expect(tried).toEqual(["high", "balanced"]);
    expect(result.bytes.length).toBeLessThanOrEqual(balanced + 1000);
  });

  it("goes below 'smallest' when it has to, and lands under the target", async () => {
    const engine = open(pdfWithPictures({ small: true }));
    const smallest = engine.compressedCopy("smallest").bytes.length;
    const target = Math.floor(smallest * 0.7);
    const tried: unknown[] = [];
    const result = await compressToTarget(runner(engine, tried), target);
    expect(result.reached).toBe(true);
    expect(result.over).toBe(0);
    expect(result.bytes.length).toBeLessThanOrEqual(target);
    expect(typeof result.setting).toBe("object");
    expect(result.attempts).toBe(tried.length);
    expect(result.attempts).toBeLessThanOrEqual(MAX_ATTEMPTS);
    // A real PDF with the text still in it.
    expect(pictures(result.bytes).text).toContain("Quarterly report");
  });

  it("returns the smallest copy and says how far over it is when nothing fits", async () => {
    const engine = open(pdfWithPictures({ small: true }));
    const tried: unknown[] = [];
    const result = await compressToTarget(runner(engine, tried), 500);
    expect(result.reached).toBe(false);
    expect(result.over).toBe(result.bytes.length - 500);
    expect(result.over).toBeGreaterThan(0);
    expect(tried.length).toBeLessThanOrEqual(MAX_ATTEMPTS);
    // It's the smallest of everything tried.
    const sizes = tried.map((s) => engine.compressedCopy(s as CompressSetting).bytes.length);
    expect(result.bytes.length).toBe(Math.min(...sizes));
  });

  it("gives up early when no picture can be made smaller", async () => {
    // A file with only a 1-bit picture, which is never re-encoded.
    const pdf = new mupdf.PDFDocument();
    const dict = pdf.newDictionary();
    dict.put("Type", pdf.newName("XObject"));
    dict.put("Subtype", pdf.newName("Image"));
    dict.put("Width", 400);
    dict.put("Height", 400);
    dict.put("BitsPerComponent", 1);
    dict.put("ColorSpace", pdf.newName("DeviceGray"));
    const resources = pdf.newDictionary();
    const xobjects = pdf.newDictionary();
    resources.put("XObject", xobjects);
    xobjects.put("Scan", pdf.addStream(new Uint8Array(50 * 400).fill(0xaa), dict));
    pdf.insertPage(
      -1,
      pdf.addPage([0, 0, 612, 792], 0, resources, "q 100 0 0 100 0 0 cm /Scan Do Q"),
    );
    const only = open(pdf.saveToBuffer("compress").asUint8Array().slice());
    const tried: unknown[] = [];
    const result = await compressToTarget(runner(only, tried), 10);
    expect(result.reached).toBe(false);
    // The lowest step is still tried once (it can shrink pictures "smallest" leaves alone),
    // and when it makes no difference either, the search stops there.
    expect(tried).toHaveLength(4);
    expect(tried.slice(0, 3)).toEqual(["high", "balanced", "smallest"]);
  });

  it("reaches a target only the lowest settings can, when 'smallest' shrinks nothing", async () => {
    // A 1000 px JPEG on a letter page: under "smallest"'s 1320 px limit, so it's left alone
    // there, but over the 396 px limit of the lowest step.
    const pdf = new mupdf.PDFDocument();
    const resources = pdf.newDictionary();
    const xobjects = pdf.newDictionary();
    resources.put("XObject", xobjects);
    xobjects.put("Mid", pdf.addImage(new mupdf.Image(photo(1000, 1000).asJPEG(95).slice())));
    pdf.insertPage(
      -1,
      pdf.addPage([0, 0, 612, 792], 0, resources, "q 612 0 0 792 0 0 cm /Mid Do Q"),
    );
    const engine = open(pdf.saveToBuffer("compress").asUint8Array().slice());
    expect(engine.compressedCopy("smallest").images).toBe(0);
    const lowest = engine.compressedCopy({ dpi: 36, quality: 25 }).bytes.length;
    const result = await compressToTarget(runner(engine), lowest + 100);
    expect(result.reached).toBe(true);
    expect(result.bytes.length).toBeLessThanOrEqual(lowest + 100);
  });

  it("can be cancelled between compressions", async () => {
    const engine = open(pdfWithPictures({ small: true }));
    const controller = new AbortController();
    const tried: unknown[] = [];
    const run = runner(engine, tried);
    await expect(
      compressToTarget(
        async (setting) => {
          const made = await run(setting);
          controller.abort(); // The user pressed Cancel during the first compression.
          return made;
        },
        500,
        { signal: controller.signal },
      ),
    ).rejects.toBeInstanceOf(CompressCancelled);
    expect(tried).toHaveLength(1);
  });

  it("refuses a target that isn't a size", async () => {
    const engine = open(pdfWithPictures({ small: true }));
    await expect(compressToTarget(runner(engine), 0)).rejects.toThrow(/above zero/);
  });

  it("makes a copy only: the open document isn't changed", async () => {
    const engine = open(pdfWithPictures({ small: true }));
    await compressToTarget(runner(engine), 5000);
    expect(engine.history().canUndo).toBe(false);
    expect(pictures(engine.save({ incremental: false })).found[0]).toMatchObject({ w: 1200 });
  });

  it("rejects invalid custom settings", () => {
    const engine = open(pdfWithPictures({ small: true }));
    expect(() => engine.compressedCopy({ dpi: 5, quality: 50 })).toThrow(/Unknown preset/);
    expect(() => engine.compressedCopy({ dpi: 100, quality: 0 })).toThrow(/Unknown preset/);
  });
});

describe("a search for a target size and the document it started on", () => {
  it("refuses a try once another document has been opened", () => {
    const engine = open(pdfWithPictures());
    const started = engine.documentGeneration;
    expect(engine.compressedCopy("high", started).bytes.length).toBeGreaterThan(0);
    engine.open(pdfWithPictures());
    expect(engine.documentGeneration).not.toBe(started);
    expect(() => engine.compressedCopy("high", started)).toThrow(/document changed/);
    // Without a generation, or with the current one, it works as before.
    expect(engine.compressedCopy("high").bytes.length).toBeGreaterThan(0);
    expect(engine.compressedCopy("high", engine.documentGeneration).bytes.length).toBeGreaterThan(
      0,
    );
  });

  it("changes when the document is closed", () => {
    const engine = open(pdfWithPictures());
    const started = engine.documentGeneration;
    engine.close();
    expect(engine.documentGeneration).not.toBe(started);
  });
});
