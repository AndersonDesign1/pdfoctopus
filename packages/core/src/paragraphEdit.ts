// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Rewriting a paragraph with new text that flows from line to line inside its box (Phase 6,
// step 2; paragraphs.ts finds it).
//
// The new text is broken into lines with the paragraph's own font measurements, and each of the
// paragraph's lines is rewritten as a single line edit would be (textEdit.ts), so every line
// keeps its own place, font, colour and spacing. Justified lines are stretched with moves after
// each space. Lines left over are emptied; lines needed beyond the old ones are drawn under the
// last one, inside its own operator, which then puts the text position back exactly where it
// was, so nothing after it moves. Every other byte of the page is unchanged.

import { formatNumber } from "./contentStream";
import type { ParagraphData, ParaLine } from "./paragraphs";
import { paragraphsOf } from "./paragraphs";
import { BIDI_CONTROL, breakUnits, CJK } from "./scripts";
import type { PageAnalysis } from "./textAnalysis";
import type { EditMap, Encoded } from "./textDraw";
import { drawRuns, encode, finishEdits, lineReplacements } from "./textDraw";
import type { EditPlan } from "./textEdit";
import { checkDirection, drawnOrder } from "./textEdit";
import { readableFontName } from "./textFonts";
import type { Rect4 } from "./textGeometry";
import { fromFrame, mul, rectFromFrame, rectToFrame } from "./textGeometry";
import { MAX_PARAGRAPH_TEXT } from "./textLimits";
import type { FontChoice, LineSetup } from "./textLineSetup";
import { checkClips, missingError, pickFonts, prepareLine } from "./textLineSetup";
import type { PageLine } from "./textPage";
import { freeFontName } from "./textWrite";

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

const MAX_NEW_LINES = 400;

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
