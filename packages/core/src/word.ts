// SPDX-License-Identifier: AGPL-3.0-or-later
//
// PDF to Word (.docx) or OpenDocument text (.odt), with MuPDF's own DOCX/ODT writer (our
// build includes it: packages/mupdf). Labelled "beta" in the app: the writer finds paragraphs
// and keeps text, fonts, sizes and pictures (not text colours), but tables and complicated
// layouts come out as plain paragraphs or are only approximated.
//
// It runs in the engine's worker, a page at a time (WordWriter.writePage), so the app can show
// progress and stop between pages. Each page is drawn through a device of our own on its way
// to the writer, which passes on what the writer uses (text, lines and shapes, pictures) with
// one change: pictures are passed on as PNG. The writer copies a picture's data as the PDF
// stores it, which Word only understands when it's a JPEG: a Flate, CCITT, JBIG2, JPEG 2000 or
// raw picture would become a part Word and LibreOffice can't show. So every picture is drawn
// into a fresh pixmap (grey or RGB, on white) and passed on as a PNG, which also brings the
// stencil masks of black-and-white scans, which the writer skips, along.
//
// Then the package is tidied (tidyWordPackage): font sizes in a Word file are written with
// decimals, which the format doesn't allow and Word can refuse; line breaks in a Word file are
// written inside the text, where the format doesn't allow them either; pictures have no size in a
// Word file and the wrong one in an OpenDocument file, so each gets the size its PNG's
// resolution gives (its size on the PDF page, fitted to a page); an OpenDocument file has
// Word's own markup for line breaks and alignment in its text, which makes it invalid XML, so
// it's turned into OpenDocument's; and an OpenDocument file's `mimetype` part must come first,
// uncompressed.
//
// Lines of Hebrew and Arabic are put in reading order on the way to the writer, and their
// paragraphs marked as read from right to left afterwards (wordRtl.ts).
//
// MuPDF.js devices can't pass on the structure of tagged PDFs, which the writer then doesn't see.
// (MuPDF.js passes colours to a device as plain arrays; its own devices take the same.)

import * as mupdf from "mupdf";
import type { ReadingTools } from "./scripts";
import type { LineChanges } from "./wordRtl";
import {
  readingOrderOf,
  rightToLeftOpenDocument,
  rightToLeftWord,
  withLigaturesClosed,
} from "./wordRtl";
import type { ZipEntry } from "./zip";
import { crc32, deflate, inflatePart, readZip, zipFiles } from "./zip";

export type WordFormat = "docx" | "odt";

/**
 * The biggest document made. It's held in the worker's memory (twice while it's tidied), and
 * so are the pictures in it until it's written: pictures past this stop the conversion early.
 */
export const MAX_WORD_BYTES = 256 * 1024 * 1024;
/**
 * Each picture is drawn at its own resolution up to this many pixels (an A4 page scanned in
 * colour at 400 dpi), and scaled down beyond. 48 MB as an RGB pixmap.
 */
export const MAX_IMAGE_PIXELS = 16_000_000;

/** The part with the text, which every such document has. */
const MAIN_PART: Record<WordFormat, string> = {
  docx: "word/document.xml",
  odt: "content.xml",
};

/** Why a conversion failed, as a code the app turns into a message. */
export type WordErrorCode = "password" | "no-pages" | "too-large" | "failed";

export class WordError extends Error {
  constructor(
    readonly code: WordErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "WordError";
  }
}

/**
 * The size to draw a `width` × `height` picture at: the same, or scaled down to at most
 * MAX_IMAGE_PIXELS. Undefined for an empty picture. A very thin picture keeps at least one
 * pixel across, and its length is then cut to stay within the limit.
 */
export function pictureSize(width: number, height: number): [number, number] | undefined {
  if (!(width >= 1 && height >= 1)) {
    return undefined;
  }
  const pixels = width * height;
  if (pixels <= MAX_IMAGE_PIXELS) {
    return [width, height];
  }
  const scale = Math.sqrt(MAX_IMAGE_PIXELS / pixels);
  const w = Math.max(1, Math.floor(width * scale));
  const h = Math.max(1, Math.floor(height * scale));
  const most = (across: number) => Math.floor(MAX_IMAGE_PIXELS / across);
  return w >= h ? [Math.min(w, most(h)), h] : [w, Math.min(h, most(w))];
}

