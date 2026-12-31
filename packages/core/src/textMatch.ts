// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Tying a page's lines to the operators that draw them: glyphs are matched to MuPDF's characters
// by position, and each line is judged. When anything is uncertain, the line is refused with a
// reason rather than risk the page.

import {
  ARABIC,
  CJK,
  isolatedForm,
  needsShaping,
  RTL,
  shapeArabic,
  toLogical,
  unshapeArabic,
} from "./scripts";
import type { FontStyle } from "./textFonts";
import { readableFontName } from "./textFonts";
import type { Matrix6, Rect4 } from "./textGeometry";
import { contains, overlaps, readingRotation, rectToFrame, toFrame } from "./textGeometry";
import type { PageChar, PageLine } from "./textPage";
import type { Glyph, Item, ShowOp, Walk } from "./textWalk";

/** A line of text on a page, as the Edit text tool shows it. */
export interface TextLineInfo {
  /** Its position in the page's list; pass it back with `text` to edit it. */
  id: number;
  text: string;
  /** Its box in points from the page's top-left corner as shown. */
  rect: Rect4;
  /** Which way it reads as shown: 0 is left to right, upright; 90 is downwards; and so on. */
  rotation: 0 | 90 | 180 | 270;
  /** Font size in points as shown. */
  size: number;
  /** The font's name, e.g. "DejaVu Sans Bold". */
  font: string;
  bold: boolean;
  italic: boolean;
  serif: boolean;
  mono: boolean;
  /** Text colour as red, green and blue from 0 to 1. */
  color: [number, number, number];
  /** "rtl" for a line read right to left (Hebrew, Arabic): `text` is then in reading order. */
  direction: "ltr" | "rtl";
  /** Whether it can be edited, and if not, why not (in plain words). */
  editable: boolean;
  reason: string | null;
}

export const MATCH_TOLERANCE = 0.25;

export function matchGlyphs(glyphs: Glyph[], lines: PageLine[]): void {
  const grid = new Map<string, PageChar[]>();
  for (const line of lines) {
    for (const ch of line.chars) {
      const key = `${Math.round(ch.x)}:${Math.round(ch.y)}`;
      const cell = grid.get(key);
      if (cell) {
        cell.push(ch);
      } else {
        grid.set(key, [ch]);
      }
    }
  }
  for (const g of glyphs) {
    const best = nearestChar(grid, g);
    if (best) {
      g.line = best.line;
    }
  }
}

/** MuPDF's character where a glyph starts, or null. `grid` has them by rounded position. */
function nearestChar(grid: ReadonlyMap<string, PageChar[]>, g: Glyph): PageChar | null {
  let best: PageChar | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  const cx = Math.round(g.x);
  const cy = Math.round(g.y);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (const ch of grid.get(`${cx + dx}:${cy + dy}`) ?? []) {
        const d = Math.hypot(ch.x - g.x, ch.y - g.y);
        if (d > MATCH_TOLERANCE) {
          continue;
        }
        // The same character wins over a nearer different one (text drawn over text).
        const score = d + (g.text && g.text[0] === ch.c ? 0 : 1);
        if (score < bestScore) {
          bestScore = score;
          best = ch;
        }
      }
    }
  }
  return best;
}

/**
 * Where a line's glyphs are in an op's items: the first and last, or null if other text is
 * drawn in between. Glyphs MuPDF didn't list (text drawn twice for a bold look, say) count as
 * the line's when they're on it.
 */
export function rangeIn(op: ShowOp, id: number, line: PageLine): [number, number] | null {
  const near: Rect4 = [
    line.bbox[0] - line.size,
    line.bbox[1] - line.size / 2,
    line.bbox[2] + line.size,
    line.bbox[3] + line.size / 2,
  ];
  let from = -1;
  let to = -1;
  op.items.forEach((item, i) => {
    if ("glyph" in item && item.glyph.line === id) {
      if (from < 0) {
        from = i;
      }
      to = i;
    }
  });
  if (from < 0) {
    return null;
  }
  for (let i = from; i <= to; i++) {
    const item = op.items[i] as Item;
    if (!("glyph" in item) || item.glyph.line === id) {
      continue;
    }
    const g = item.glyph;
    if (g.line >= 0 || !(g.x >= near[0] && g.x <= near[2] && g.y >= near[1] && g.y <= near[3])) {
      return null;
    }
  }
  return [from, to];
}

