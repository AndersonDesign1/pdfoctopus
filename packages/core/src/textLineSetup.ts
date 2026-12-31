// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What an edit needs to know about a line first: where it starts, its fonts and its clips.

import { ARABIC, CJK, isArabicForm, RTL, unshapeArabic } from "./scripts";
import type { PageAnalysis } from "./textAnalysis";
import { encode } from "./textDraw";
import type { FontInfo, StandardFont } from "./textFonts";
import { standardFontFor, standardFontInfo } from "./textFonts";
import type { Matrix6 } from "./textGeometry";
import { readingRotation, rectToFrame, toFrame } from "./textGeometry";
import { isRightToLeft, MATCH_TOLERANCE, mergeStyle, rangeIn } from "./textMatch";
import type { PageChar, PageLine } from "./textPage";
import type { Glyph, Item, ShowOp } from "./textWalk";

/** What's known about an editable line, for rewriting it. */
export interface LineSetup {
  id: number;
  line: PageLine;
  /** The operators that draw it, and where its glyphs are in each one's items. */
  ops: ShowOp[];
  ranges: Map<ShowOp, [number, number]>;
  /** The op with its first glyph, which draws the new text, and that op's font. */
  first: ShowOp;
  font: FontInfo;
  trm: Matrix6;
  rotation: number;
  /** The first glyph's item in `first`. */
  startItem: Item & { glyph: Glyph };
  /** A space's width (thousandths of the font size), for fonts that leave a gap instead. */
  spaceGap: number;
  /** Page units per unit of text space along the line, at the first op. */
  unit: number;
  /** Where the line starts, along it (x in the line's frame): its left end as it's seen. */
  start: number;
  /** Whether it reads right to left, and (for such a line) where its glyphs end on the right. */
  rtl: boolean;
  end: number;
}

/** Everything needed to rewrite an editable line. Throws (in plain words) if it can't be. */
export function prepareLine(analysis: PageAnalysis, id: number): LineSetup {
  const info = analysis.infos[id];
  const ops = analysis.lineOps.get(id);
  if (!info || !ops || ops.length === 0) {
    throw new Error(info?.reason ?? "That line isn't on the page");
  }
  const line = analysis.lines[id] as PageLine;
  const rtl = isRightToLeft(line);
  const glyphs = ops.flatMap((op) => op.glyphs.filter((g) => g.line === id));
  const along = (g: Glyph, end = false) =>
    toFrame(readingRotation(g.op.trm as Matrix6) ?? 0, end ? g.ex : g.x, end ? g.ey : g.y)[0];
  // Text read right to left is drawn left to right: the new text starts at its left end.
  const first = (
    rtl ? glyphs.reduce((a, b) => (along(b) < along(a) ? b : a)) : firstGlyphOf(line, ops, id)
  ).op;
  const trm = first.trm as Matrix6;
  const rotation = readingRotation(trm) ?? 0;
  const ranges = new Map<ShowOp, [number, number]>();
  for (const op of ops) {
    const range = rangeIn(op, id, line);
    if (!range) {
      throw new Error(
        "This line is drawn mixed in with other text, so it can't be edited on its own yet.",
      );
    }
    ranges.set(op, range);
  }
  // Where the new text starts: the first of the line's glyphs in the first op.
  const startItem = first.items[(ranges.get(first) as [number, number])[0]] as Item & {
    glyph: Glyph;
  };
  return {
    id,
    line,
    ops,
    ranges,
    first,
    font: first.font as FontInfo,
    trm,
    rotation,
    startItem,
    spaceGap: estimateSpace(line, ops, id),
    unit: Math.hypot(trm[0], trm[1]) / (first.fs * first.th),
    start: toFrame(rotation, startItem.glyph.x, startItem.glyph.y)[0],
    rtl,
    end: Math.max(...glyphs.map((g) => along(g, true))),
  };
}

/** The fonts to write new text in, and the standard font standing in, if any. */
export interface FontChoice {
  fonts: [number, FontInfo][];
  fallback: StandardFont | null;
  /** The characters the line's own font doesn't have. */
  missing: string[];
}

/**
 * In the line's own font if it has every character. If not, in a standard font that looks like
 * it: all of the text if the standard font has every character, else only the characters the
 * line's font lacks. Throws if neither has some character.
 */
export function pickFonts(
  setup: LineSetup,
  text: string,
  { mixFirst = false, where = "this line" } = {},
): FontChoice {
  const { font, first, spaceGap } = setup;
  const own = encode(text, [[0, font]], first, spaceGap, font.twoByte);
  if (own.missing.length === 0) {
    return { fonts: [[0, font]], fallback: null, missing: [] };
  }
  const fallback = pickStandardFont(font, setup.line, setup.ops, setup.id);
  const standard = standardFontInfo(fallback);
  // A paragraph keeps its own font for the characters it has (mixFirst).
  let fonts: [number, FontInfo][] = mixFirst
    ? [
        [0, font],
        [1, standard],
      ]
    : [[1, standard]];
  let encoded = encode(text, fonts, first, spaceGap, font.twoByte);
  if (encoded.missing.length > 0 && !mixFirst) {
    fonts = [
      [0, font],
      [1, standard],
    ];
    encoded = encode(text, fonts, first, spaceGap, font.twoByte);
  }
  if (encoded.missing.length > 0) {
    throw missingError(encoded.missing, where);
  }
  return { fonts, fallback, missing: own.missing };
}