/**
 * Draws a picture, with `draw`, into a white `w` × `h` pixmap, and returns it as a PNG. With
 * `placed`, its size on the page in points, the PNG's resolution says that size, which is how
 * a Word document gets it (see addPictureSizes).
 */
export function pictureAsPng(
  w: number,
  h: number,
  grey: boolean,
  draw: (device: mupdf.Device, unit: mupdf.Matrix) => void,
  placed?: [number, number],
): Uint8Array {
  const colorspace = grey ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB;
  const pixmap = new mupdf.Pixmap(colorspace, [0, 0, w, h], false);
  try {
    pixmap.clear(255);
    const device = new mupdf.DrawDevice(mupdf.Matrix.identity, pixmap);
    try {
      // A picture fills the unit square; this stretches it over the whole pixmap, upright.
      draw(device, mupdf.Matrix.scale(w, h));
      device.close();
    } finally {
      device.destroy();
    }
    const png = pixmap.asPNG();
    if (placed && placed[0] > 0 && placed[1] > 0) {
      // Pixels per metre, as exactly as the PNG allows. Not with setResolution, which keeps
      // whole dots per inch: a small picture stretched over a large area would get 0.
      const perMetre = (pixels: number, points: number) =>
        Math.max(1, Math.round(pixels / ((points / 72) * 0.0254)));
      setPngResolution(png, perMetre(w, placed[0]), perMetre(h, placed[1]));
    }
    return png;
  } finally {
    pixmap.destroy();
  }
}

/** Sets the resolution in a PNG's `pHYs` chunk, which MuPDF always writes, in place. */
function setPngResolution(png: Uint8Array, ppmX: number, ppmY: number): void {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  for (let at = 8; at + 8 <= png.length; ) {
    const length = view.getUint32(at);
    const type = view.getUint32(at + 4);
    if (type === 0x49_44_41_54) {
      return; // IDAT: pHYs comes before it
    }
    if (type === 0x70_48_59_73 && length === 9 && at + 21 <= png.length) {
      view.setUint32(at + 8, ppmX);
      view.setUint32(at + 12, ppmY);
      png[at + 16] = 1; // metres
      view.setUint32(at + 17, crc32(png.subarray(at + 4, at + 17)));
      return;
    }
    at += 12 + length;
  }
}

/** What happened while pages were drawn, for the whole document. */
interface Outcome {
  /** The first error the writer gave: the conversion failed. */
  error?: string;
  /** The pictures made so far are bigger than the biggest document allowed. */
  tooBig: boolean;
  /** Pictures that couldn't be read (damaged) and were left out. */
  skippedImages: number;
  /** The size of the PNG pictures passed on. */
  imageBytes: number;
}

/**
 * The device a page is drawn through on its way to the writer's device (`target`). MuPDF
 * calls it from C, where an error can't be thrown back, so errors are kept in `outcome`.
 * `changes` are the page's lines read from right to left, if it has any.
 */
