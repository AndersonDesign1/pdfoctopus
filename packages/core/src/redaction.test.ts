// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Redaction: marked text, images and drawings are removed for good, not covered. After
// applying, the saved file mustn't contain the removed text anywhere, which also means it
// can't be an incremental save (the original bytes would still be in it).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import * as mupdf from "mupdf";
import { afterEach, describe, expect, it } from "vitest";
import { createBlankPdf, PdfEngine } from "./engine";
import { rawPdf, stream } from "./fuzz/rawPdf";
import { findPatternMatches } from "./patterns";
import { findLeftovers } from "./redactionCheck";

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

/**
 * A 400 × 300 page with two lines of text, the second drawn inside a form XObject (as many
 * generated PDFs do), and a blue line across the bottom.
 */
function textPdf(rotate: 0 | 90 | 180 | 270 = 0): Uint8Array {
  const pdf = new mupdf.PDFDocument();
  try {
    const font = pdf.addSimpleFont(new mupdf.Font("Helvetica"));
    const fonts = pdf.newDictionary();
    fonts.put("F1", font);
    const formResources = pdf.newDictionary();
    formResources.put("Font", fonts);
    const formDict = pdf.newDictionary();
    formDict.put("Type", pdf.newName("XObject"));
    formDict.put("Subtype", pdf.newName("Form"));
    const bbox = pdf.newArray();
    for (const v of [0, 0, 400, 300]) {
      bbox.push(v);
    }
    formDict.put("BBox", bbox);
    formDict.put("Resources", formResources);
    const form = pdf.addStream("BT /F1 18 Tf 40 160 Td (Account number 4417 1234) Tj ET", formDict);
    const xobjects = pdf.newDictionary();
    xobjects.put("X0", form);
    const resources = pdf.newDictionary();
    resources.put("Font", fonts);
    resources.put("XObject", xobjects);
    const content =
      "BT /F1 18 Tf 40 220 Td (Secret agent Bond here) Tj ET /X0 Do 0 0 1 RG 4 w 30 30 m 370 30 l S";
    pdf.insertPage(-1, pdf.addPage([0, 0, 400, 300], rotate, resources, content));
    return pdf.saveToBuffer("").asUint8Array().slice();
  } finally {
    pdf.destroy();
  }
}

/** All the text MuPDF can extract from a page of an open engine's document. */
function pageText(bytes: Uint8Array, page = 0): string {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf");
  try {
    const p = doc.loadPage(page);
    try {
      return p.toStructuredText("preserve-whitespace").asText().replace(/\s+/g, " ").trim();
    } finally {
      p.destroy();
    }
  } finally {
    doc.destroy();
  }
}

/** Where a phrase is on page 0, as [left, top, right, bottom] in points as shown. */
function boxOf(engine: PdfEngine, words: string): [number, number, number, number] {
  const hit = engine.search(words).hits.find((h) => h.page === 0);
  const q = hit?.quads[0];
  if (!q) {
    throw new Error(`"${words}" not found`);
  }
  const xs = [q[0], q[2], q[4], q[6]] as number[];
  const ys = [q[1], q[3], q[5], q[7]] as number[];
  return [Math.min(...xs) - 1, Math.min(...ys) - 1, Math.max(...xs) + 1, Math.max(...ys) + 1];
}

function pixel(engine: PdfEngine, x: number, y: number): [number, number, number] {
  const { width, pixels } = engine.renderPage(0, 1);
  const i = (Math.round(y) * width + Math.round(x)) * 4;
  return [pixels[i] as number, pixels[i + 1] as number, pixels[i + 2] as number];
}