/** Why characters can't be written, in plain words (by the kind of writing they are). */
export function missingError(missing: string[], where: string): Error {
  const them = (list: string[]) => (list.length === 1 ? "it" : "them");
  const cjk = missing.filter((c) => CJK.test(c));
  if (cjk.length > 0) {
    return new Error(
      `${quoteList(cjk)} can't be written in ${where}: its font doesn't have ${them(cjk)} (fonts are often embedded with only the characters used), and there's no standard font for Chinese, Japanese or Korean to use instead.`,
    );
  }
  const arabic = [
    ...new Set(missing.filter((c) => isArabicForm(c) || ARABIC.test(c)).map(unshapeArabic)),
  ];
  if (arabic.length > 0) {
    return new Error(
      `${quoteList(arabic)} can't be written in ${where}: its font doesn't have ${them(arabic)} in the joined form needed here, and there's no standard font for Arabic to use instead.`,
    );
  }
  const rtl = missing.filter((c) => RTL.test(c));
  if (rtl.length > 0) {
    return new Error(
      `${quoteList(rtl)} can't be written in ${where}: its font doesn't have ${them(rtl)}, and there's no standard font for Hebrew to use instead.`,
    );
  }
  return new Error(
    `${quoteList(missing)} can't be written in ${where}: neither its font nor the standard fonts have ${them(missing)}.`,
  );
}

/** Refuse new text that would be cut off by a clipping area. */
export function checkClips(setup: LineSetup, width: number, oldWidth: number): void {
  // Under a clipping shape that isn't an upright rectangle, only its bounding box is known, and
  // longer text could go where the shape hides it: refused.
  if (setup.ops.some((op) => op.clipShaped) && width > oldWidth + 0.5) {
    throw new Error(
      "This line is inside a shaped area that hides what's outside it, so the new text can't be longer than the old.",
    );
  }
  // Past the edge of a clipping area, the end of the text would be cut off: refused. (Text read
  // right to left grows to the left, from where it ends.)
  if (setup.first.clip) {
    const clip = rectToFrame(setup.rotation, setup.first.clip);
    const past = setup.rtl
      ? setup.end - width < clip[0] - 0.5
      : setup.start + width > clip[2] + 0.5;
    if (past && width > oldWidth + 0.5) {
      throw new Error(
        "The new text is too long for the space this line is in: its end would be hidden. Try something shorter.",
      );
    }
  }
}

export function firstGlyphOf(line: PageLine, ops: ShowOp[], id: number): Glyph {
  // The glyph drawing the line's first character; the new text starts where its op starts.
  const all = ops.flatMap((op) => op.glyphs.filter((g) => g.line === id));
  for (const ch of line.chars) {
    if (/\s/.test(ch.c)) {
      continue;
    }
    const g = all.find((g) => Math.hypot(g.x - ch.x, g.y - ch.y) <= MATCH_TOLERANCE);
    if (g) {
      return g;
    }
  }
  return all[0] as Glyph;
}

/** A space's width on this line in thousandths of the font size, from the gaps between words. */
function estimateSpace(line: PageLine, ops: ShowOp[], id: number): number {
  const op = ops[0] as ShowOp;
  const unit = Math.hypot((op.trm as Matrix6)[0], (op.trm as Matrix6)[1]);
  const space = op.font?.encode(" ");
  if (space !== null && space !== undefined && op.font) {
    return op.font.width(space);
  }
  const glyphs = ops.flatMap((o) => o.glyphs.filter((g) => g.line === id));
  const gaps: number[] = [];
  for (let i = 0; i + 1 < line.chars.length; i++) {
    const ch = line.chars[i] as PageChar;
    if (ch.c !== " ") {
      continue;
    }
    const before = glyphs.find((g) => Math.hypot(g.ex - ch.x, g.ey - ch.y) <= 0.5);
    const next = line.chars[i + 1] as PageChar;
    if (!before) {
      continue;
    }
    const gap = Math.hypot(next.x - before.ex, next.y - before.ey);
    if (gap > 0 && unit > 0) {
      gaps.push((gap / unit) * 1000);
    }
  }
  if (gaps.length === 0) {
    return 300;
  }
  gaps.sort((a, b) => a - b);
  return Math.min(Math.max(gaps[Math.floor(gaps.length / 2)] as number, 150), 600);
}

/**
 * The standard font closest to a line's font: the same weight and slant, and of Helvetica,
 * Times and Courier the family that matches its style and comes closest to its widths.
 */
function pickStandardFont(font: FontInfo, line: PageLine, ops: ShowOp[], id: number): StandardFont {
  const style = mergeStyle(font.style, line.style);
  const glyphs = ops.flatMap((o) => o.glyphs.filter((g) => g.line === id));
  const original = glyphs.reduce((sum, g) => sum + (g.op.font?.width(g.code) ?? 0), 0);
  const text = glyphs.map((g) => g.text).join("");
  let best: StandardFont = standardFontFor("Helvetica", style);
  let bestScore = Number.POSITIVE_INFINITY;
  for (const family of ["Helvetica", "Times", "Courier"] as const) {
    const name = standardFontFor(family, style);
    const info = standardFontInfo(name);
    let width = 0;
    for (const ch of text) {
      const code = info.encode(ch);
      width += code === null ? 500 : info.width(code);
    }
    const ratio = original > 0 && width > 0 ? Math.abs(Math.log(width / original)) : 0;
    const wanted = style.mono ? "Courier" : style.serif ? "Times" : "Helvetica";
    const score = ratio + (family === wanted ? 0 : 0.35);
    if (score < bestScore) {
      bestScore = score;
      best = name;
    }
  }
  return best;
}

export function quoteList(chars: string[]): string {
  const q = chars.map((c) => `“${c}”`);
  if (q.length === 1) {
    return q[0] as string;
  }
  return `${q.slice(0, -1).join(", ")} and ${q.at(-1)}`;
}
