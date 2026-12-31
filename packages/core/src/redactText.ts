// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Taking out the letters MuPDF's redaction leaves behind. MuPDF removes text by where it thinks
// each glyph is, and it gets that wrong for some text: a scan's hidden text layer (render mode
// 3) whose letters are stretched with horizontal scaling (Tz), for one. The letters stay in the
// file, invisible, under the black box, and a text search finds them.
//
// This follows the page's drawing instructions the way text editing does (textWalk.ts), which
// knows every text state (font size, Tz, Tc, Tw, rise, the transformation), works out where each
// glyph really lands, and rewrites each text-showing operator that has a glyph in a redacted
// area as a TJ array with those glyphs replaced by a move the width of the glyph. The text
// around them stays exactly where it was. It runs after MuPDF's own pass, so it only sees what
// that pass missed, and the check after redaction still has the last word.

import type * as mupdf from "mupdf";
import { ContentStreamError, parseContentStreams } from "./contentStream";
import { readStreams } from "./textAnalysis";
import type { EditMap } from "./textDraw";
import { addEdit, linePrefix, showItems } from "./textDraw";
import type { Matrix6, Rect4 } from "./textGeometry";
import type { Item, Marked, ShowOp } from "./textWalk";
import { Unreadable, Walk } from "./textWalk";
import { splice } from "./textWrite";

/** How far a glyph's box reaches above and below its baseline, in font sizes. */
const ASCENT = 0.85;
const DESCENT = 0.25;

/** What a pass over a page found. */
export interface TextRemoval {
  /** Glyphs taken out. */
  removed: number;
  /** Replaces the page's /Contents when something was removed. */
  contents: mupdf.PDFObject | null;
}

function overlaps(a: Rect4, b: Rect4): boolean {
  return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
}

/** A glyph's box in page space: its advance along the baseline, up by the ascent, down by the descent. */
function glyphBox(op: ShowOp, g: { x: number; y: number; ex: number; ey: number }): Rect4 | null {
  const trm = op.trm as Matrix6 | null;
  if (!trm) {
    return null;
  }
  // Text space's "up" (one font size) as it lands on the page.
  const up: [number, number] = [trm[2], trm[3]];
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [px, py] of [
    [g.x, g.y],
    [g.ex, g.ey],
  ] as const) {
    for (const k of [ASCENT, -DESCENT]) {
      xs.push(px + up[0] * k);
      ys.push(py + up[1] * k);
    }
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/**
 * Remove every glyph the page draws whose box overlaps one of `areas` (page space, y down), by
 * rewriting its text-showing operators. Nothing on the page changes yet: the new streams are
 * created and handed back for the caller to put in. Returns null when the page's drawing
 * instructions can't be followed (the check afterwards will then say what is left).
 */
export function removeTextInAreas(
  pdf: mupdf.PDFDocument,
  pageObj: mupdf.PDFObject,
  transform: Matrix6,
  areas: readonly Rect4[],
): TextRemoval | null {
  let walk: Walk;
  let streams: { object: mupdf.PDFObject; bytes: Uint8Array }[];
  try {
    streams = readStreams(pageObj);
    const resources = pageObj.getInheritable("Resources");
    walk = new Walk(resources.isDictionary() ? resources : null, transform);
    for (const { operation, stream } of parseContentStreams(streams.map((s) => s.bytes))) {
      walk.step(operation, stream);
    }
  } catch (err) {
    if (err instanceof Unreadable || err instanceof ContentStreamError) {
      return null;
    }
    throw err;
  }

  const edits: EditMap = new Map();
  const doomedMarks = new Set<Marked>();
  let removed = 0;
  for (const op of walk.ops) {
    if (!op.known) {
      continue;
    }
    const doomed = new Set<Item>();
    for (const item of op.items) {
      if (!("glyph" in item)) {
        continue;
      }
      const box = glyphBox(op, item.glyph);
      if (box && areas.some((a) => overlaps(box, a))) {
        doomed.add(item);
      }
    }
    if (doomed.size === 0) {
      continue;
    }
    removed += doomed.size;
    // Same items, with each doomed glyph as a move of its own width.
    const kept = op.items.map((item): Item => {
      if (!doomed.has(item)) {
        return item;
      }
      return { value: (-item.tx * 1000) / (op.fs * op.th), tx: item.tx };
    });
    const prefix = linePrefix(op);
    addEdit(edits, op, `${prefix}[${showItems(kept)}] TJ`);
    for (const m of op.marked) {
      if (m.actualText) {
        doomedMarks.add(m);
      }
    }
  }
  if (removed === 0) {
    return { removed: 0, contents: null };
  }
  // Marked content that gives the old words as "actual text" would still read as them.
  for (const m of doomedMarks) {
    if (!m.end) {
      return null;
    }
    addEdit(edits, m.begin, "");
    addEdit(edits, m.end, "");
  }
  for (const list of edits.values()) {
    list.sort((a, b) => a.start - b.start);
    for (let i = 1; i < list.length; i++) {
      if ((list[i] as { start: number }).start < (list[i - 1] as { end: number }).end) {
        return null;
      }
    }
  }

  const replaced = new Map<number, mupdf.PDFObject>();
  for (const [s, list] of edits) {
    const original = (streams[s] as { bytes: Uint8Array }).bytes;
    replaced.set(s, pdf.addStream(splice(original, list), pdf.newDictionary()));
  }
  const old = pageObj.get("Contents");
  let contents: mupdf.PDFObject;
  if (old.isArray()) {
    contents = pdf.newArray();
    for (let i = 0; i < old.length; i++) {
      contents.push(replaced.get(i) ?? old.get(i));
    }
  } else {
    contents = replaced.get(0) ?? old;
  }
  return { removed, contents };
}