/** The lines an operator draws together, close enough on one baseline to join; none if not. */
function drawnTogether(raw: PageLine[], op: ShowOp): number[] {
  if (!op.trm || readingRotation(op.trm) === null) {
    return [];
  }
  const touched = [...new Set(op.glyphs.map((g) => g.line).filter((l) => l >= 0))];
  if (touched.length < 2) {
    return [];
  }
  const rotation = readingRotation(op.trm) as number;
  const boxes = touched
    .map((l) => ({ l, box: rectToFrame(rotation, (raw[l] as PageLine).bbox) }))
    .sort((a, b) => a.box[0] - b.box[0]);
  const size = Math.max(...touched.map((l) => (raw[l] as PageLine).size), 1);
  for (let i = 1; i < boxes.length; i++) {
    const prev = (boxes[i - 1] as { box: Rect4 }).box;
    const next = (boxes[i] as { box: Rect4 }).box;
    if (
      next[0] - prev[2] > 3 * size ||
      (raw[(boxes[i] as { l: number }).l] as PageLine).wmode !== 0
    ) {
      return [];
    }
  }
  return touched;
}

/** Parts of a line as one, listed as line `index`. */
function joinParts(parts: PageLine[], index: number): PageLine {
  const first = parts[0] as PageLine;
  const dx = (first.chars[1]?.x ?? first.chars[0]?.x ?? 0) - (first.chars[0]?.x ?? 0);
  const dy = (first.chars[1]?.y ?? first.chars[0]?.y ?? 0) - (first.chars[0]?.y ?? 0);
  const along = (l: PageLine) => (l.chars[0] ? l.chars[0].x * dx + l.chars[0].y * dy : 0);
  // In reading order: by where each part starts along the line.
  if (dx !== 0 || dy !== 0) {
    parts.sort((a, b) => along(a) - along(b));
  } else {
    parts.sort((a, b) => a.bbox[0] - b.bbox[0]);
  }
  let text = "";
  const chars: PageChar[] = [];
  for (const part of parts) {
    if (text && !/\s$/.test(text) && !/^\s/.test(part.text)) {
      text += " ";
    }
    text += part.text;
    for (const c of part.chars) {
      chars.push({ ...c, line: index });
    }
  }
  const lead = parts[0] as PageLine;
  return {
    ...lead,
    text,
    chars,
    bbox: [
      Math.min(...parts.map((p) => p.bbox[0])),
      Math.min(...parts.map((p) => p.bbox[1])),
      Math.max(...parts.map((p) => p.bbox[2])),
      Math.max(...parts.map((p) => p.bbox[3])),
    ],
    rtl: parts.some((p) => p.rtl),
  };
}

/**
 * Join lines that one operator draws together on one baseline: MuPDF splits a line where there's
 * a wide gap ("1   Introduction", or justified text), but it's one piece of text in the file.
 * Parts further apart than a few characters (columns, say) aren't joined.
 */
export function mergeLines(
  raw: PageLine[],
  ops: ShowOp[],
): { lines: PageLine[]; groupOf: number[] } {
  const parent = raw.map((_, i) => i);
  const find = (i: number): number => {
    let r = i;
    while (parent[r] !== r) {
      r = parent[r] as number;
    }
    parent[i] = r;
    return r;
  };
  for (const op of ops) {
    const touched = drawnTogether(raw, op);
    for (const l of touched) {
      parent[find(l)] = find(touched[0] as number);
    }
  }
  const groups = new Map<number, number[]>();
  raw.forEach((_, i) => {
    const r = find(i);
    const g = groups.get(r);
    if (g) {
      g.push(i);
    } else {
      groups.set(r, [i]);
    }
  });
  const lines: PageLine[] = [];
  const groupOf = raw.map(() => 0);
  for (const members of groups.values()) {
    const index = lines.length;
    for (const m of members) {
      groupOf[m] = index;
    }
    if (members.length === 1) {
      const only = raw[members[0] as number] as PageLine;
      lines.push({ ...only, chars: only.chars.map((c) => ({ ...c, line: index })) });
      continue;
    }
    lines.push(
      joinParts(
        members.map((m) => raw[m] as PageLine),
        index,
      ),
    );
  }
  return { lines, groupOf };
}

/**
 * Lines of one Chinese, Japanese or Korean character stacked one under the other: vertical
 * writing drawn a character at a time (as browsers write it), which reads down the page.
 */