describe("redaction", () => {
  it("removes the marked words, draws a black box, and leaves the rest", () => {
    const engine = open(textPdf());
    const box = boxOf(engine, "Bond");
    const marked = engine.addAnnotation({ kind: "redact", page: 0, rect: box });
    expect(marked.history.undoLabel).toBe("Mark for redaction");
    expect(marked.info.redactionMarks).toBe(1);
    // Marking alone removes nothing.
    expect(engine.search("Bond").hits).toHaveLength(1);

    const result = engine.applyRedactions();
    expect(result.history.undoLabel).toBe("Apply redactions");
    expect(result).toMatchObject({ pages: 1, annotationsRemoved: 0 });
    expect(result.info).toMatchObject({ redactionMarks: 0, redacted: true });
    expect(engine.search("Bond").hits).toHaveLength(0);
    expect(engine.search("Secret agent").hits).toHaveLength(1);
    const [cx, cy] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
    expect(pixel(engine, cx, cy)).toEqual([0, 0, 0]);
  });

  it("marks every search result in one step, including text inside form XObjects", () => {
    const engine = open(textPdf());
    const { hits } = engine.search("4417");
    expect(hits).toHaveLength(1);
    const marked = engine.markForRedaction(hits.map((h) => ({ page: h.page, quads: h.quads })));
    expect(marked.info.redactionMarks).toBe(1);
    expect(marked.history.undoLabel).toBe("Mark for redaction");
    engine.applyRedactions();
    expect(engine.search("4417").hits).toHaveLength(0);
    expect(engine.search("Account number").hits).toHaveLength(1);
  });

  it("saves a rewritten file with the text gone, never an incremental one", () => {
    const original = textPdf();
    const engine = open(original.slice());
    engine.addAnnotation({ kind: "redact", page: 0, rect: boxOf(engine, "Bond") });
    // Before applying, saving still appends.
    expect(engine.save().subarray(0, original.length)).toEqual(original);
    engine.applyRedactions();
    const saved = engine.save(); // asked for incremental, the default
    expect(saved.subarray(0, original.length)).not.toEqual(original);
    expect(pageText(saved)).not.toContain("Bond");
    expect(pageText(saved)).toContain("Secret agent");
    // Even uncompressed, the word is nowhere in the file's bytes.
    const doc = mupdf.Document.openDocument(saved, "application/pdf");
    const raw = (doc.asPDF() as mupdf.PDFDocument).saveToBuffer("garbage,decompress").asString();
    doc.destroy();
    expect(raw).not.toContain("Bond");
    expect(raw).toContain("Secret agent");
  });

  it("deletes annotations under a mark (and a note's pop-up), and keeps the others", () => {
    const engine = open(textPdf());
    const box = boxOf(engine, "Bond");
    engine.addAnnotation({
      kind: "note",
      page: 0,
      at: [box[0] + 2, box[1] + 2],
      text: "Bond is the agent",
      color: [1, 1, 0],
    });
    engine.addAnnotation({
      kind: "rectangle",
      page: 0,
      rect: [300, 250, 350, 290],
      color: [1, 0, 0],
      width: 1,
    });
    engine.addAnnotation({ kind: "redact", page: 0, rect: box });
    const result = engine.applyRedactions();
    expect(result.annotationsRemoved).toBe(1);
    expect(engine.listAnnotations(0).map((a) => a.label)).toEqual(["rectangle"]);
    const saved = engine.save();
    const doc = mupdf.Document.openDocument(saved, "application/pdf");
    const annots = (doc.asPDF() as mupdf.PDFDocument).findPage(0).get("Annots");
    expect(annots.length).toBe(1); // no orphaned pop-up
    doc.destroy();
    expect(pageText(saved)).not.toContain("Bond");
  });

  it("can be undone and redone until the file is saved", () => {
    const engine = open(textPdf());
    const box = boxOf(engine, "Bond");
    engine.addAnnotation({
      kind: "note",
      page: 0,
      at: [box[0] + 2, box[1] + 2],
      text: "hi",
      color: [1, 1, 0],
    });
    engine.addAnnotation({ kind: "redact", page: 0, rect: box });
    engine.markForRedaction(
      engine.search("4417").hits.map((h) => ({ page: h.page, quads: h.quads })),
    );
    engine.applyRedactions();
    expect(engine.search("Bond").hits).toHaveLength(0);
    expect(engine.search("4417").hits).toHaveLength(0);

    const undone = engine.undo();
    expect(undone?.info.redactionMarks).toBe(2);
    expect(engine.search("Bond").hits).toHaveLength(1);
    expect(engine.search("4417").hits).toHaveLength(1);
    expect(engine.listAnnotations(0).map((a) => a.label)).toEqual([
      "note",
      "redaction mark",
      "redaction mark",
    ]);

    engine.redo();
    expect(engine.search("Bond").hits).toHaveLength(0);
    expect(engine.search("4417").hits).toHaveLength(0);
    expect(engine.listAnnotations(0)).toEqual([]);
  });

  it("removes what's under the mark on a rotated page, as the page is shown", () => {
    const engine = open(textPdf(90));
    engine.addAnnotation({ kind: "redact", page: 0, rect: boxOf(engine, "Bond") });
    engine.applyRedactions();
    expect(engine.search("Bond").hits).toHaveLength(0);
    expect(engine.search("Secret agent").hits).toHaveLength(1);
  });

  it("removes a drawing that only partly lies under a mark", () => {
    // A thick blue line across the bottom of the page; mark only its middle.
    const engine = open(textPdf());
    const blue = ([r, g, b]: [number, number, number]) => b > 200 && r < 100 && g < 100;
    expect(blue(pixel(engine, 60, 270))).toBe(true); // the line is there to begin with
    engine.addAnnotation({ kind: "redact", page: 0, rect: [180, 260, 220, 280] });
    engine.applyRedactions();
    // Well outside the mark, the line is gone too: no part of it is left to recover.
    expect(blue(pixel(engine, 60, 270))).toBe(false);
  });

  it("empties a deleted comment, so nothing pointing at it keeps its text in the file", () => {
    const engine = open(textPdf());
    const box = boxOf(engine, "Bond");
    engine.addAnnotation({
      kind: "note",
      page: 0,
      at: [box[0] + 2, box[1] + 2],
      text: "Codename Nightingale",
      color: [1, 1, 0],
    });
    // A reply elsewhere on the page that points back at the comment (/IRT).
    const saved1 = engine.save();
    const doc = mupdf.Document.openDocument(saved1, "application/pdf");
    const pdf = doc.asPDF() as mupdf.PDFDocument;
    const annots = pdf.findPage(0).get("Annots");
    const comment = annots.get(0);
    const reply = pdf.newDictionary();
    reply.put("Type", pdf.newName("Annot"));
    reply.put("Subtype", pdf.newName("Text"));
    const r = pdf.newArray();
    for (const v of [350, 20, 370, 40]) {
      r.push(v);
    }
    reply.put("Rect", r);
    reply.put("Contents", pdf.newString("Agreed"));
    reply.put("IRT", comment);
    annots.push(pdf.addObject(reply));
    const withReply = pdf.saveToBuffer("").asUint8Array().slice();
    doc.destroy();

    const e2 = open(withReply);
    e2.addAnnotation({ kind: "redact", page: 0, rect: boxOf(e2, "Bond") });
    e2.applyRedactions();
    const out = mupdf.Document.openDocument(e2.save(), "application/pdf");
    const raw = (out.asPDF() as mupdf.PDFDocument).saveToBuffer("garbage,decompress").asString();
    out.destroy();
    expect(raw).not.toContain("Nightingale");
    expect(raw).toContain("Agreed");
  });

  it("undoes fully when the page's annotation list is a shared object", () => {
    const original = textPdf();
    const doc = mupdf.Document.openDocument(original, "application/pdf");
    const pdf = doc.asPDF() as mupdf.PDFDocument;
    const note = pdf.newDictionary();
    note.put("Type", pdf.newName("Annot"));
    note.put("Subtype", pdf.newName("Text"));
    const r = pdf.newArray();
    for (const v of [100, 215, 120, 235]) {
      r.push(v); // PDF space: on the first line
    }
    note.put("Rect", r);
    note.put("Contents", pdf.newString("Codename Nightingale"));
    const annots = pdf.newArray();
    annots.push(pdf.addObject(note));
    pdf.findPage(0).put("Annots", pdf.addObject(annots)); // an indirect /Annots array
    const indirect = pdf.saveToBuffer("").asUint8Array().slice();
    doc.destroy();

    const engine = open(indirect);
    engine.addAnnotation({ kind: "redact", page: 0, rect: [30, 60, 370, 100] });
    expect(engine.applyRedactions().annotationsRemoved).toBe(1);
    expect(engine.listAnnotations(0)).toEqual([]);
    engine.undo();
    const labels = engine.listAnnotations(0).map((a) => a.label);
    expect(labels).toEqual(["note", "redaction mark"]);
    expect(engine.listAnnotations(0)[0]?.text).toBe("Codename Nightingale");
  });

  it("refuses to redact over a form field, changing nothing", () => {
    const original = textPdf();
    const doc = mupdf.Document.openDocument(original, "application/pdf");
    const pdf = doc.asPDF() as mupdf.PDFDocument;
    const widget = pdf.newDictionary();
    widget.put("Type", pdf.newName("Annot"));
    widget.put("Subtype", pdf.newName("Widget"));
    widget.put("FT", pdf.newName("Tx"));
    widget.put("T", pdf.newString("name"));
    widget.put("V", pdf.newString("Bond"));
    const rect = pdf.newArray();
    for (const v of [30, 205, 370, 245]) {
      rect.push(v); // PDF space: around the first line
    }
    widget.put("Rect", rect);
    const annots = pdf.newArray();
    annots.push(pdf.addObject(widget));
    pdf.findPage(0).put("Annots", annots);
    const withField = pdf.saveToBuffer("").asUint8Array().slice();
    doc.destroy();

    const engine = open(withField);
    engine.addAnnotation({ kind: "redact", page: 0, rect: boxOf(engine, "Bond") });
    const history = engine.history();
    expect(() => engine.applyRedactions()).toThrow(/covers a form field/);
    expect(engine.history()).toEqual(history);
    expect(engine.info()).toMatchObject({ redactionMarks: 1, redacted: false });
    expect(engine.search("Bond").hits).toHaveLength(1);
  });

  it("lets an area mark be resized, and a mark over words only moved", () => {
    const engine = open(textPdf());
    engine.addAnnotation({ kind: "redact", page: 0, rect: [20, 20, 80, 50] });
    engine.markForRedaction(
      engine.search("Bond").hits.map((h) => ({ page: h.page, quads: h.quads })),
    );
    const [area, words] = engine.listAnnotations(0);
    expect(area).toMatchObject({ label: "redaction mark", canResize: true });
    expect(words).toMatchObject({ label: "redaction mark", canResize: false });
  });

  it("makes the redaction final once the file is saved: no undo can bring it back", () => {
    const engine = open(textPdf());
    engine.addAnnotation({ kind: "redact", page: 0, rect: boxOf(engine, "Bond") });
    engine.applyRedactions();
    expect(engine.history().canUndo).toBe(true);
    engine.save();
    expect(engine.history()).toMatchObject({ canUndo: false, canRedo: false });
    expect(engine.undo()).toBeNull();
    expect(engine.search("Bond").hits).toHaveLength(0);
    expect(pageText(engine.save())).not.toContain("Bond");
  });

  it("refuses bad marks, and applying with nothing marked", () => {
    const engine = open(createBlankPdf(1));
    expect(() => engine.applyRedactions()).toThrow(/Nothing is marked/);
    expect(() => engine.markForRedaction([])).toThrow(/nothing to mark/);
    expect(() => engine.markForRedaction([{ page: 0, quads: [[1, 2, 3]] }])).toThrow(/isn't valid/);
    const many = Array.from({ length: 20_001 }, () => [0, 0, 1, 0, 0, 1, 1, 1]);
    expect(() => engine.markForRedaction([{ page: 0, quads: many }])).toThrow(/too many/);
    expect(() =>
      engine.markForRedaction([{ page: 5, quads: [[0, 0, 1, 0, 0, 1, 1, 1]] }]),
    ).toThrow();
    expect(engine.info().redactionMarks).toBe(0);
    expect(engine.history().canUndo).toBe(false);
  });
});

/** A 400 × 300 page with a text line and a picture (8 × 8 pixels, all mid-grey) at 100..180. */
function imagePdf(): Uint8Array {
  const pdf = new mupdf.PDFDocument();
  try {
    const font = pdf.addSimpleFont(new mupdf.Font("Helvetica"));
    const fonts = pdf.newDictionary();
    fonts.put("F1", font);
    const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 8, 8], false);
    pixmap.getPixels().fill(120);
    const xobjects = pdf.newDictionary();
    xobjects.put("I0", pdf.addImage(new mupdf.Image(pixmap)));
    const resources = pdf.newDictionary();
    resources.put("Font", fonts);
    resources.put("XObject", xobjects);
    const content = "BT /F1 18 Tf 40 250 Td (Photo below) Tj ET q 80 0 0 80 100 100 cm /I0 Do Q";
    pdf.insertPage(-1, pdf.addPage([0, 0, 400, 300], 0, resources, content));
    return pdf.saveToBuffer("").asUint8Array().slice();
  } finally {
    pdf.destroy();
  }
}

