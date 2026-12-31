// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Finding the paragraphs among a page's lines (Phase 6, step 2). paragraphEdit.ts rewrites one.
//
// Lines one above the other, in the same font and size, with nothing else between them, evenly
// spaced, and lined up the same way (left, right, centred or justified) make a paragraph. A
// line starting with a list number or bullet starts a new one, and so does a line whose first
// word would have fitted on the line before (that line ended on purpose).

import { breakUnits, joinsWithoutSpace } from "./scripts";
import type { PageAnalysis } from "./textAnalysis";
import { readableFontName } from "./textFonts";
import type { Rect4 } from "./textGeometry";
import { rectToFrame, toFrame } from "./textGeometry";
import { VERTICAL_REASON } from "./textMatch";
import type { PageChar, PageLine } from "./textPage";
import type { Glyph } from "./textWalk";

/** A paragraph on a page, as the Edit text tool shows it. */
export interface ParagraphInfo {
  /** Its position in the page's list; pass it back with `text` to edit it. */
  id: number;
  /** The listed lines it's made of, top to bottom (their `id`s). */
  lines: number[];
  /** Its text: the lines joined with spaces (a word broken with a hyphen is joined up). */
  text: string;
  /** Its box in points from the page's top-left corner as shown. */
  rect: Rect4;
  /** How its lines are lined up. */
  align: "left" | "right" | "centre" | "justify";
  /** "rtl" for a paragraph read right to left: `text` is then in reading order. */
  direction: "ltr" | "rtl";
  /** Whether it can be edited as a whole, and if not, why not (in plain words). */
  editable: boolean;
  reason: string | null;
}

/** Caps, so a page with a great deal of text can't make this take for ever. */
const MAX_PARAGRAPH_LINES = 5000;

const SCAN_WINDOW = 200;

const MARK_BUDGET = 2_000_000;

/** Lines this much further apart than their font size aren't one paragraph. */
const MAX_SPACING = 2;

type Align = ParagraphInfo["align"];

/** A line as paragraph finding sees it, in its own frame (x along the line, y down across it). */
export interface ParaLine {
  id: number;
  rotation: number;
  /** Where its text starts and ends along the line (spaces at the ends left out). */
  left: number;
  right: number;
  /** Its box across the line, and its baseline. */
  top: number;
  bottom: number;
  baseline: number;
  size: number;
  /** The font most of it is in, and whether it's in more than one. */
  font: string;
  keys: Set<string>;
  text: string;
  editable: boolean;
  reason: string | null;
  /** Width of its first word (or, in Chinese, Japanese or Korean, of the first characters a
   * line may break after). */
  firstWord: number;
  /** Whether its spaces are stretched (as in justified text). */
  stretched: boolean;
  /** Whether it reads right to left (its text is then in reading order). */
  rtl: boolean;
}

/** A paragraph found on a page. */
export interface ParagraphData {
  info: ParagraphInfo;
  lines: ParaLine[];
  rotation: number;
  /** Where its first line and the others start, where they end, and the gap between baselines. */
  firstLeft: number;
  left: number;
  right: number;
  spacing: number;
  /** Read right to left: lines start on the right, and the first one's right edge (it may be
   * indented from that side). */
  rtl: boolean;
  firstRight: number;
}

/** The page's paragraphs (two lines or more), worked out once per analysis. */
export function paragraphsOf(analysis: PageAnalysis): ParagraphData[] {
  if (Array.isArray(analysis.paragraphs)) {
    return analysis.paragraphs as ParagraphData[];
  }
  const found = analysis.problem || analysis.marksFull ? [] : findParagraphs(analysis);
  analysis.paragraphs = found;
  return found;
}