function toWordDevice(target: mupdf.Device, outcome: Outcome, changes?: LineChanges): mupdf.Device {
  // For each clip MuPDF has open on this device: whether it was passed on to the writer (text
  // used as a clip, which the writer reads as text), so only those are closed there.
  const clips: boolean[] = [];
  const going = () => !outcome.tooBig && outcome.error === undefined;
  const pass = (call: () => void) => {
    if (!going()) {
      return;
    }
    try {
      call();
    } catch (err) {
      outcome.error ??= err instanceof Error ? err.message : String(err);
    }
  };
  /** Passes on a text, or what `changes` has instead of it, with its ligatures closed up. */
  const passText = (
    text: mupdf.Text,
    ctm: mupdf.Matrix,
    call: (text: mupdf.Text, ctm: mupdf.Matrix) => void,
  ) =>
    pass(() => {
      const changed = changes?.apply(text, ctm) ?? withLigaturesClosed(text, ctm);
      if (!changed) {
        return call(text, ctm);
      }
      try {
        call(changed, mupdf.Matrix.identity);
      } finally {
        changed.destroy();
      }
    });
  const picture = (
    image: mupdf.Image,
    grey: boolean,
    draw: (device: mupdf.Device, unit: mupdf.Matrix) => void,
    ctm: mupdf.Matrix,
    alpha: number,
  ) => {
    if (!going()) {
      return;
    }
    const size = pictureSize(image.getWidth(), image.getHeight());
    if (!size) {
      return;
    }
    let png: Uint8Array;
    let passed: mupdf.Image;
    // Its size on the page: the unit square through `ctm`.
    const placed: [number, number] = [Math.hypot(ctm[0], ctm[1]), Math.hypot(ctm[2], ctm[3])];
    try {
      png = pictureAsPng(size[0], size[1], grey, draw, placed);
      passed = new mupdf.Image(png);
    } catch {
      outcome.skippedImages++;
      return;
    }
    try {
      outcome.imageBytes += png.length;
      if (outcome.imageBytes > MAX_WORD_BYTES) {
        outcome.tooBig = true;
        return;
      }
      pass(() => target.fillImage(passed, ctm, alpha));
    } finally {
      passed.destroy();
    }
  };
  const grey = (colorspace: mupdf.ColorSpace | null) => colorspace?.isGray() ?? false;
  // MuPDF.js keeps a reference to each path, text, stroke and colour space it hands a callback
  // and leaves it for the garbage collector, which a long export outruns: each callback
  // releases them when done. (destroy() on a colour space MuPDF keeps for good is harmless.)
  const using = <T>(objects: { destroy(): void }[], call: () => T): T => {
    try {
      return call();
    } finally {
      for (const object of objects) {
        object.destroy();
      }
    }
  };
  // Images it hands over without a reference of its own (MuPDF.js 1.28.1), yet the wrapper
  // drops one when it's collected, which could free a picture the page still uses: so the
  // wrapper is kept from dropping it, and never destroyed here.
  const borrowed = (image: mupdf.Image): mupdf.Image => {
    (
      mupdf.Image as unknown as { _finalizer?: FinalizationRegistry<number> }
    )._finalizer?.unregister(image);
    return image;
  };
  return new mupdf.Device({
    fillPath: (path, evenOdd, ctm, colorspace, color, alpha) =>
      using([path, colorspace], () =>
        pass(() => target.fillPath(path, evenOdd, ctm, colorspace, color as mupdf.Color, alpha)),
      ),
    strokePath: (path, stroke, ctm, colorspace, color, alpha) =>
      using([path, stroke, colorspace], () =>
        pass(() => target.strokePath(path, stroke, ctm, colorspace, color as mupdf.Color, alpha)),
      ),
    clipPath: (path) => using([path], () => clips.push(false)),
    clipStrokePath: (path, stroke) => using([path, stroke], () => clips.push(false)),
    fillText: (text, ctm, colorspace, color, alpha) =>
      using([text, colorspace], () =>
        passText(text, ctm, (t, m) =>
          target.fillText(t, m, colorspace, color as mupdf.Color, alpha),
        ),
      ),
    strokeText: (text, stroke, ctm, colorspace, color, alpha) =>
      using([text, stroke, colorspace], () =>
        passText(text, ctm, (t, m) =>
          target.strokeText(t, stroke, m, colorspace, color as mupdf.Color, alpha),
        ),
      ),
    clipText: (text, ctm) =>
      using([text], () => {
        const passed = going();
        passText(text, ctm, (t, m) => target.clipText(t, m));
        clips.push(passed);
      }),
    clipStrokeText: (text, stroke, ctm) =>
      using([text, stroke], () => {
        const passed = going();
        passText(text, ctm, (t, m) => target.clipStrokeText(t, stroke, m));
        clips.push(passed);
      }),
    ignoreText: (text, ctm) =>
      using([text], () => passText(text, ctm, (t, m) => target.ignoreText(t, m))),
    fillImage: (image, ctm, alpha) => {
      borrowed(image);
      picture(
        image,
        grey(image.getColorSpace()),
        (device, unit) => device.fillImage(image, unit, 1),
        ctm,
        alpha,
      );
    },
    fillImageMask: (image, ctm, colorspace, color, alpha) => {
      borrowed(image);
      using([colorspace], () =>
        picture(
          image,
          colorspace.isGray(),
          (device, unit) => device.fillImageMask(image, unit, colorspace, color as mupdf.Color, 1),
          ctm,
          alpha,
        ),
      );
    },
    clipImageMask: (image) => {
      borrowed(image);
      clips.push(false);
    },
    popClip: () => {
      if (clips.pop() === true) {
        pass(() => target.popClip());
      }
    },
    beginMask: (_area, _luminosity, colorspace) => using([colorspace], () => clips.push(false)),
  });
}