/** Run the post-redaction check on one page of some bytes, with areas in points as shown. */
function leftovers(bytes: Uint8Array, areas: [number, number, number, number][]) {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf");
  try {
    const page = doc.loadPage(0);
    try {
      return findLeftovers(page, areas);
    } finally {
      page.destroy();
    }
  } finally {
    doc.destroy();
  }
}

/** A page with one 16 × 16 picture at 100..180 (page space y 120..200), filled by `fill`. */
function pixelsPdf(
  space: mupdf.ColorSpace,
  alpha: boolean,
  fill: (samples: Uint8ClampedArray) => void,
): Uint8Array {
  const pdf = new mupdf.PDFDocument();
  try {
    const pixmap = new mupdf.Pixmap(space, [0, 0, 16, 16], alpha);
    fill(pixmap.getPixels());
    const xobjects = pdf.newDictionary();
    xobjects.put("I0", pdf.addImage(new mupdf.Image(pixmap)));
    const resources = pdf.newDictionary();
    resources.put("XObject", xobjects);
    pdf.insertPage(
      -1,
      pdf.addPage([0, 0, 400, 300], 0, resources, "q 80 0 0 80 100 100 cm /I0 Do Q"),
    );
    return pdf.saveToBuffer("").asUint8Array().slice();
  } finally {
    pdf.destroy();
  }
}

