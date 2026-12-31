// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Paragraphs (Phase 6, step 2): finding them among a page's lines, and rewriting one with new
// text that flows from line to line inside the paragraph's box.
//
// Finding: lines one above the other, in the same font and size, with nothing else between
// them, evenly spaced, and lined up the same way (left, right, centred or justified) make a
// paragraph. A line starting with a list number or bullet starts a new one, and so does a line
// whose first word would have fitted on the line before (that line ended on purpose).
//
// Editing: the new text is broken into lines with the paragraph's own font measurements, and
// each of the paragraph's lines is rewritten as a single line edit would be (textEdit.ts), so
// every line keeps its own place, font, colour and spacing. Justified lines are stretched with
// moves after each space. Lines left over are emptied; lines needed beyond the old ones are
// drawn under the last one, inside its own operator, which then puts the text position back
// exactly where it was, so nothing after it moves. Every other byte of the page is unchanged.

import { formatNumber } from "./contentStream";
import { BIDI_CONTROL, breakUnits, CJK, joinsWithoutSpace } from "./scripts";
import type { PageAnalysis } from "./textAnalysis";
import type { EditMap, Encoded } from "./textDraw";
import { drawRuns, encode, finishEdits, lineReplacements } from "./textDraw";
import type { EditPlan } from "./textEdit";
import { checkDirection, drawnOrder } from "./textEdit";
import { readableFontName } from "./textFonts";
import type { Rect4 } from "./textGeometry";
import { fromFrame, mul, overlaps, rectFromFrame, rectToFrame, toFrame } from "./textGeometry";
import { MAX_PARAGRAPH_TEXT } from "./textLimits";
import type { FontChoice, LineSetup } from "./textLineSetup";
import { checkClips, missingError, pickFonts, prepareLine } from "./textLineSetup";
import { VERTICAL_REASON } from "./textMatch";
import type { PageChar, PageLine } from "./textPage";
import type { Glyph } from "./textWalk";
import { freeFontName } from "./textWrite";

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

/** What a paragraph edit will do, worked out before it's made, so the user can be warned. */
export interface ParagraphEditCheck {
  /** The font the new text will use, as people would name it. */
  font: string;
  /** Set when the paragraph's own font lacks characters: the standard font used instead. */
  fallback: string | null;
  /** The characters the paragraph's own font doesn't have. */
  missing: string[];
  /** How many lines the new text takes, how many the paragraph had, and how many fit in its
   * space (its lines plus the room below it, before the next thing or the bottom margin). */
  lines: number;
  oldLines: number;
  fit: number;
  /** More lines than fit: the last ones will overlap what's below. */
  overflow: boolean;
  /** A word (a long web address, say) is wider than the paragraph, so it was split across
   * lines between letters. */
  splitWords: boolean;
}

export interface ParagraphPlan extends Omit<EditPlan, "check"> {
  check: ParagraphEditCheck;
  /** The new lines' text, top to bottom, and as drawn (for text read right to left, in visual
   * order with Arabic letters joined). */
  newLines: string[];
  drawnLines: string[];
  /** Where the new lines go (page space), for checking the result. */
  region: Rect4;
}

/** Caps, so a page with a great deal of text can't make this take for ever. */
const MAX_PARAGRAPH_LINES = 5000;
const MAX_NEW_LINES = 400;
const SCAN_WINDOW = 200;
const MARK_BUDGET = 2_000_000;
/** Lines this much further apart than their font size aren't one paragraph. */
const MAX_SPACING = 2;

type Align = ParagraphInfo["align"];