/**
 * A conversion of one PDF, a page at a time. The PDF is a copy of the chosen pages (the
 * engine's pagesForConversion), opened here on its own. Call destroy() when done or stopped.
 */
export class WordWriter {
  readonly pageCount: number;
  private readonly doc: mupdf.Document;
  private readonly buffer = new mupdf.Buffer();
  private readonly writer: mupdf.DocumentWriter;
  private readonly outcome: Outcome = { tooBig: false, skippedImages: 0, imageBytes: 0 };
  private next = 0;
  private closed = false;

  constructor(
    pdf: Uint8Array,
    readonly format: WordFormat,
    /** From the engine (PdfEngine.readingTools). */
    private readonly tools: ReadingTools,
  ) {
    if (format !== "docx" && format !== "odt") {
      throw new Error(`Unknown format: ${format}`);
    }
    this.doc = mupdf.Document.openDocument(pdf, "application/pdf");
    try {
      if (this.doc.needsPassword()) {
        throw new WordError("password", "The PDF is protected with a password.");
      }
      this.pageCount = this.doc.countPages();
      if (this.pageCount <= 0) {
        throw new WordError("no-pages", "The PDF has no pages.");
      }
      this.writer = new mupdf.DocumentWriter(this.buffer, format, "");
    } catch (err) {
      this.destroy();
      throw err;
    }
  }

  /** Pages written so far. */
  get pagesDone(): number {
    return this.next;
  }

  /** Pictures left out because they couldn't be read. */
  get skippedImages(): number {
    return this.outcome.skippedImages;
  }

  /** Writes the next page; returns the number written so far. */
  writePage(): number {
    if (this.next >= this.pageCount) {
      throw new Error("All the pages are written already");
    }
    const page = this.doc.loadPage(this.next);
    let changes: LineChanges | undefined;
    try {
      try {
        changes = readingOrderOf(page, this.tools);
      } catch {} // written as it's drawn, then
      // The writer keeps its own reference to its page device; this one is released here.
      const target = this.writer.beginPage(page.getBounds());
      try {
        const device = toWordDevice(target, this.outcome, changes);
        try {
          // A page MuPDF can only partly read still gives what it could read, as on screen.
          try {
            page.run(device, mupdf.Matrix.identity);
          } catch {}
          device.close();
        } finally {
          device.destroy();
        }
        this.writer.endPage();
      } finally {
        target.destroy();
      }
    } finally {
      page.destroy();
    }
    if (this.outcome.tooBig) {
      throw tooLarge();
    }
    if (this.outcome.error !== undefined) {
      throw new WordError("failed", `The Word document couldn't be made: ${this.outcome.error}`);
    }
    return ++this.next;
  }

  /** Once every page is written: the document, tidied. */
  async finish(): Promise<Uint8Array> {
    if (this.next < this.pageCount) {
      throw new Error("Not all the pages are written yet");
    }
    this.writer.close();
    this.closed = true;
    const written = this.buffer.asUint8Array().slice();
    this.buffer.destroy();
    if (written.length > MAX_WORD_BYTES) {
      throw tooLarge();
    }
    const tidied = await tidyWordPackage(written, this.format);
    if (tidied.length > MAX_WORD_BYTES) {
      throw tooLarge();
    }
    return tidied;
  }

  destroy(): void {
    if (!this.closed) {
      try {
        this.writer?.close();
      } catch {}
      this.closed = true;
    }
    this.writer?.destroy();
    this.buffer.destroy();
    this.doc.destroy();
  }
}