export function verticalStacks(lines: PageLine[]): Set<number> {
  const single: number[] = [];
  lines.forEach((l, i) => {
    if (single.length < 5000 && [...l.text.trim()].length === 1 && CJK.test(l.text)) {
      single.push(i);
    }
  });
  const out = new Set<number>();
  for (const i of single) {
    const a = (lines[i] as PageLine).bbox;
    for (const j of single) {
      if (i === j) {
        continue;
      }
      const b = (lines[j] as PageLine).bbox;
      const size = Math.max(a[3] - a[1], b[3] - b[1]);
      const centres = Math.abs((a[1] + a[3]) / 2 - (b[1] + b[3]) / 2);
      if (a[0] < b[2] && b[0] < a[2] && centres <= 1.6 * size) {
        out.add(i);
      }
    }
  }
  return out;
}

export const VERTICAL_REASON =
  "This text runs down the page (vertical writing), which can't be edited yet.";

/** Whether a character comes from one of these glyphs (or is inside it: part of a ligature). */
function coveredBy(glyphs: Glyph[], ch: PageChar): boolean {
  return glyphs.some((g) => {
    if (Math.hypot(g.x - ch.x, g.y - ch.y) <= MATCH_TOLERANCE) {
      return true;
    }
    const minX = Math.min(g.x, g.ex) - MATCH_TOLERANCE;
    const maxX = Math.max(g.x, g.ex) + MATCH_TOLERANCE;
    const minY = Math.min(g.y, g.ey) - MATCH_TOLERANCE;
    const maxY = Math.max(g.y, g.ey) + MATCH_TOLERANCE;
    return ch.x >= minX && ch.x <= maxX && ch.y >= minY && ch.y <= maxY;
  });
}

/** Why a line one of whose operators is this can't be edited, or null. */
function opProblem(op: ShowOp, index: number, line: PageLine): string | null {
  if (!rangeIn(op, index, line)) {
    return "This line is drawn mixed in with other text, so it can't be edited on its own yet.";
  }
  if (!op.known || !op.trm || !op.font || op.font.problem) {
    return (
      op.font?.problem ??
      "This text's position or font couldn't be worked out, so it can't be edited."
    );
  }
  if (op.tr === 3) {
    return "This text is invisible (often the searchable text of a scan), so editing it wouldn't change what you see.";
  }
  if (op.tr > 3) {
    return "This text is used as a clipping shape, which can't be edited.";
  }
  if (readingRotation(op.trm) === null) {
    return "This text is slanted, stretched or mirrored, which can't be edited yet.";
  }
  return null;
}

/** Whether a line can be edited: null and its ops, or the reason it can't. */
export function judgeLine(
  walk: Walk,
  lines: PageLine[],
  index: number,
  stacked: Set<number>,
): { reason: string | null; ops: ShowOp[] } {
  const line = lines[index] as PageLine;
  const no = (reason: string) => ({ reason, ops: [] });
  if (line.wmode !== 0) {
    return no("Vertical text can't be edited yet.");
  }
  if (stacked.has(index)) {
    return no(VERTICAL_REASON);
  }

  const glyphs = walk.glyphs.filter((g) => g.line === index);
  const inForm = () => walk.forms.some((f) => overlaps(f, line.bbox));
  if (glyphs.length === 0) {
    return no(
      inForm()
        ? "This text is part of a graphic placed on the page (a form XObject), which can't be edited yet."
        : "This text couldn't be matched to the page's drawing instructions, so it can't be edited.",
    );
  }
  // Every character must come from a glyph found here, except spaces MuPDF adds between words
  // and the extra letters of a ligature (which sit inside its glyph's width).
  if (line.chars.some((ch) => !(/\s/.test(ch.c) || coveredBy(glyphs, ch)))) {
    return no(
      inForm()
        ? "Part of this line is in a graphic placed on the page (a form XObject), which can't be edited yet."
        : "Part of this line couldn't be matched to the page's drawing instructions, so it can't be edited.",
    );
  }
  const ops: ShowOp[] = [];
  for (const g of glyphs) {
    if (!ops.includes(g.op)) {
      ops.push(g.op);
    }
  }
  ops.sort((a, b) => a.stream - b.stream || a.start - b.start);
  let rotation: number | null = null;
  for (const op of ops) {
    const reason = opProblem(op, index, line);
    if (reason) {
      return no(reason);
    }
    const r = readingRotation(op.trm as Matrix6) as number;
    if (rotation !== null && r !== rotation) {
      return no("This line turns part way along, which can't be edited.");
    }
    rotation = r;
    if (op.textClip || (op.clip && !contains(op.clip, line.bbox, 1))) {
      return no("Part of this text is hidden (clipped), so it can't be edited safely.");
    }
  }
  if (isRightToLeft(line)) {
    const reason = readRightToLeft(line, glyphs, rotation ?? 0);
    if (reason) {
      return no(reason);
    }
  }
  return { reason: null, ops };
}