function findParagraphs(analysis: PageAnalysis): ParagraphData[] {
  const lines: ParaLine[] = [];
  const byLine = glyphsByLine(analysis);
  for (let i = 0; i < analysis.lines.length && lines.length < MAX_PARAGRAPH_LINES; i++) {
    const line = describe(analysis, i, byLine.get(i) ?? []);
    if (line) {
      lines.push(line);
    }
  }
  lines.sort((a, b) => a.rotation - b.rotation || a.baseline - b.baseline || a.left - b.left);
  const below = linkLines(lines, new MarkIndex(analysis.marks));
  const linked = new Set(below.values());

  // Follow the links, splitting where the spacing or alignment changes, at list items, and
  // after lines that ended early.
  const paragraphs: ParagraphData[] = [];
  for (const start of lines) {
    if (linked.has(start)) {
      continue;
    }
    const chain: ParaLine[] = [start];
    for (let l = below.get(start); l; l = below.get(l)) {
      chain.push(l);
    }
    if (chain.length < 2) {
      continue;
    }
    for (const part of splitChain(chain).flatMap(splitAtBreaks)) {
      if (part.length >= 2) {
        paragraphs.push(makeParagraph(analysis, part, paragraphs.length));
      }
    }
  }
  // Top to bottom, then left to right, so ids read in a sensible order.
  paragraphs.sort((a, b) => {
    const ra = a.info.rect;
    const rb = b.info.rect;
    return ra[1] - rb[1] || ra[0] - rb[0];
  });
  paragraphs.forEach((p, i) => {
    p.info.id = i;
  });
  return paragraphs;
}

function glyphsByLine(analysis: PageAnalysis): Map<number, Glyph[]> {
  const byLine = new Map<number, Glyph[]>();
  for (const g of analysis.glyphs) {
    if (g.line < 0) {
      continue;
    }
    const list = byLine.get(g.line);
    if (list) {
      list.push(g);
    } else {
      byLine.set(g.line, [g]);
    }
  }
  return byLine;
}

/** Link each line to the line straight under it when they could be one paragraph. */
function linkLines(lines: ParaLine[], marks: MarkIndex): Map<ParaLine, ParaLine> {
  const down = lines.map((_, i) => nearestBelow(lines, i));
  // The nearest line above each line, among those that overlap it.
  const up = new Map<ParaLine, ParaLine | null>();
  lines.forEach((a, i) => {
    const b = down[i];
    if (!b) {
      return;
    }
    const current = up.get(b);
    if (current === undefined || (current && a.baseline > current.baseline + 0.5)) {
      up.set(b, a);
    } else if (current && Math.abs(a.baseline - current.baseline) <= 0.5) {
      up.set(b, null);
    }
  });
  const below = new Map<ParaLine, ParaLine>();
  lines.forEach((a, i) => {
    const b = down[i];
    if (!b || up.get(b) !== a) {
      return;
    }
    if (Math.abs(a.size - b.size) > 0.1 || a.font !== b.font || a.rtl !== b.rtl) {
      return;
    }
    if (!marks.between(a, b)) {
      below.set(a, b);
    }
  });
  return below;
}

/** The nearest line under line `from` that overlaps it, or null (also when two are as near). */
function nearestBelow(lines: ParaLine[], from: number): ParaLine | null {
  const a = lines[from] as ParaLine;
  let best: ParaLine | null = null;
  let tie = false;
  for (let j = from + 1, n = 0; j < lines.length && n < SCAN_WINDOW; j++, n++) {
    const b = lines[j] as ParaLine;
    if (b.rotation !== a.rotation) {
      break;
    }
    if (b.baseline - a.baseline > MAX_SPACING * a.size) {
      break;
    }
    if (b.baseline - a.baseline < 0.5 * Math.min(a.size, b.size)) {
      continue;
    }
    if (!(b.left < a.right && a.left < b.right)) {
      continue;
    }
    if (!best || b.baseline < best.baseline - 0.5) {
      best = b;
      tie = false;
    } else if (Math.abs(b.baseline - best.baseline) <= 0.5) {
      tie = true;
    }
  }
  return tie ? null : best;
}

const LIST_ITEM = /^\s*(\(?(\d{1,3}|[a-zA-Z]|[ivxIVX]{1,5})[.)]|[•‣◦▪●■□–—*-])\s/;