function tooLarge(): WordError {
  return new WordError(
    "too-large",
    "The Word document would be too large. Choose fewer pages, or pages with fewer pictures.",
  );
}

/**
 * `<w:sz w:val="39.980000"/>` → `<w:sz w:val="40"/>`, and the same for `w:szCs`: sizes are in
 * half points, and the format only allows whole numbers there. Anything else, and a value
 * that isn't a number, is left as it is.
 */
export function wholeFontSizes(xml: string): string {
  return xml.replace(/(<w:sz(?:Cs)? w:val=")([^"]*)"/g, (whole, prefix: string, value: string) => {
    const size = Number(value);
    if (!value.includes(".") || !Number.isFinite(size)) {
      return whole;
    }
    return `${prefix}${Math.min(Math.max(Math.round(size), 1), 3276)}"`;
  });
}

/**
 * `<w:t>one<w:br/>two</w:t>` → `<w:t>one</w:t><w:br/><w:t>two</w:t>`: MuPDF's writer puts line
 * breaks inside the text, but the format only allows them beside it, in the same run.
 * LibreOffice leaves out the ones inside, which runs lines together.
 */
export function breaksOutsideText(xml: string): string {
  return xml.replace(
    /(<w:t(?:\s[^>]*)?>)([^<]*(?:<w:br\/>[^<]*)+)<\/w:t>/g,
    (_text, open, inside) =>
      (inside as string)
        .split("<w:br/>")
        .map((line) => (line ? `${open}${line}</w:t>` : ""))
        .join("<w:br/>"),
  );
}

/** A PNG's size in pixels, and its resolution in pixels per metre (0 when it doesn't say). */
export function pngSize(png: Uint8Array): { w: number; h: number; ppmX: number; ppmY: number } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  if (png.length < 24 || view.getUint32(12) !== 0x49_48_44_52) {
    throw new Error("Not a PNG");
  }
  const size = { w: view.getUint32(16), h: view.getUint32(20), ppmX: 0, ppmY: 0 };
  // The chunks up to the picture data, which pHYs must come before; unit 1 is the metre.
  for (let at = 8; at + 8 <= png.length; ) {
    const length = view.getUint32(at);
    const type = view.getUint32(at + 4);
    if (type === 0x49_44_41_54) {
      break; // IDAT
    }
    if (type === 0x70_48_59_73 && length === 9 && at + 17 <= png.length && png[at + 16] === 1) {
      size.ppmX = view.getUint32(at + 8);
      size.ppmY = view.getUint32(at + 12);
    }
    at += 12 + length;
  }
  return size;
}

/**
 * The most room a picture gets, in points: the text area of an A4 or US Letter page with
 * one-inch margins (6.25 × 9 inches). MuPDF's writer sets no page size, so the document has
 * the word processor's own, and a full-page scan placed at its PDF size would run off it.
 */
export const MAX_PICTURE_POINTS: readonly [number, number] = [450, 648];

/** A picture's size in points, from its pixels and resolution, made small enough to fit. */
export function pictureSizeOnPage(png: ReturnType<typeof pngSize>): [number, number] {
  // 96 pixels an inch, as word processors assume, when the PNG doesn't say.
  const points = (pixels: number, ppm: number) =>
    (pixels / (ppm > 0 ? ppm : 96 / 0.0254)) * (72 / 0.0254);
  const w = points(png.w, png.ppmX);
  const h = points(png.h, png.ppmY);
  const scale = Math.min(1, MAX_PICTURE_POINTS[0] / w, MAX_PICTURE_POINTS[1] / h);
  return [w * scale, h * scale];
}

/** Word's lengths (English Metric Units) per point. */
const EMU_PER_POINT = 12_700;

/**
 * Gives each picture in a Word text part its size, which MuPDF's writer leaves out (its
 * `wp:extent` and `a:ext` are commented out), though the format requires both: without them
 * LibreOffice shows a dot, and Word may refuse the document. `sizes` maps a picture's
 * relationship id (`rId11`) to its size in points. A picture that already has a size, or
 * whose size isn't known, is left as it is.
 */