function redactedPixels(bytes: Uint8Array, area: [number, number, number, number]): number {
  const engine = open(bytes);
  engine.addAnnotation({ kind: "redact", page: 0, rect: area });
  engine.applyRedactions();
  return leftovers(engine.save(), [area]).pixels;
}

describe("redaction verification", () => {
  it("counts an untouched black-and-white picture as still there, and a redacted one as gone", () => {
    // A 1-bit style scan: every sample is 0 or 255, so black is a real letter, not a blank.
    const bw = pixelsPdf(mupdf.ColorSpace.DeviceGray, false, (p) => {
      for (let i = 0; i < p.length; i++) {
        p[i] = (i * 7) % 3 === 0 ? 0 : 255;
      }
    });
    expect(leftovers(bw, [[110, 130, 150, 170]]).pixels).toBeGreaterThan(0);
    expect(redactedPixels(bw, [110, 130, 150, 170])).toBe(0);
  });

  it("reads pictures with an alpha channel pixel by pixel", () => {
    const rgba = pixelsPdf(mupdf.ColorSpace.DeviceRGB, true, (p) => {
      for (let i = 0; i < p.length; i++) {
        p[i] = i % 4 === 3 ? 255 : (i * 37) % 200;
      }
    });
    const before = leftovers(rgba, [[110, 130, 150, 170]]);
    expect(before.imagesChecked).toBe(1);
    expect(before.pixels).toBeGreaterThan(0);
    expect(redactedPixels(rgba, [110, 130, 150, 170])).toBe(0);
  });

  it("counts a stencil mask (alpha only, no colours) as still there, and a redacted one as gone", () => {
    // /ImageMask true: a 1-bit picture with no colours of its own, painted in the fill colour.
    // Every sample is 0, which paints, so the whole 16 x 16 picture is visible.
    const stencil = rawPdf([
      "<</Type /Catalog /Pages 2 0 R>>",
      "<</Type /Pages /Kids [3 0 R] /Count 1>>",
      "<</Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Contents 4 0 R /Resources <</XObject <</I0 5 0 R>>>>>>",
      stream("", "q 80 0 0 80 100 100 cm /I0 Do Q"),
      stream(
        "/Type /XObject /Subtype /Image /Width 16 /Height 16 /ImageMask true /BitsPerComponent 1",
        new Uint8Array(32),
      ),
    ]);
    const before = leftovers(stencil, [[110, 130, 150, 170]]);
    expect(before.imagesChecked).toBe(1);
    expect(before.pixels).toBeGreaterThan(0);
    expect(redactedPixels(stencil, [110, 130, 150, 170])).toBe(0);
  });

  it("reports what it checked", () => {
    const engine = open(textPdf());
    engine.addAnnotation({ kind: "redact", page: 0, rect: boxOf(engine, "Bond") });
    const { verification } = engine.applyRedactions();
    expect(verification.areas).toBe(1);
    expect(verification.charactersChecked).toBeGreaterThan(10);
  });

  it("sees text, picture pixels and nothing else under an area that was not redacted", () => {
    const bytes = imagePdf();
    // Page space has y down: the picture covers x 100..180, y 120..200; the text is near the top.
    const onPicture = leftovers(bytes, [[110, 130, 130, 150]]);
    expect(onPicture.characters).toBe(0);
    expect(onPicture.imagesChecked).toBe(1);
    expect(onPicture.pixels).toBeGreaterThan(0);
    const onText = leftovers(bytes, [[30, 30, 200, 60]]);
    expect(onText.characters).toBeGreaterThan(5);
    expect(onText.pixels).toBe(0);
    const empty = leftovers(bytes, [[300, 250, 390, 290]]);
    expect(empty).toEqual({ characters: 0, pixels: 0, imagesChecked: 0 });
  });

  it("removes the picture's pixels under a mark, not just covers them", () => {
    const engine = open(imagePdf());
    engine.addAnnotation({ kind: "redact", page: 0, rect: [100, 120, 140, 160] });
    expect(engine.applyRedactions().verification.imagesChecked).toBe(1);
    const saved = engine.save();
    // Reopened from scratch, the picture still has its other pixels but none under the mark.
    expect(leftovers(saved, [[100, 120, 140, 160]]).pixels).toBe(0);
    const doc = mupdf.Document.openDocument(saved, "application/pdf");
    const page = doc.loadPage(0);
    let kept = 0;
    page.toStructuredText("preserve-images").walk({
      onImageBlock(_b, _t, image) {
        const pixels = image.toPixmap().getPixels();
        // Pixels still holding the original grey: the unmarked part of the picture.
        for (let i = 0; i < pixels.length; i += 3) {
          if (pixels[i] === 120) {
            kept++;
          }
        }
      },
    });
    doc.destroy();
    expect(kept).toBeGreaterThan(20);
    expect(kept).toBeLessThan(64);
  });
});