/** A line as paragraph finding sees it, in its own frame (x along the line, y down across it). */
interface ParaLine {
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

// ---------------------------------------------------------------------------------------------
// Finding paragraphs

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

// ---------------------------------------------------------------------------------------------
// Editing a paragraph

/** Check new text for a paragraph: line breaks are kept; no other control characters. */
export function checkParagraphText(text: string): string {
  if (typeof text !== "string") {
    throw new Error("The new text must be text");
  }
  const normal = text.replace(/\r\n?|[\u2028\u2029]/g, "\n");
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused.
  if (/[\u0000-\u0009\u000b-\u001f\u007f]/.test(normal)) {
    throw new Error("The new text has a character that can't be written.");
  }
  if ([...normal].length > MAX_PARAGRAPH_TEXT) {
    throw new Error(`The new text is too long (${MAX_PARAGRAPH_TEXT} characters at most).`);
  }
  if (BIDI_CONTROL.test(normal)) {
    throw new Error(
      "The new text has a character that sets the direction of text, which can't be written.",
    );
  }
  return normal;
}

/** What laying out a paragraph's new text needs to know. */
interface Layout {
  analysis: PageAnalysis;
  para: ParagraphData;
  setups: LineSetup[];
  /** The setup of its last line, which also draws the lines added. */
  last: LineSetup;
  lastLine: ParaLine;
  fonts: FontChoice;
  /** The box its lines are in, along the line, and their middle. */
  boxLeft: number;
  centre: number;
  /** How far its last line goes below its baseline. */
  descent: number;
  /** Text read right to left is broken into lines in reading order, and each line drawn left to
   * right as it's seen (with Arabic letters joined up). */
  drawn: (text: string) => string;
}

/** One line of the new layout: which old line (or the last one, for lines added) draws it. */
interface Slot {
  setup: LineSetup;
  /** Whether it's one of the paragraph's own lines (else it's added under the last). */
  own: boolean;
  /** Where its text may start along the line, and the room it has, in page units. */
  start: number;
  room: number;
  baseline: number;
}

/** A line of the new text, and whether a line break typed (or the end) comes after it. */
interface NewLine {
  text: string;
  end: boolean;
}

/** A line of the new text as it's drawn. */
interface DrawnLine {
  slot: Slot;
  encoded: Encoded;
  start: number;
  width: number;
}

/**
 * Work out a paragraph edit: how the new text breaks into lines, whether it fits, and the
 * replacements. Throws (in plain words) when it can't be done.
 */
export function planParagraphEdit(
  analysis: PageAnalysis,
  pid: number,
  newText: string,
): ParagraphPlan {
  const text = checkParagraphText(newText);
  const para = paragraphsOf(analysis)[pid];
  if (!para) {
    throw new Error("That paragraph isn't on the page");
  }
  if (!para.info.editable) {
    throw new Error(para.info.reason ?? "This paragraph can't be edited.");
  }
  const flat = text.replace(/\n/g, " ");
  const layout = layoutOf(analysis, para, text, flat);
  const { setups, fonts, drawn } = layout;
  const head = setups[0] as LineSetup;
  const { lines, splitWords } = breakIntoLines(layout, text);
  const fit = linesThatFit(layout, lines.length);

  // The replacements: each old line redrawn with its new line (or emptied), and lines added
  // under the last one.
  const fontName = fonts.fallback ? freeFontName(analysis, fonts.fallback) : null;
  const drawnLast = encodeLine(layout, lines, setups.length - 1);
  const tail = lines.length > setups.length ? addedLines(layout, lines, fontName) : "";
  const edits = redrawnLines(layout, lines, { drawnLast, tail, fontName });
  const usesOwn = encode(
    drawn(flat),
    fonts.fonts,
    head.first,
    head.spaceGap,
    head.font.twoByte,
  ).usesOwn;
  const check: ParagraphEditCheck = {
    font: readableFontName(usesOwn || !fonts.fallback ? head.font.baseFont : fonts.fallback),
    fallback: fonts.fallback ? readableFontName(fonts.fallback) : null,
    missing: fonts.missing,
    lines: lines.length,
    oldLines: setups.length,
    fit,
    overflow: lines.length > fit,
    splitWords,
  };
  return {
    check,
    edits: finishEdits(edits, setups),
    addFont: fonts.fallback && fontName ? { name: fontName, font: fonts.fallback } : null,
    newLines: lines.map((l) => l.text),
    drawnLines: lines.map((l) => drawn(l.text)),
    region: rectFromFrame(para.rotation, newRegion(layout, lines.length)),
  };
}

function layoutOf(analysis: PageAnalysis, para: ParagraphData, text: string, flat: string): Layout {
  const setups = para.lines.map((l) => prepareLine(analysis, l.id));
  const head = setups[0] as LineSetup;
  checkDirection(head, text);
  const drawn = (t: string) => drawnOrder(para.rtl, t, head.font);
  const lastLine = para.lines.at(-1) as ParaLine;
  return {
    analysis,
    para,
    setups,
    last: setups.at(-1) as LineSetup,
    lastLine,
    fonts: pickFonts(head, drawn(flat), { mixFirst: true, where: "this paragraph" }),
    boxLeft: Math.min(para.firstLeft, para.left),
    centre: para.lines.reduce((s, l) => s + (l.left + l.right) / 2, 0) / para.lines.length,
    descent: Math.max(0, lastLine.bottom - lastLine.baseline),
    drawn,
  };
}

/** Where a line ends on the right: read right to left, the first line keeps its indent. */
function rightOf({ para }: Layout, i: number): number {
  return para.rtl && i === 0 ? para.firstRight : para.right;
}

function slotAt(layout: Layout, i: number): Slot {
  const { para, setups, last, lastLine, boxLeft } = layout;
  const { align } = para.info;
  const own = i < setups.length;
  const setup = own ? (setups[i] as LineSetup) : last;
  const ownStart = own ? setup.start : para.left;
  const start = para.rtl ? boxLeft : ownStart;
  const room =
    para.rtl || align === "left" || align === "justify"
      ? rightOf(layout, i) - start
      : para.right - boxLeft;
  const baseline = own
    ? (para.lines[i] as ParaLine).baseline
    : lastLine.baseline + (i - setups.length + 1) * para.spacing;
  return { setup, own, start, room, baseline };
}

function measure({ fonts, drawn }: Layout, s: Slot, t: string): number {
  return Math.abs(
    encode(drawn(t), fonts.fonts, s.setup.first, s.setup.spaceGap, s.setup.font.twoByte).advance *
      s.setup.unit,
  );
}

/**
 * Break the text into lines, a word at a time (Chinese, Japanese and Korean text may break
 * between characters); a line break typed starts a new line. A word too wide for a line of its
 * own is split between letters.
 */
function breakIntoLines(layout: Layout, text: string): { lines: NewLine[]; splitWords: boolean } {
  const lines: NewLine[] = [];
  let splitWords = false;
  const push = (t: string, end: boolean) => {
    lines.push({ text: t, end });
    if (lines.length > MAX_NEW_LINES) {
      throw tooManyLines();
    }
  };
  const fits = (t: string) => {
    const slot = slotAt(layout, lines.length);
    return measure(layout, slot, t) <= slot.room + 0.5;
  };
  // A piece alone on its line: split it while it's too wide for the line it's on. What's left
  // of it is returned.
  const splitPiece = (piece: string): string => {
    let rest = piece;
    while (!fits(rest)) {
      const chars = [...rest];
      let n = 1;
      while (n < chars.length && fits(chars.slice(0, n + 1).join(""))) {
        n++;
      }
      if (n >= chars.length) {
        break;
      }
      splitWords = true;
      push(chars.slice(0, n).join(""), false);
      rest = chars.slice(n).join("");
    }
    return rest;
  };
  // Put a unit (a word, or part of one a line may break after) on the current line, or start
  // the next one with it.
  const place = (current: string, unit: string, gap: string): string => {
    const candidate = current ? `${current}${gap}${unit}` : unit;
    if (fits(candidate)) {
      return candidate;
    }
    if (current) {
      push(current, false);
    }
    return splitPiece(unit);
  };
  for (const block of text.split("\n")) {
    let current = "";
    for (const word of block.split(/[ \t\u00a0]+/).filter(Boolean)) {
      breakUnits(word).forEach((unit, k) => {
        current = place(current, unit, k === 0 ? " " : "");
      });
    }
    push(current, true);
  }
  // Trailing empty lines (a line break typed at the end) are dropped.
  while (lines.length > 1 && !(lines.at(-1) as NewLine).text) {
    lines.pop();
  }
  return { lines, splitWords };
}

/**
 * How many lines fit in the paragraph's space: its own and those the room below it takes.
 * Refuses new text that needs `count` lines when those would go off the page.
 */
function linesThatFit(layout: Layout, count: number): number {
  const { para, setups, lastLine, descent } = layout;
  const limit = limitBelow(layout);
  let extra = 0;
  while (
    extra < MAX_NEW_LINES &&
    lastLine.baseline + (extra + 1) * para.spacing + descent <= limit + 0.5
  ) {
    extra++;
  }
  const fit = setups.length + extra;
  const lowest = lastLine.baseline + Math.max(0, count - setups.length) * para.spacing;
  const page = rectToFrame(para.rotation, layout.analysis.bounds);
  if (lowest + descent > page[3] + 0.5) {
    throw new Error(
      `The new text needs ${count} lines, and only ${Math.max(fit, setups.length)} fit before the bottom of the page. Make it shorter.`,
    );
  }
  return fit;
}

/** The room below: down to the next thing under the paragraph, or the bottom margin. */
function limitBelow({ analysis, para, boxLeft }: Layout): number {
  const { rotation, right } = para;
  const page = rectToFrame(rotation, analysis.bounds);
  const margin = Math.min(72, Math.max(18, boxLeft - page[0]));
  let limit = page[3] - margin;
  const inPara = new Set(para.info.lines);
  const paraBottom = Math.max(...para.lines.map((l) => l.bottom));
  const isUnder = (box: Rect4) => box[0] < right && box[2] > boxLeft && box[1] >= paraBottom - 0.5;
  for (let i = 0; i < analysis.lines.length; i++) {
    if (inPara.has(i)) {
      continue;
    }
    const other = rectToFrame(rotation, (analysis.lines[i] as PageLine).bbox);
    if (isUnder(other)) {
      limit = Math.min(limit, other[1]);
    }
  }
  const paraTop = Math.min(...para.lines.map((l) => l.top));
  for (const m of analysis.marks) {
    const f = rectToFrame(rotation, m);
    const around = f[1] <= paraTop + 0.5 && f[3] >= paraBottom - 0.5;
    if (!around && isUnder(f)) {
      limit = Math.min(limit, f[1]);
    }
  }
  return limit;
}

/** Whether a box goes further out than another on any side. */
function goesBeyond(box: Rect4, limit: Rect4): boolean {
  return (
    box[0] < limit[0] - 0.5 ||
    box[2] > limit[2] + 0.5 ||
    box[1] < limit[1] - 0.5 ||
    box[3] > limit[3] + 0.5
  );
}

/**
 * Every line, old and added, must be drawn where it can be seen: on the page, and inside the
 * area its text is clipped to (for a clip that isn't an upright rectangle, no further out than
 * the line went before). Refused otherwise, whether or not the text overflows. `old` is where
 * the line was, for one of the paragraph's own.
 */
function checkBounds(
  { analysis, para, lastLine }: Layout,
  s: Slot,
  start: number,
  end: number,
  old: ParaLine | null,
): void {
  const line = s.own ? (para.lines.find((l) => l.id === s.setup.id) as ParaLine) : lastLine;
  const top = s.baseline - (line.baseline - line.top);
  const bottom = s.baseline + (line.bottom - line.baseline);
  const box: Rect4 = [Math.min(start, end), top, Math.max(start, end), bottom];
  // Only where it goes further than the old line did (an old line may already poke out).
  if (old && !goesBeyond(box, [old.left, old.top, old.right, old.bottom])) {
    return;
  }
  const op = s.setup.first;
  if (
    goesBeyond(box, rectToFrame(para.rotation, analysis.bounds)) ||
    op.clipShaped ||
    (op.clip && goesBeyond(box, rectToFrame(para.rotation, op.clip)))
  ) {
    throw new Error(
      "Some of the new text would be hidden or off the page (a word too long for the space, say), so it can't be applied. Make it shorter.",
    );
  }
}

/** Line `i` of the new text as it's drawn (an empty one if the new text has fewer lines). */
function encodeLine(layout: Layout, lines: NewLine[], i: number): DrawnLine {
  const { para, fonts, centre, drawn } = layout;
  const { align } = para.info;
  const s = slotAt(layout, i);
  const { text: t, end } = lines[i] ?? { text: "", end: true };
  const op = s.setup.first;
  const toThousandths = (v: number) => (v * 1000) / (s.setup.unit * op.fs * op.th);
  const visual = drawn(t);
  const width = measure(layout, s, t);
  const edge = rightOf(layout, i);
  let start = s.start;
  // Read right to left, the last line of a justified paragraph lines up on the right.
  if (t && (align === "right" || (para.rtl && align === "justify" && end))) {
    start = edge - width;
  } else if (t && align === "centre") {
    start = centre - width / 2;
  }
  // Justified: stretched with a move after each space or, in Chinese, Japanese or Korean
  // without spaces, after each character.
  let space = 0;
  let letter = 0;
  const spaces = (visual.match(/ /g) ?? []).length;
  const count = [...visual].length;
  if (align === "justify" && !end && spaces > 0) {
    space = toThousandths((edge - start - width) / spaces);
  } else if (align === "justify" && !end && count > 1 && CJK.test(visual)) {
    letter = toThousandths((edge - start - width) / (count - 1));
  }
  const lead = s.own ? toThousandths(start - s.setup.start) : 0;
  const encoded = encode(visual, fonts.fonts, op, s.setup.spaceGap, s.setup.font.twoByte, {
    lead,
    space,
    letter,
  });
  // Each line as it's really drawn: a word split between lines takes other letter forms
  // (Arabic) than it had whole, which the font may not have.
  if (encoded.missing.length > 0) {
    throw missingError(encoded.missing, "this paragraph");
  }
  // Where it really ends: the whole advance (lead, letters, spacing and justifying moves).
  const reach = (s.own ? s.setup.start : start) + encoded.advance * s.setup.unit;
  if (t) {
    checkBounds(layout, s, start, reach, s.own ? (para.lines[i] as ParaLine) : null);
  }
  return { slot: s, encoded, start, width };
}

/** The operators for the lines added under the last one, drawn by its first operator. */
function addedLines(layout: Layout, lines: NewLine[], fontName: string | null): string {
  const { para, setups, last } = layout;
  const parts: string[] = [];
  const op = last.first;
  const m = mul(op.tlm, op.device);
  const det = m[0] * m[3] - m[1] * m[2];
  if (!(Math.abs(det) > 1e-12)) {
    throw new Error("This paragraph's position can't be worked out.");
  }
  let px = 0;
  let py = 0;
  for (let i = setups.length; i < lines.length; i++) {
    const { slot: s, encoded, start } = encodeLine(layout, lines, i);
    // The text space position (from the line matrix) that puts the glyph origin here.
    const [x, y] = fromFrame(para.rotation, start, s.baseline);
    const dx = x - m[4];
    const dy = y - m[5];
    const tx = (dx * m[3] - dy * m[2]) / det;
    const ty = (dy * m[0] - dx * m[1]) / det - op.ts;
    parts.push(`${formatNumber(tx - px)} ${formatNumber(ty - py)} Td`);
    parts.push(...drawRuns(encoded.pieces, op, last.font, fontName));
    px = tx;
    py = ty;
  }
  // Back to where the text was, so whatever comes next stays put.
  const back = (-(op.lineX + op.advance) * 1000) / (op.fs * op.th);
  parts.push(`${formatNumber(-px)} ${formatNumber(-py)} Td`);
  if (Math.abs(back) > 1e-4) {
    parts.push(`[${formatNumber(back)}] TJ`);
  }
  if (op.clipShaped) {
    throw new Error(
      "This paragraph is inside a shaped area that hides what's outside it, so it can't take more lines than it has.",
    );
  }
  return parts.join(" ");
}

/** The replacements for the paragraph's own lines; `tail` goes after the last one's text. */
function redrawnLines(
  layout: Layout,
  lines: NewLine[],
  { drawnLast, tail, fontName }: { drawnLast: DrawnLine; tail: string; fontName: string | null },
): EditMap {
  const { para, setups } = layout;
  const edits: EditMap = new Map();
  for (let i = 0; i < setups.length; i++) {
    const isLast = i === setups.length - 1;
    const line = isLast ? drawnLast : encodeLine(layout, lines, i);
    const { setup } = line.slot;
    const from = setup.start;
    const oldWidth = (para.lines[i] as ParaLine).right - from;
    // Measured from where the old line started, as for a line edit (left to right, whichever
    // way it reads); text moved left (to line it up on the right or centre) mustn't go past a
    // clipping edge either.
    checkClips({ ...setup, rtl: false }, line.start + line.width - from, oldWidth);
    const clip = setup.first.clip ? rectToFrame(para.rotation, setup.first.clip) : null;
    if (clip && line.start < Math.min(clip[0], from) - 0.5) {
      throw new Error(
        "The new text is too long for the space this paragraph is in: some of it would be hidden. Try something shorter.",
      );
    }
    lineReplacements(setup, line.encoded, fontName, edits, isLast ? tail : "");
  }
  return edits;
}

/** Where the old lines and `count` new ones are, in the paragraph's frame. */
function newRegion(layout: Layout, count: number): Rect4 {
  const { para, setups, lastLine, boxLeft, descent } = layout;
  const baselines = Array.from(
    { length: Math.max(count, setups.length) },
    (_, i) => slotAt(layout, i).baseline,
  );
  return [
    boxLeft,
    Math.min(...baselines) - (lastLine.baseline - lastLine.top),
    para.right,
    Math.max(...baselines) + descent,
  ];
}

function tooManyLines(): Error {
  return new Error(`The new text is too long for one paragraph (${MAX_NEW_LINES} lines at most).`);
}

/**
 * After a paragraph edit: every glyph drawn outside the paragraph must still be drawn where it
 * was, every line outside the new text's area must still be listed where it was, and the new
 * lines must be on the page.
 */
export function paragraphEditLooksRight(
  before: PageAnalysis,
  pid: number,
  plan: ParagraphPlan,
  afterGlyphs: Glyph[] | null,
  afterLines: PageLine[],
): boolean {
  const para = paragraphsOf(before)[pid];
  if (!para || !afterGlyphs) {
    return false;
  }
  const inPara = new Set(para.info.lines);
  const old = oldGlyphs(before, inPara, afterGlyphs);
  if (!old || !otherCharsStillThere(before, inPara, plan.region, afterLines)) {
    return false;
  }
  // The new glyphs (those that aren't the old ones outside the paragraph) must be on the page
  // and inside the area they're clipped to: overlapping what's below is allowed, hidden isn't.
  const fresh = afterGlyphs.filter((g) => !old.has(g));
  if (!fresh.every((g) => canBeSeen(g, before.bounds))) {
    return false;
  }
  // Every new line drawn, whether or not it runs into what's below. (By the glyphs
  // drawn rather than MuPDF's text, which mixes up lines drawn over each other.)
  const drawn = squash(fresh.map((g) => g.text).join(""));
  return plan.drawnLines.every((line) => drawn.includes(squash(line)));
}

const squash = (s: string) => s.replace(/\s+/g, "");

/** The glyphs that were outside the paragraph, as drawn now; null if one is gone or has moved. */
function oldGlyphs(
  before: PageAnalysis,
  inPara: ReadonlySet<number>,
  after: Glyph[],
): Set<Glyph> | null {
  // Glyphs, by where they're drawn.
  const grid = new Map<string, Glyph[]>();
  for (const g of after) {
    const key = `${Math.round(g.x * 4)}:${Math.round(g.y * 4)}`;
    const list = grid.get(key);
    if (list) {
      list.push(g);
    } else {
      grid.set(key, [g]);
    }
  }
  const used = new Set<Glyph>();
  for (const g of before.glyphs) {
    if (g.line >= 0 && inPara.has(g.line)) {
      continue;
    }
    const same = sameGlyph(grid, g, used);
    if (!same) {
      return null;
    }
    used.add(same);
  }
  return used;
}

/** The same glyph in the same place, if there's one that isn't used yet. */
function sameGlyph(
  grid: ReadonlyMap<string, Glyph[]>,
  g: Glyph,
  used: ReadonlySet<Glyph>,
): Glyph | null {
  const cx = Math.round(g.x * 4);
  const cy = Math.round(g.y * 4);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (const h of grid.get(`${cx + dx}:${cy + dy}`) ?? []) {
        const far = Math.abs(h.x - g.x) > 0.05 || Math.abs(h.y - g.y) > 0.05;
        if (!far && h.code === g.code && !used.has(h)) {
          return h;
        }
      }
    }
  }
  return null;
}