export function addPictureSizes(
  xml: string,
  sizes: ReadonlyMap<string, readonly [number, number]>,
): string {
  return xml.replace(/<wp:inline\b[^>]*>[\s\S]*?<\/wp:inline>/g, (inline) => {
    if (inline.includes("<wp:extent")) {
      return inline;
    }
    const id = /<a:blip\b[^>]*\br:embed="([^"]+)"/.exec(inline)?.[1];
    const size = id === undefined ? undefined : sizes.get(id);
    if (!size) {
      return inline;
    }
    const cx = Math.max(1, Math.round(size[0] * EMU_PER_POINT));
    const cy = Math.max(1, Math.round(size[1] * EMU_PER_POINT));
    return inline
      .replace(/^<wp:inline\b[^>]*>/, (open) => `${open}<wp:extent cx="${cx}" cy="${cy}"/>`)
      .replace(/<a:off\b[^>]*\/>(?!\s*<a:ext\b)/, (off) => `${off}<a:ext cx="${cx}" cy="${cy}"/>`);
  });
}

/**
 * Gives each picture in an OpenDocument text part the size its PNG says: MuPDF's writer
 * takes its pixels for points, so a 150 dpi scan comes out twice its size. `sizes` maps a
 * picture's part name (`Pictures/image11.png`) to its size in points.
 */
export function fixFrameSizes(
  xml: string,
  sizes: ReadonlyMap<string, readonly [number, number]>,
): string {
  return xml.replace(
    /(<draw:frame\b[^>]*>)(\s*<draw:image\b[^>]*\bxlink:href="([^"]+)")/g,
    (whole, frame: string, image: string, href: string) => {
      const size = sizes.get(href);
      if (!size) {
        return whole;
      }
      const length = (points: number) => `${Math.max(0.01, Math.round(points * 100) / 100)}pt`;
      const sized = frame
        .replace(/\bsvg:width="[^"]*"/, `svg:width="${length(size[0])}"`)
        .replace(/\bsvg:height="[^"]*"/, `svg:height="${length(size[1])}"`);
      return sized + image;
    },
  );
}

/** Word's names for how a paragraph is aligned, and OpenDocument's. */
const ALIGNMENTS: ReadonlyMap<string, string> = new Map([
  ["left", "left"],
  ["center", "center"],
  ["right", "right"],
  ["both", "justify"],
]);

/**
 * Turns the Word markup MuPDF's writer leaves in an OpenDocument text part into OpenDocument's.
 * The part doesn't declare the `w:` prefix, so with it the file isn't valid XML:
 * - `<w:br/>` becomes a line break; just leaving it out would run lines together.
 * - `<w:pPr><w:jc w:val="both"/></w:pPr>`, a paragraph's alignment, becomes a paragraph style.
 * - Any other `w:` tag is left out, keeping what's inside it.
 * Only real tags match: a `<` in the document's own text is written as `&lt;`.
 *
 * Also moves the writer's table styles, which it puts just after the list of styles, into it:
 * the format allows no styles between that list and the text.
 */
export function withoutWordMarkup(xml: string): string {
  const end = "</office:automatic-styles>";
  const used = new Set<string>();
  const text = xml
    .replace(/<\/office:automatic-styles>((?:\s*<style:style\b[^>]*\/>)+)/, `$1${end}`)
    .replace(/<text:p><w:pPr><w:jc w:val="([^"]*)"\/><\/w:pPr>/g, (_whole, value: string) => {
      const align = ALIGNMENTS.get(value);
      if (!align) {
        return "<text:p>";
      }
      used.add(align);
      return `<text:p text:style-name="align.${align}">`;
    })
    .replace(/<w:br\b[^>]*\/>/g, "<text:line-break/>")
    .replace(/<\/?w:[^>]*>/g, "");
  const styles = [...used].map(
    (align) =>
      `<style:style style:name="align.${align}" style:family="paragraph" style:parent-style-name="Standard"><style:paragraph-properties fo:text-align="${align}"/></style:style>`,
  );
  return text.replace(end, `${styles.join("")}${end}`);
}