/** Every stream of a PDF's raw bytes, inflated where it is Flate compressed, plus the file as text. */
function everythingIn(bytes: Uint8Array): string {
  const latin = new TextDecoder("latin1").decode(bytes);
  const parts = [latin];
  for (const m of latin.matchAll(/stream\r?\n/g)) {
    const start = m.index + m[0].length;
    const end = latin.indexOf("endstream", start);
    if (end < 0) {
      continue;
    }
    try {
      parts.push(new TextDecoder("latin1").decode(inflateSync(bytes.subarray(start, end))));
    } catch {
      // Not Flate data (an image, or already plain): the file text above covers it.
    }
  }
  return parts.join("\n");
}

describe("the saved file of a redaction", () => {
  it("holds the redacted words nowhere: not found, not extracted, not in any revision or stream", () => {
    const original = textPdf();
    const engine = open(original.slice());
    engine.addAnnotation({ kind: "redact", page: 0, rect: boxOf(engine, "Bond") });
    engine.addAnnotation({ kind: "redact", page: 0, rect: boxOf(engine, "4417") });
    engine.applyRedactions();
    const saved = engine.save();

    // Reopened from scratch.
    const reopened = open(saved);
    for (const word of ["Bond", "4417"]) {
      expect(reopened.search(word).hits).toHaveLength(0);
    }
    expect(reopened.search("Secret agent").hits).toHaveLength(1);
    const text = pageText(saved);
    expect(text).not.toMatch(/Bond|4417/);
    expect(text).toContain("Secret agent");

    // Not as raw strings, inside any stream either.
    const all = everythingIn(saved);
    expect(all).not.toContain("Bond");
    expect(all).not.toContain("4417");
    expect(all).toContain("Secret agent");

    // One revision only: a full rewrite, so no earlier copy of the page is in the file.
    const raw = new TextDecoder("latin1").decode(saved);
    expect(raw.match(/startxref/g)).toHaveLength(1);
    expect(raw.match(/%%EOF/g)).toHaveLength(1);
    expect(raw).not.toMatch(/\/Prev\b/);
    expect(saved.length).not.toBe(original.length);
  });

  it("leaves no earlier revision even when the input already had several", () => {
    // An incrementally saved file: the first revision still holds the word.
    const base = open(textPdf());
    base.addAnnotation({
      kind: "rectangle",
      page: 0,
      rect: [300, 250, 350, 290],
      color: [1, 0, 0],
      width: 1,
    });
    const twoRevisions = base.save();
    expect(new TextDecoder("latin1").decode(twoRevisions).match(/startxref/g)?.length).toBe(2);

    const engine = open(twoRevisions);
    engine.addAnnotation({ kind: "redact", page: 0, rect: boxOf(engine, "Bond") });
    engine.applyRedactions();
    const saved = engine.save();
    const raw = new TextDecoder("latin1").decode(saved);
    expect(raw.match(/startxref/g)).toHaveLength(1);
    expect(everythingIn(saved)).not.toContain("Bond");
  });
});