function describe(analysis: PageAnalysis, id: number, glyphs: Glyph[]): ParaLine | null {
  const line = analysis.lines[id] as PageLine;
  const info = analysis.infos[id];
  // Vertical writing drawn a character at a time isn't lines of a paragraph.
  if (!info || line.wmode !== 0 || !line.text.trim() || info.reason === VERTICAL_REASON) {
    return null;
  }
  const rotation = info.rotation;
  const box = rectToFrame(rotation, line.bbox);
  const first = line.chars.find((c) => !/\s/.test(c.c)) ?? line.chars[0];
  if (!first) {
    return null;
  }
  let left = box[0];
  let right = box[2];
  let baseline = toFrame(rotation, first.x, first.y)[1];
  const keys = new Set<string>();
  const counts = new Map<string, number>();
  let font = readableFontName(line.fontName);
  let stretched = false;
  const ops = analysis.lineOps.get(id);
  if (ops && glyphs.length > 0) {
    const visible = glyphs.filter((g) => g.text.trim() !== "");
    if (visible.length > 0) {
      left = Math.min(...visible.map((g) => toFrame(rotation, g.x, g.y)[0]));
      right = Math.max(...visible.map((g) => toFrame(rotation, g.ex, g.ey)[0]));
      baseline = toFrame(rotation, (visible[0] as Glyph).x, (visible[0] as Glyph).y)[1];
    }
    for (const g of glyphs) {
      const op = g.op;
      keys.add(`${op.fontResource}@${op.fs}`);
      const name = readableFontName(op.font?.baseFont || line.fontName);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    font = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? font;
    // The text's natural width (its glyphs' own widths) against the room it takes up.
    let natural = 0;
    for (const g of visible) {
      const op = g.op;
      const unit = op.trm ? Math.hypot(op.trm[0], op.trm[1]) / (op.fs * op.th) : 0;
      natural += (((op.font?.width(g.code) ?? 0) / 1000) * op.fs + op.tc) * op.th * unit;
    }
    const spaces = (line.text.trim().match(/\s+/g) ?? []).length;
    stretched = spaces > 0 && right - left > natural + spaces * 0.4 * line.size + 0.5;
  }
  // In reading order (for a line read right to left, worked out when it was judged).
  const text = info.text;
  const rtl = info.direction === "rtl";
  return {
    id,
    rotation,
    left,
    right,
    top: box[1],
    bottom: box[3],
    baseline,
    size: line.size,
    font,
    keys,
    text,
    editable: info.editable,
    reason: info.reason,
    firstWord: rtl ? 0 : Math.max(0, firstWordWidth(line, first, rotation) ?? right - left),
    stretched,
    rtl,
  };
}

/**
 * How wide a line's first word is, or null if it's the whole line. It ends at the first space
 * after it starts; in Chinese, Japanese or Korean, a line may break after its first character or
 * so. (Not for text read right to left, whose characters MuPDF lists in its own order; it isn't
 * needed there.)
 */
function firstWordWidth(line: PageLine, first: PageChar, rotation: number): number | null {
  const from = line.chars.indexOf(first);
  let wordEnd = line.chars.findIndex((c, i) => i > from && /\s/.test(c.c));
  if (wordEnd < 0) {
    wordEnd = line.chars.length;
  }
  const word = line.chars
    .slice(from, wordEnd)
    .map((c) => c.c)
    .join("");
  const end = line.chars[from + [...(breakUnits(word)[0] ?? word)].length];
  if (!end) {
    return null;
  }
  return toFrame(rotation, end.x, end.y)[0] - toFrame(rotation, first.x, first.y)[0];
}

/** Boxes of other things drawn, by rows down the page, to find any between two lines. */
class MarkIndex {
  private readonly rows = new Map<string, Rect4[]>();
  private readonly big: Rect4[] = [];
  private readonly framed = new Map<number, Rect4[]>();
  private budget = MARK_BUDGET;
  private static readonly ROW = 8;

  constructor(private readonly marks: Rect4[]) {}

  /** Whether something is drawn between line a and the line b under it. */
  between(a: ParaLine, b: ParaLine): boolean {
    const x0 = Math.max(a.left, b.left);
    const x1 = Math.min(a.right, b.right);
    const y0 = a.bottom;
    const y1 = b.top;
    if (!(y1 > y0)) {
      return false;
    }
    const both: Rect4 = [Math.min(a.left, b.left), a.top, Math.max(a.right, b.right), b.bottom];
    const hit = (m: Rect4) => {
      if (--this.budget < 0) {
        return true;
      }
      if (!(m[0] < x1 && m[2] > x0 && m[1] < y1 && m[3] > y0)) {
        return false;
      }
      // A background or frame around both lines doesn't separate them.
      const around =
        m[0] <= both[0] + 0.5 &&
        m[1] <= both[1] + 0.5 &&
        m[2] >= both[2] - 0.5 &&
        m[3] >= both[3] - 0.5;
      return !around;
    };
    this.index(a.rotation);
    const prefix = `${a.rotation}:`;
    for (let r = Math.floor(y0 / MarkIndex.ROW); r <= Math.floor(y1 / MarkIndex.ROW); r++) {
      for (const m of this.rows.get(prefix + r) ?? []) {
        if (hit(m)) {
          return true;
        }
      }
    }
    for (const m of this.big) {
      if (hit(m)) {
        return true;
      }
    }
    return false;
  }

  private index(rotation: number): void {
    if (this.framed.has(rotation)) {
      return;
    }
    const framed = this.marks.map((m) => rectToFrame(rotation, m));
    this.framed.set(rotation, framed);
    for (const m of framed) {
      const r0 = Math.floor(m[1] / MarkIndex.ROW);
      const r1 = Math.floor(m[3] / MarkIndex.ROW);
      if (!Number.isFinite(r0) || !Number.isFinite(r1) || r1 - r0 > 40) {
        this.big.push(m);
        continue;
      }
      for (let r = r0; r <= r1; r++) {
        const key = `${rotation}:${r}`;
        const row = this.rows.get(key);
        if (row) {
          row.push(m);
        } else {
          this.rows.set(key, [m]);
        }
      }
    }
  }
}

/** Split a chain of linked lines where the spacing or alignment changes, or at list items. */
function splitChain(chain: ParaLine[]): ParaLine[][] {
  const out: ParaLine[][] = [];
  let current: ParaLine[] = [];
  for (const line of chain) {
    if (current.length > 0) {
      const prev = current.at(-1) as ParaLine;
      const gap = line.baseline - prev.baseline;
      const first =
        current.length >= 2
          ? (current[1] as ParaLine).baseline - (current[0] as ParaLine).baseline
          : gap;
      const even = Math.abs(gap - first) <= Math.max(1, 0.1 * first);
      if (!even || LIST_ITEM.test(line.text) || alignmentOf([...current, line]) === null) {
        out.push(current);
        current = [];
      }
    }
    current.push(line);
  }
  if (current.length > 0) {
    out.push(current);
  }
  return out;
}

/** Split after lines that ended early: the next line's first word would have fitted. */
function splitAtBreaks(lines: ParaLine[]): ParaLine[][] {
  if (lines.length < 2) {
    return [lines];
  }
  const align = alignmentOf(lines);
  if (align !== "left") {
    return [lines];
  }
  const right = Math.max(...lines.map((l) => l.right));
  const out: ParaLine[][] = [];
  let current: ParaLine[] = [];
  lines.forEach((line, i) => {
    current.push(line);
    const next = lines[i + 1];
    if (next && line.right + 0.25 * line.size + next.firstWord <= right - 0.5) {
      out.push(current);
      current = [];
    }
  });
  if (current.length > 0) {
    out.push(current);
  }
  return out;
}

/**
 * Lines read right to left as if they were mirrored, so the paragraph's start (the right) is
 * on the left; and an alignment worked out that way, the right way round again.
 */
const mirrored = (lines: ParaLine[]) =>
  lines.map((l) => ({ ...l, left: -l.right, right: -l.left }));

const unmirror = (align: Align): Align =>
  align === "left" ? "right" : align === "right" ? "left" : align;

/** How lines are lined up, or null if they aren't lined up one way. */
function alignmentOf(lines: ParaLine[]): Align | null {
  if (lines[0]?.rtl) {
    const align = alignmentOf(mirrored(lines).map((l) => ({ ...l, rtl: false })));
    return align && unmirror(align);
  }
  if (lines.length < 2) {
    return "left";
  }
  const size = Math.max(...lines.map((l) => l.size));
  const tol = Math.max(1.5, 0.15 * size);
  const first = lines[0] as ParaLine;
  const rest = lines.slice(1);
  const left = (rest[0] as ParaLine).left;
  const same = (v: number[]) => v.every((x) => Math.abs(x - (v[0] as number)) <= tol);
  if (same(lines.map((l) => l.left))) {
    return "left";
  }
  // An indented first line, or a hanging one (a list item's number). With only two lines,
  // lining up on the right or the centre is the likelier reading.
  const indented = same(rest.map((l) => l.left)) && Math.abs(first.left - left) <= 4 * size;
  if (indented && lines.length > 2) {
    return "left";
  }
  if (same(lines.map((l) => l.right))) {
    return "right";
  }
  if (same(lines.map((l) => (l.left + l.right) / 2))) {
    return "centre";
  }
  return indented ? "left" : null;
}

function makeParagraph(analysis: PageAnalysis, lines: ParaLine[], id: number): ParagraphData {
  const rtl = (lines[0] as ParaLine).rtl;
  // Worked out as if lines read right to left were mirrored (see alignmentOf).
  const start = rtl ? mirrored(lines).map((l) => ({ ...l, rtl: false })) : lines;
  let align = alignmentOf(start) ?? "left";
  const end = Math.max(...start.map((l) => l.right));
  const size = Math.max(...lines.map((l) => l.size));
  const tol = Math.max(1.5, 0.15 * size);
  const body = start.slice(0, -1);
  if (
    align === "left" &&
    body.every((l) => l.right >= end - tol) &&
    (lines.length >= 3 || body.some((l) => l.stretched))
  ) {
    align = "justify";
  }
  if (rtl) {
    align = unmirror(align);
  }
  const right = Math.max(...lines.map((l) => l.right));
  const first = lines[0] as ParaLine;
  const left = (lines[1] as ParaLine).left;
  const spacing = ((lines.at(-1) as ParaLine).baseline - first.baseline) / (lines.length - 1);
  let reason: string | null = null;
  const locked = lines.find((l) => !l.editable);
  const keys = new Set(lines.flatMap((l) => [...l.keys]));
  if (locked) {
    reason = locked.reason ?? "Part of this paragraph can't be edited.";
  } else if (keys.size > 1) {
    reason =
      "This paragraph uses more than one font or size (a bold word, say), so it can only be edited a line at a time.";
  }
  const [x0, y0] = analysis.bounds;
  const boxes = lines.map((l) => (analysis.lines[l.id] as PageLine).bbox);
  const rect: Rect4 = [
    Math.min(...boxes.map((b) => b[0])) - x0,
    Math.min(...boxes.map((b) => b[1])) - y0,
    Math.max(...boxes.map((b) => b[2])) - x0,
    Math.max(...boxes.map((b) => b[3])) - y0,
  ];
  return {
    info: {
      id,
      lines: lines.map((l) => l.id),
      text: joinLines(lines.map((l) => l.text)),
      rect,
      align,
      direction: rtl ? "rtl" : "ltr",
      editable: reason === null,
      reason,
    },
    lines,
    rotation: first.rotation,
    firstLeft: rtl ? Math.min(...lines.map((l) => l.left)) : first.left,
    left: rtl ? Math.min(...lines.map((l) => l.left)) : left,
    right,
    spacing,
    rtl,
    firstRight: first.right,
  };
}

/**
 * Lines joined into one text: with spaces, and words broken with a hyphen joined up. Chinese,
 * Japanese and Korean text, which breaks between characters, is joined without a space.
 */
export function joinLines(lines: string[]): string {
  let text = "";
  for (const raw of lines) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (!line) {
      continue;
    }
    if (!text) {
      text = line;
    } else if (/\p{L}-$/u.test(text) && /^\p{Ll}/u.test(line)) {
      text = text.slice(0, -1) + line;
    } else if (
      !/\s$/.test(raw) &&
      joinsWithoutSpace([...text].pop() as string, [...line][0] as string)
    ) {
      text += line;
    } else {
      text += ` ${line}`;
    }
  }
  return text;
}