/** The sizes on the page of the PNG pictures among `parts`, in points, by part name. */
async function pictureSizes(
  parts: ReturnType<typeof readZip>,
): Promise<Map<string, [number, number]>> {
  const sizes = new Map<string, [number, number]>();
  for (const part of parts) {
    if (!/^(word\/media|Pictures)\/[^/]+\.png$/.test(part.name)) {
      continue;
    }
    try {
      sizes.set(part.name, pictureSizeOnPage(pngSize(await inflatePart(part, MAX_WORD_BYTES))));
    } catch {}
  }
  return sizes;
}

/** A Word package's pictures, by relationship id, from the part names in `sizes`. */
async function byRelationship(
  parts: ReturnType<typeof readZip>,
  sizes: ReadonlyMap<string, [number, number]>,
): Promise<Map<string, [number, number]>> {
  const ids = new Map<string, [number, number]>();
  const rels = parts.find((part) => part.name === "word/_rels/document.xml.rels");
  if (!rels) {
    return ids;
  }
  const xml = new TextDecoder().decode(await inflatePart(rels, MAX_WORD_BYTES));
  for (const relationship of xml.match(/<Relationship\b[^>]*>/g) ?? []) {
    const id = /\bId="([^"]+)"/.exec(relationship)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(relationship)?.[1];
    const size = target === undefined ? undefined : sizes.get(`word/${target}`);
    if (id && size) {
      ids.set(id, size);
    }
  }
  return ids;
}

/**
 * Small fixes to the package MuPDF's writer makes, which is also the check that it's
 * complete (the writer reports nothing when writing fails):
 * - Pictures get their size on the page, made to fit (addPictureSizes, fixFrameSizes).
 * - Word: whole font sizes in the text part (wholeFontSizes), and line breaks beside the text
 *   instead of inside it (breaksOutsideText).
 * - OpenDocument: no Word markup in the text part (withoutWordMarkup).
 * - Paragraphs read from right to left are marked so (wordRtl.ts).
 * - OpenDocument: the `mimetype` part first, uncompressed, so programs can tell what the file
 *   is from its first bytes; MuPDF writes it fourth.
 * Every other part is copied as it is, still compressed.
 */
export async function tidyWordPackage(pkg: Uint8Array, format: WordFormat): Promise<Uint8Array> {
  let parts: ReturnType<typeof readZip>;
  try {
    parts = readZip(pkg);
  } catch {
    throw new WordError("failed", "The Word document couldn't be made: it came out incomplete.");
  }
  const main = parts.find((part) => part.name === MAIN_PART[format]);
  if (!main) {
    throw new WordError("failed", "The Word document couldn't be made: it came out incomplete.");
  }
  const raw = (part: (typeof parts)[number]): ZipEntry =>
    part.method === 0
      ? { name: part.name, bytes: part.data, crc: part.crc }
      : { name: part.name, bytes: part.data, crc: part.crc, inflatedSize: part.size };
  // Reading the text part in full checks it isn't cut short.
  const text = new TextDecoder().decode(await inflatePart(main, MAX_WORD_BYTES));
  const sizes = await pictureSizes(parts);
  const xml =
    format === "docx"
      ? addPictureSizes(
          breaksOutsideText(rightToLeftWord(wholeFontSizes(text))),
          await byRelationship(parts, sizes),
        )
      : fixFrameSizes(rightToLeftOpenDocument(withoutWordMarkup(text)), sizes);
  const fixed = new TextEncoder().encode(xml);
  const deflated = await deflate(fixed);
  const tidied = parts.map(
    (part): ZipEntry =>
      part === main
        ? { name: part.name, bytes: deflated, crc: crc32(fixed), inflatedSize: fixed.length }
        : raw(part),
  );
  if (format === "docx") {
    return zipFiles(tidied);
  }
  const mimetype = parts.find((part) => part.name === "mimetype");
  const first: ZipEntry[] = mimetype
    ? [{ name: "mimetype", bytes: await inflatePart(mimetype, 1024) }]
    : [];
  return zipFiles([...first, ...tidied.filter((entry) => entry.name !== "mimetype")]);
}