/**
 * What MuPDF reads, away from the new text: every character still there, where it was. (Its
 * lines may be grouped differently: text drawn in between can split one in two.)
 */
function otherCharsStillThere(
  before: PageAnalysis,
  inPara: ReadonlySet<number>,
  region: Rect4,
  after: PageLine[],
): boolean {
  const chars = new Map<string, number>();
  for (const ch of after.flatMap((l) => l.chars)) {
    const k = charKey(ch.c, ch.x, ch.y);
    chars.set(k, (chars.get(k) ?? 0) + 1);
  }
  return before.raw.every((old, i) => {
    if (inPara.has(before.groupOf[i] as number) || overlaps(old.bbox, region)) {
      return true;
    }
    return old.chars.every((ch) => /\s/.test(ch.c) || takeChar(chars, ch));
  });
}

const charKey = (c: string, x: number, y: number) =>
  `${c}@${Math.round(x * 20)}:${Math.round(y * 20)}`;

/** Take a character off the count, from its own cell or one next to it, in case it's on the
 * edge of one. False if there's none left. */
function takeChar(chars: Map<string, number>, ch: PageChar): boolean {
  for (let n = 0; n < 9; n++) {
    const k = charKey(ch.c, ch.x + ((n % 3) - 1) / 20, ch.y + (Math.floor(n / 3) - 1) / 20);
    const left = chars.get(k) ?? 0;
    if (left > 0) {
      chars.set(k, left - 1);
      return true;
    }
  }
  return false;
}

/** Whether a glyph starts and ends on the page and inside the area it's clipped to. */
function canBeSeen(g: Glyph, page: Rect4): boolean {
  const isIn = (box: Rect4, x: number, y: number) =>
    !(x < box[0] - 0.5 || x > box[2] + 0.5 || y < box[1] - 0.5 || y > box[3] + 0.5);
  const areas = g.op.clip ? [page, g.op.clip] : [page];
  return areas.every((box) => isIn(box, g.x, g.y) && isIn(box, g.ex, g.ey));
}
