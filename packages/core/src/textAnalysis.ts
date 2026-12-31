// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reading a page for editing its text: its content streams, its glyphs and its lines.

import type * as mupdf from "mupdf";
import { ContentStreamError, parseContentStreams } from "./contentStream";
import type { Matrix6, Rect4 } from "./textGeometry";
import type { TextLineInfo } from "./textMatch";
import { describeLine, judgeLine, matchGlyphs, mergeLines, verticalStacks } from "./textMatch";
import type { PageLine } from "./textPage";
import { contentLines } from "./textPage";
import type { Glyph, ShowOp } from "./textWalk";
import { Unreadable, Walk } from "./textWalk";

/** Caps, so a hostile page can't make analysis take for ever. */
const MAX_STREAMS = 1000;

const MAX_STREAM_BYTES = 16 * 1024 * 1024;

const MAX_TOTAL_BYTES = 32 * 1024 * 1024;

/** Everything known about one page's text, for listing its lines and editing one. */
export interface PageAnalysis {
  /** Lines as listed: MuPDF's lines, with parts drawn by one operator joined up. */
  lines: PageLine[];
  /** MuPDF's lines as it found them, and which listed line each is part of. */
  raw: PageLine[];
  groupOf: number[];
  infos: TextLineInfo[];
  /** The show ops that draw each line (for editable lines). */
  lineOps: Map<number, ShowOp[]>;
  streams: { object: mupdf.PDFObject; bytes: Uint8Array }[];
  bounds: Rect4;
  /** Why nothing on the page can be edited, or null. */
  problem: string | null;
  /** The page's font resources: name to BaseFont. */
  fontNames: Map<string, string>;
  /** Every glyph the page's content draws, with the listed line it's part of (or -1). */
  glyphs: Glyph[];
  /** Boxes of what else is drawn (shapes, lines, images, form XObjects), and whether some were
   * left out because there were too many. */
  marks: Rect4[];
  marksFull: boolean;
  /** The page's paragraphs, worked out when first asked for (paragraphs.ts). */
  paragraphs?: unknown;
}

/** Read a page's text and work out which lines can be edited. */
export function analysePage(pdf: mupdf.PDFDocument, index: number): PageAnalysis {
  const page = pdf.loadPage(index);
  try {
    const pageBox = page.getBounds();
    const bounds: Rect4 = [pageBox[0], pageBox[1], pageBox[2], pageBox[3]];
    const transform = page.getTransform() as Matrix6;
    const raw = contentLines(page);
    const pageObj = pdf.findPage(index);
    const resources = pageObj.getInheritable("Resources");
    const analysis: PageAnalysis = {
      lines: raw,
      raw,
      groupOf: raw.map((_, i) => i),
      infos: [],
      lineOps: new Map(),
      streams: [],
      bounds,
      problem: null,
      fontNames: new Map(),
      glyphs: [],
      marks: [],
      marksFull: false,
    };
    const fonts = resources.isDictionary() ? resources.get("Font") : null;
    if (fonts?.isDictionary()) {
      fonts.forEach((_, name) => {
        const font = fonts.get(String(name));
        const base = font.isDictionary() ? font.get("BaseFont") : null;
        analysis.fontNames.set(String(name), base?.isName() ? base.asName() : "");
      });
    }
    let walk: Walk | null = null;
    try {
      analysis.streams = readStreams(pageObj);
      walk = new Walk(resources.isDictionary() ? resources : null, transform);
      const parsed = parseContentStreams(analysis.streams.map((s) => s.bytes));
      for (const { operation, stream } of parsed) {
        walk.step(operation, stream);
      }
    } catch (err) {
      if (!(err instanceof Unreadable || err instanceof ContentStreamError)) {
        throw err;
      }
      analysis.problem =
        err instanceof Unreadable && err.message
          ? err.message
          : "This page's drawing instructions couldn't be read, so its text can't be edited.";
      walk = null;
    }
    if (walk) {
      matchGlyphs(walk.glyphs, raw);
      const merged = mergeLines(raw, walk.ops);
      analysis.lines = merged.lines;
      analysis.groupOf = merged.groupOf;
      for (const g of walk.glyphs) {
        if (g.line >= 0) {
          g.line = merged.groupOf[g.line] as number;
        }
      }
      analysis.glyphs = walk.glyphs;
      analysis.marks = [...walk.marks, ...walk.forms];
      analysis.marksFull = walk.marksFull;
    }
    const lines = analysis.lines;
    const stacked = verticalStacks(lines);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] as PageLine;
      const verdict = analysis.problem
        ? { reason: analysis.problem, ops: [] }
        : judgeLine(walk as Walk, lines, i, stacked);
      if (verdict.reason === null) {
        analysis.lineOps.set(i, verdict.ops);
      }
      analysis.infos.push(describeLine(line, i, bounds, verdict.reason, verdict.ops));
    }
    return analysis;
  } finally {
    page.destroy();
  }
}

/**
 * The glyphs a page's content draws now, from its operators alone (no MuPDF text), or null if
 * the content can't be followed. Used to check an edit left every other glyph where it was.
 */
export function drawnGlyphs(pdf: mupdf.PDFDocument, index: number): Glyph[] | null {
  const page = pdf.loadPage(index);
  try {
    const pageObj = pdf.findPage(index);
    const resources = pageObj.getInheritable("Resources");
    const walk = new Walk(
      resources.isDictionary() ? resources : null,
      page.getTransform() as Matrix6,
    );
    const streams = readStreams(pageObj);
    for (const { operation, stream } of parseContentStreams(streams.map((s) => s.bytes))) {
      walk.step(operation, stream);
    }
    return walk.glyphs;
  } catch (err) {
    if (err instanceof Unreadable || err instanceof ContentStreamError) {
      return null;
    }
    throw err;
  } finally {
    page.destroy();
  }
}

export function readStreams(
  pageObj: mupdf.PDFObject,
): { object: mupdf.PDFObject; bytes: Uint8Array }[] {
  const contents = pageObj.get("Contents");
  const objects: mupdf.PDFObject[] = [];
  if (contents.isArray()) {
    if (contents.length > MAX_STREAMS) {
      throw new Unreadable("This page has too many content streams to edit.");
    }
    for (let i = 0; i < contents.length; i++) {
      objects.push(contents.get(i));
    }
  } else if (!contents.isNull()) {
    objects.push(contents);
  }
  let total = 0;
  return objects.map((object) => {
    if (!object.isStream()) {
      throw new Unreadable("This page's content can't be read, so its text can't be edited.");
    }
    const buffer = object.readStream();
    try {
      const bytes = buffer.asUint8Array().slice();
      total += bytes.length;
      if (bytes.length > MAX_STREAM_BYTES || total > MAX_TOTAL_BYTES) {
        throw new Unreadable("This page's content is too large to edit.");
      }
      return { object, bytes };
    } finally {
      buffer.destroy();
    }
  });
}