/** Whether a line reads right to left (Hebrew, Arabic). */
export function isRightToLeft(line: PageLine): boolean {
  return line.rtl || RTL.test(line.text);
}

export const MARKS = /[֑-ׇؐ-ًؚ-ٰٟۖ-ۭ]/;

export const RESHAPE_REASON =
  "This font's Arabic letters can't be reshaped here: the file doesn't say which joined form each glyph is, so this line can't be edited.";

/**
 * Read a line drawn right to left: its glyphs must be drawn left to right (visual order), and
 * its reading order must be clear. Sets `line.logical`, or returns why it can't be edited.
 */
function readRightToLeft(line: PageLine, glyphs: Glyph[], rotation: number): string | null {
  if (MARKS.test(line.text) || glyphs.some((g) => MARKS.test(g.text))) {
    return "This line has vowel marks, which can't be edited yet.";
  }
  const along = (x: number, y: number) => toFrame(rotation, x, y)[0];
  // Within each operator, the line's glyphs left to right, as they're seen.
  const byOp = new Map<ShowOp, Glyph[]>();
  for (const g of glyphs) {
    byOp.set(g.op, [...(byOp.get(g.op) ?? []), g]);
  }
  for (const list of byOp.values()) {
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1] as Glyph;
      const b = list[i] as Glyph;
      if (along(b.x, b.y) < along(a.x, a.y) - 0.01) {
        return "This right-to-left line is drawn in an order that can't be edited yet.";
      }
    }
  }
  const arabic = ARABIC.test(line.text) || glyphs.some((g) => ARABIC.test(g.text));
  if (glyphs.some((g) => g.text === "")) {
    return arabic
      ? RESHAPE_REASON
      : "Some of this line's letters can't be read from its font, so it can't be edited.";
  }
  // The glyphs left to right, with the spaces MuPDF found between words that aren't drawn.
  const items = glyphs.map((g) => ({ x: along(g.x, g.y), text: g.text }));
  for (const ch of line.chars) {
    if (ch.c !== " ") {
      continue;
    }
    if (glyphs.some((g) => Math.hypot(g.x - ch.x, g.y - ch.y) <= MATCH_TOLERANCE)) {
      continue;
    }
    items.push({ x: along(ch.x, ch.y), text: " " });
  }
  items.sort((a, b) => a.x - b.x);
  const visual = items.map((i) => i.text).join("");
  const logical = toLogical(visual);
  if (logical === null) {
    return "This line mixes right-to-left and left-to-right text in a way that can't be worked out safely, so it can't be edited yet.";
  }
  if (arabic) {
    // Arabic can only be written again where the font says which joined form each glyph is.
    // A plain letter is its isolated form (as a font draws it on its own); the forms must be
    // just the ones shaping the letters here gives, so new text comes out the same way.
    if (glyphs.some((g) => !g.op.font?.arabicForms)) {
      return RESHAPE_REASON;
    }
    const asDrawn = [...logical].map((c) => (needsShaping(c) ? isolatedForm(c) : c)).join("");
    if (shapeArabic(unshapeArabic(logical)) !== asDrawn) {
      return RESHAPE_REASON;
    }
  }
  line.logical = unshapeArabic(logical);
  return null;
}

export function describeLine(
  line: PageLine,
  id: number,
  bounds: Rect4,
  reason: string | null,
  ops: ShowOp[],
): TextLineInfo {
  const [x0, y0] = bounds;
  const first = ops[0];
  const rotation = (first?.trm ? readingRotation(first.trm) : 0) ?? 0;
  const font = first?.font;
  const style = font ? mergeStyle(font.style, line.style) : line.style;
  return {
    id,
    text: line.logical ?? line.text,
    rect: [line.bbox[0] - x0, line.bbox[1] - y0, line.bbox[2] - x0, line.bbox[3] - y0],
    rotation,
    size: line.size,
    font: readableFontName(font?.baseFont || line.fontName),
    bold: style.bold,
    italic: style.italic,
    serif: style.serif,
    mono: style.mono,
    color: line.color,
    direction: isRightToLeft(line) ? "rtl" : "ltr",
    editable: reason === null,
    reason,
  };
}

export function mergeStyle(a: FontStyle, b: FontStyle): FontStyle {
  // MuPDF's flags for an embedded font aren't always right (it may call a sans font serif),
  // so the font's own description and name come first; MuPDF only adds bold and italic.
  return { serif: a.serif, mono: a.mono, bold: a.bold || b.bold, italic: a.italic || b.italic };
}