describe("a scan with a hidden text layer", { timeout: 30_000 }, () => {
  // The page is a picture with invisible text (render mode 3) on top, each word stretched with
  // Tz. MuPDF's own redaction leaves some of those letters; ours takes them out.
  const scan = join(
    import.meta.dirname,
    "..",
    "..",
    "..",
    "fixtures",
    "third-party",
    "internet-archive",
    "scan-handwritten-letter-1900.pdf",
  );

  it("loses the redacted words from search, text and every stream, and keeps its neighbours", () => {
    const engine = open(new Uint8Array(readFileSync(scan)));
    for (const word of ["PRESBYTERIAN", "PITTSBURGH"]) {
      const hits = engine.search(word).hits;
      expect(hits).toHaveLength(1);
      engine.markForRedaction(hits.map((h) => ({ page: h.page, quads: h.quads })));
    }
    const result = engine.applyRedactions();
    expect(result.verification.areas).toBe(2);
    const saved = engine.save();

    const reopened = open(saved);
    for (const word of ["PRESBYTERIAN", "PITTSBURGH"]) {
      expect(reopened.search(word).hits).toHaveLength(0);
    }
    // The words around them are still there, and still found where they were.
    expect(reopened.search("SHADY").hits).toHaveLength(1);
    expect(reopened.search("CHURCH").hits).toHaveLength(1);
    const text = pageText(saved);
    expect(text).not.toMatch(/PRESBYTERIAN|PITTSBURGH/);
    expect(text).toContain("SHADY");

    // Not as a string in any stream, written as plain text or as hex.
    const all = everythingIn(saved);
    for (const word of ["PRESBYTERIAN", "PITTSBURGH"]) {
      expect(all).not.toContain(word);
      const hex = [...word]
        .map((c) => c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"))
        .join("");
      expect(all.toUpperCase()).not.toContain(hex);
    }
  });

  it("undoes cleanly", () => {
    const engine = open(new Uint8Array(readFileSync(scan)));
    const hits = engine.search("PRESBYTERIAN").hits;
    engine.markForRedaction(hits.map((h) => ({ page: h.page, quads: h.quads })));
    engine.applyRedactions();
    expect(engine.search("PRESBYTERIAN").hits).toHaveLength(0);
    engine.undo();
    expect(engine.search("PRESBYTERIAN").hits).toHaveLength(1);
  });
});

describe("finding patterns in a document", () => {
  /** A one-page PDF with these lines of text, from the top. */
  function linesPdf(lines: string[]): Uint8Array {
    const pdf = new mupdf.PDFDocument();
    try {
      const font = pdf.addSimpleFont(new mupdf.Font("Helvetica"));
      const fonts = pdf.newDictionary();
      fonts.put("F1", font);
      const resources = pdf.newDictionary();
      resources.put("Font", fonts);
      const content = lines
        .map((l, i) => `BT /F1 12 Tf 40 ${260 - i * 24} Td (${l}) Tj ET`)
        .join("\n");
      pdf.insertPage(-1, pdf.addPage([0, 0, 400, 300], 0, resources, content));
      return pdf.saveToBuffer("").asUint8Array().slice();
    } finally {
      pdf.destroy();
    }
  }

  const lines = [
    "Contact jane@example.com or +44 20 7946 0958",
    "Card 4111 1111 1111 1111 (not 4111 1111 1111 1112)",
    "IBAN GB82 WEST 1234 5698 7654 32 on 2024-03-15",
    "See https://example.com/page, version 1.2.3",
  ];

  it("finds each kind, with a box over exactly the matched text", () => {
    const engine = open(linesPdf(lines));
    const counts = Object.fromEntries(
      (["email", "phone", "iban", "card", "date", "url"] as const).map((k) => [
        k,
        engine.findPattern(k, findPatternMatches).hits.length,
      ]),
    );
    expect(counts).toEqual({ email: 1, phone: 1, iban: 1, card: 1, date: 1, url: 1 });
    // Marking the card's hit removes the card number and only that.
    const card = engine.findPattern("card", findPatternMatches).hits;
    engine.markForRedaction(card.map((h) => ({ page: h.page, quads: h.quads })));
    engine.applyRedactions();
    const text = pageText(engine.save());
    expect(text).not.toContain("4111 1111 1111 1111");
    expect(text).toContain("not 4111 1111 1111 1112");
    expect(text).toContain("jane@example.com");
  });

  it("redacts every kind in one go and leaves none of it in the saved file", () => {
    const engine = open(linesPdf(lines));
    for (const kind of ["email", "phone", "iban", "card", "date", "url"] as const) {
      const hits = engine.findPattern(kind, findPatternMatches).hits;
      engine.markForRedaction(hits.map((h) => ({ page: h.page, quads: h.quads })));
    }
    engine.applyRedactions();
    const saved = engine.save();
    const all = everythingIn(saved);
    for (const gone of ["jane@example.com", "7946", "GB82", "2024-03-15", "example.com/page"]) {
      expect(all, gone).not.toContain(gone);
    }
    expect(all).toContain("1112"); // the failed-Luhn near miss was not touched
    expect(all).toContain("1.2.3");
  });

  it("lists the pages it could not search, and still finds matches on the others", () => {
    // Page 2's pattern fills with itself, so MuPDF can't draw (or search) it safely.
    const bytes = rawPdf([
      "<</Type /Catalog /Pages 2 0 R>>",
      "<</Type /Pages /Kids [3 0 R 4 0 R] /Count 2>>",
      "<</Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Contents 5 0 R /Resources <</Font <</F1 7 0 R>>>>>>",
      "<</Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 6 0 R /Resources <</Pattern <</P 8 0 R>>>>>>",
      stream("", "BT /F1 12 Tf 40 200 Td (Mail jane@example.com) Tj ET"),
      stream("", "/Pattern cs /P scn 0 0 100 100 re f"),
      "<</Type /Font /Subtype /Type1 /BaseFont /Helvetica>>",
      stream(
        "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10 /Resources <</Pattern <</P 8 0 R>>>>",
        "/Pattern cs /P scn 0 0 10 10 re f",
      ),
    ]);
    const engine = open(bytes);
    const found = engine.findPattern("email", findPatternMatches);
    expect(found.hits).toHaveLength(1);
    expect(found.hits[0]?.page).toBe(0);
    expect(found.skippedPages).toEqual([1]);
    expect(open(createBlankPdf(2)).findPattern("email", findPatternMatches).skippedPages).toEqual(
      [],
    );
  });

  it("finds nothing in a document without text", () => {
    const engine = open(createBlankPdf(2));
    expect(engine.findPattern("email", findPatternMatches)).toEqual({
      hits: [],
      truncated: false,
      skippedPages: [],
    });
  });
});
