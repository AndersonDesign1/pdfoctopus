// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Editing a line of text in place (Phase 6, step 1).
//
// MuPDF finds the lines of text on a page (textPage.ts). The page's content stream is parsed
// (contentStream.ts) and followed operator by operator, keeping the text state and
// transformation, to work out where every glyph it draws lands (textWalk.ts). Glyphs are matched
// to MuPDF's characters by position, which ties each line to the operators that draw it
// (textMatch.ts).
//
// An edit replaces only those operators. The first draws the new text, in the same font (or a
// standard font when the page's font lacks a character), from the same place, with the same
// colour, size and spacing, since everything else in the stream is left as it is. The others
// become a bare move ("[n] TJ") the length of what they drew, so any text after them in the
// same text object stays exactly where it was. Every other byte of the stream is unchanged.
//
// When anything is uncertain, the line is refused with a reason rather than risk the page.

import { BIDI_CONTROL, isolatedLetter, RTL, shapeArabic, toVisual } from "./scripts";
import type { PageAnalysis } from "./textAnalysis";
import type { EditMap, Encoded } from "./textDraw";
import { encode, finishEdits, lineReplacements } from "./textDraw";
import type { FontInfo, StandardFont } from "./textFonts";
import { readableFontName } from "./textFonts";
import type { Matrix6, Rect4 } from "./textGeometry";
import { rectFromFrame, rectToFrame, toFrame } from "./textGeometry";
import { MAX_LINE_TEXT } from "./textLimits";
import type { LineSetup } from "./textLineSetup";
import { checkClips, pickFonts, prepareLine } from "./textLineSetup";
import { MARKS, MATCH_TOLERANCE } from "./textMatch";
import type { PageChar, PageLine } from "./textPage";
import type { Glyph, Item, ShowOp } from "./textWalk";
import { freeFontName } from "./textWrite";

/** What an edit will do, worked out before it's made, so the user can be warned. */
export interface TextEditCheck {
  /** The font the new text will use, as people would name it. */
  font: string;
  /** Set when the line's own font lacks characters: the standard font used instead. */
  fallback: string | null;
  /** The characters the line's own font doesn't have. */
  missing: string[];
  /** The new text runs into the next thing on the line or off the page. */
  tooWide: boolean;
  /** The line used more than one font or size; the new text uses the first one. */
  mixedFonts: boolean;
  /** Width of the new text and the room it has, in points. */
  width: number;
  room: number;
}

export interface EditPlan {
  check: TextEditCheck;
  /** Byte-range replacements per stream index. */
  edits: EditMap;
  /** A standard font to add to the page's resources, under this name. */
  addFont: { name: string; font: StandardFont } | null;
  /** Where the new text goes (page space): the old text's box and the new text's, together. */
  region: Rect4;
}

/** Check new text for a line: one line, no control characters, not too long. */
export function checkNewText(text: string): string {
  if (typeof text !== "string") {
    throw new Error("The new text must be text");
  }
  if (/[\r\n\u2028\u2029]/.test(text)) {
    throw new Error("Type one line only. Splitting a line isn't supported yet.");
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused.
  if (/[\u0000-\u001f\u007f]/.test(text)) {
    throw new Error("The new text has a character that can't be written.");
  }
  if ([...text].length > MAX_LINE_TEXT) {
    throw new Error(`The new text is too long (${MAX_LINE_TEXT} characters at most).`);
  }
  if (BIDI_CONTROL.test(text)) {
    throw new Error(
      "The new text has a character that sets the direction of text, which can't be written.",
    );
  }
  return text;
}

/** Refuse text a line can't take for its direction: right-to-left text in a left-to-right line,
 * and vowel marks (which would need placing over their letters). */
export function checkDirection(setup: Pick<LineSetup, "rtl">, text: string): void {
  if (MARKS.test(text)) {
    throw new Error("Vowel marks can't be written yet.");
  }
  if (!setup.rtl && RTL.test(text)) {
    throw new Error(
      "Right-to-left text can only be written in a line that already reads right to left.",
    );
  }
}

/**
 * New text in the order its glyphs are drawn: for a line read right to left, with Arabic
 * letters in their joined forms, left to right as it's seen.
 */
export function drawnOrder(rtl: boolean, text: string, font?: FontInfo): string {
  if (!rtl) {
    return text;
  }
  let shaped = shapeArabic(text);
  if (font?.arabicForms) {
    // A font that maps joined forms gives a letter's isolated form as the plain letter.
    shaped = [...shaped]
      .map((c) => {
        const letter = isolatedLetter(c);
        return letter && font.encode(c) === null && font.encode(letter) !== null ? letter : c;
      })
      .join("");
  }
  return toVisual(shaped);
}

// ---------------------------------------------------------------------------------------------
// Lines drawn in more than one colour
//
// A line can be several operators in different colours (a black label with grey hint letters).
// Rewriting all of it as one run would paint it in the first operator's colour, and would draw
// the grey part where the first operator is in the drawing order, which a shape drawn between
// them can cover. So every character of the new text is given to the operator that drew the
// character it matches (what's typed before and after the changed part is matched letter for
// letter; the changed part goes to the operator of the first character it replaces).

/** Each character (code point) of the line as listed, with the op that draws it. */
function lineOwners(setup: LineSetup): { c: string; op: ShowOp }[] | null {
  const { line, ops, id } = setup;
  const glyphs = ops.flatMap((op) => op.glyphs.filter((g) => g.line === id));
  const ownerOf = (ch: PageChar): ShowOp | null => {
    let best: Glyph | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const g of glyphs) {
      const d = Math.hypot(g.x - ch.x, g.y - ch.y);
      if (d > MATCH_TOLERANCE) {
        continue;
      }
      const score = d + (g.text && g.text[0] === ch.c ? 0 : 1);
      if (score < bestScore) {
        bestScore = score;
        best = g;
      }
    }
    if (best) {
      return best.op;
    }
    // The extra letters of a ligature sit inside their glyph's width.
    const inside = glyphs.find(
      (g) =>
        ch.x >= Math.min(g.x, g.ex) - MATCH_TOLERANCE &&
        ch.x <= Math.max(g.x, g.ex) + MATCH_TOLERANCE &&
        ch.y >= Math.min(g.y, g.ey) - MATCH_TOLERANCE &&
        ch.y <= Math.max(g.y, g.ey) + MATCH_TOLERANCE,
    );
    return inside?.op ?? null;
  };
  const entries: { c: string; op: ShowOp | null }[] = [];
  let at = 0;
  for (const ch of line.chars) {
    // A space put between joined parts has no character of its own.
    if (!line.text.startsWith(ch.c, at) && line.text[at] === " ") {
      entries.push({ c: " ", op: null });
      at++;
    }
    if (!line.text.startsWith(ch.c, at)) {
      return null;
    }
    for (const c of ch.c) {
      entries.push({ c, op: ownerOf(ch) });
    }
    at += ch.c.length;
  }
  if (at !== line.text.length) {
    return null;
  }
  // Spaces no glyph draws belong to the character before (or after, at the start).
  let known: ShowOp | null = null;
  for (const e of entries) {
    if (e.op) {
      known = e.op;
    } else {
      e.op = known;
    }
  }
  known = null;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i] as { c: string; op: ShowOp | null };
    if (e.op) {
      known = e.op;
    } else {
      e.op = known;
    }
  }
  return entries.every((e) => e.op) ? (entries as { c: string; op: ShowOp }[]) : null;
}

/**
 * For a line whose ops are painted differently: the op to draw each character of the new text
 * (`drawn`, as code points) and its paint. Null when the line is all one paint, or can't be
 * followed (then the new text is drawn in the first op's paint, as for any line).
 */
function lineColours(
  setup: LineSetup,
  drawn: string[],
): { owners: ShowOp[]; paints: string[] } | null {
  const paints = new Set(setup.ops.map((op) => op.paint));
  if (paints.size < 2 || paints.has(null)) {
    return null;
  }
  const old = lineOwners(setup);
  if (!old) {
    return null;
  }
  const was = old.map((e) => e.c);
  let p = 0;
  while (p < was.length && p < drawn.length && was[p] === drawn[p]) {
    p++;
  }
  let s = 0;
  while (s < was.length - p && s < drawn.length - p && was.at(-(1 + s)) === drawn.at(-(1 + s))) {
    s++;
  }
  // The changed part goes to whoever drew the first character it replaces. When it only adds,
  // it takes the paint of the character before it (so text typed before a grey word isn't
  // grey), or of the one after it at the very start of the line.
  const replaces = p + s < was.length;
  const middle = (replaces || p === 0 ? (old[p] ?? old.at(-1)) : old[p - 1]) as {
    op: ShowOp;
  };
  const owners = drawn.map((_, j) => {
    if (j < p) {
      return (old[j] as { op: ShowOp }).op;
    }
    if (j >= drawn.length - s) {
      return (old[was.length - (drawn.length - j)] as { op: ShowOp }).op;
    }
    return middle.op;
  });
  return { owners, paints: owners.map((op) => op.paint as string) };
}

/**
 * How far a line can grow, along it: up to the next text beside it, or the page's edge. A line
 * read right to left grows to the left.
 */
function roomLimit(analysis: PageAnalysis, setup: LineSetup): number {
  const { rotation, line } = setup;
  const lineBox = rectToFrame(rotation, line.bbox);
  const page = rectToFrame(rotation, analysis.bounds);
  let limit = setup.rtl ? page[0] : page[2];
  for (let i = 0; i < analysis.lines.length; i++) {
    if (i === setup.id) {
      continue;
    }
    const other = rectToFrame(rotation, (analysis.lines[i] as PageLine).bbox);
    const overlap = Math.min(other[3], lineBox[3]) - Math.max(other[1], lineBox[1]);
    const smaller = Math.min(other[3] - other[1], lineBox[3] - lineBox[1]);
    if (overlap <= smaller / 2) {
      continue;
    }
    if (!setup.rtl && other[0] >= lineBox[2] - 1) {
      limit = Math.min(limit, other[0]);
    }
    if (setup.rtl && other[2] <= lineBox[0] + 1) {
      limit = Math.max(limit, other[2]);
    }
  }
  return limit;
}

/** How far an op moves along the line for the part of it that draws the line, in text space. */
function drawnWidth(setup: LineSetup, op: ShowOp): number {
  const [from, to] = setup.ranges.get(op) as [number, number];
  let width = 0;
  for (let i = from; i <= to; i++) {
    width += (op.items[i] as Item).tx;
  }
  return width;
}

/** A line's setup for rewriting one of its ops alone. */
function setupForOp(setup: LineSetup, op: ShowOp): LineSetup {
  const range = setup.ranges.get(op) as [number, number];
  const startItem = op.items[range[0]] as Item & { glyph: Glyph };
  const trm = op.trm as Matrix6;
  return {
    ...setup,
    ops: [op],
    ranges: new Map([[op, range]]),
    first: op,
    font: op.font as FontInfo,
    trm,
    startItem,
    unit: Math.hypot(trm[0], trm[1]) / (op.fs * op.th),
    start: toFrame(setup.rotation, startItem.glyph.x, startItem.glyph.y)[0],
  };
}

/** What an edit will do, for the user: in the line's font (`own`) or the one standing in. */
function describeEdit(
  setup: LineSetup,
  own: FontInfo,
  usesOwn: boolean,
  plan: Pick<TextEditCheck, "missing" | "tooWide" | "width" | "room"> & {
    fallback: StandardFont | null;
  },
): TextEditCheck {
  const { fallback, missing, tooWide, width, room } = plan;
  const keys = new Set(setup.ops.map((op) => `${op.fontResource}@${op.fs}`));
  return {
    font: readableFontName(usesOwn || !fallback ? own.baseFont : fallback),
    fallback: fallback ? readableFontName(fallback) : null,
    missing,
    tooWide,
    mixedFonts: keys.size > 1,
    width,
    room,
  };
}

/**
 * Rewrite only the ops whose text changes, each in its own font and paint and where it was in
 * the drawing order, or null if that can't be done (an op that would have to grow past ones
 * drawn after it on the line, or two different stand-in fonts): then the whole line is rewritten
 * as one run with colour changes.
 */
function planLayered(
  analysis: PageAnalysis,
  text: string,
  setup: LineSetup,
  owners: ShowOp[],
): EditPlan | null {
  const old = lineOwners(setup) as { c: string; op: ShowOp }[];
  const cps = [...text];
  const { rotation, line } = setup;
  const along = (op: ShowOp) => {
    const g = (op.items[(setup.ranges.get(op) as [number, number])[0]] as Item & { glyph: Glyph })
      .glyph;
    return toFrame(rotation, g.x, g.y)[0];
  };
  const lastStart = Math.max(...setup.ops.map(along));
  const lineBox = rectToFrame(rotation, line.bbox);
  const limit = roomLimit(analysis, setup);

  const subs: LineSetup[] = [];
  const edits: EditMap = new Map();
  let fallback: StandardFont | null = null;
  const missing: string[] = [];
  // Where each op's text ends once edited, along the line: the unchanged ops count too, so the
  // width is that of the whole new line.
  const ends: number[] = [];
  let tooWide = false;
  let reach = lineBox[2];
  let usesOwn = false;
  const work: { sub: LineSetup; encoded: Encoded }[] = [];
  for (const op of setup.ops) {
    const mine = cps.filter((_, j) => owners[j] === op).join("");
    const was = old
      .filter((e) => e.op === op)
      .map((e) => e.c)
      .join("");
    if (mine === was) {
      const kept = drawnWidth(setup, op);
      const trm = op.trm as Matrix6;
      const unit = Math.hypot(trm[0], trm[1]) / (op.fs * op.th);
      ends.push(along(op) + Math.abs(kept * unit));
      continue;
    }
    const sub = setupForOp(setup, op);
    const fonts = pickFonts(sub, mine);
    if (fonts.fallback) {
      if (fallback && fallback !== fonts.fallback) {
        return null;
      }
      fallback = fonts.fallback;
    }
    missing.push(...fonts.missing.filter((c) => !missing.includes(c)));
    const encoded = encode(mine, fonts.fonts, op, setup.spaceGap, sub.font.twoByte);
    if (encoded.usesOwn) {
      usesOwn = true;
    }
    const wide = Math.abs(encoded.advance * sub.unit);
    const oldWide = Math.abs(drawnWidth(setup, op) * sub.unit);
    const last = sub.start >= lastStart - 1e-6;
    // Ops drawn after it stay where they are: this one can't grow into them.
    if (!last && wide > oldWide + 0.5) {
      return null;
    }
    const space = last ? Math.max(0, limit - sub.start - 1) : oldWide + 0.5;
    if (wide > space && wide > oldWide + 0.5) {
      tooWide = true;
    }
    checkClips(sub, wide, oldWide);
    ends.push(sub.start + wide);
    reach = Math.max(reach, sub.start + wide);
    subs.push(sub);
    work.push({ sub, encoded });
  }
  if (work.length === 0) {
    return null;
  }
  const fontName = fallback ? freeFontName(analysis, fallback) : null;
  for (const { sub, encoded } of work) {
    lineReplacements(sub, encoded, fontName, edits);
  }
  const first = (work[0] as { sub: LineSetup }).sub;
  // The whole new line, from where it starts, and the room it has from the same place.
  const width = Math.max(...ends) - setup.start;
  const room = Math.max(0, limit - setup.start - 1);
  const check = describeEdit(setup, first.font, usesOwn, {
    fallback,
    missing,
    tooWide,
    width,
    room,
  });
  const region = rectFromFrame(rotation, [
    Math.min(lineBox[0], ...subs.map((s) => s.start)),
    lineBox[1],
    reach,
    lineBox[3],
  ]);
  return {
    check,
    edits: finishEdits(edits, subs),
    addFont: fallback && fontName ? { name: fontName, font: fallback } : null,
    region,
  };
}

/**
 * Work out an edit of a line: which font, whether it fits, and the replacement for each
 * operator. Throws (in plain words) when it can't be done.
 */
export function planLineEdit(analysis: PageAnalysis, id: number, newText: string): EditPlan {
  const text = checkNewText(newText);
  const setup = prepareLine(analysis, id);
  checkDirection(setup, text);
  const { first, line, rotation, start } = setup;
  const drawn = drawnOrder(setup.rtl, text, setup.font);
  // A line drawn in more than one colour keeps each glyph's own: see lineColours.
  const colours = setup.rtl ? null : lineColours(setup, [...drawn]);
  if (colours) {
    const layered = planLayered(analysis, text, setup, colours.owners);
    if (layered) {
      return layered;
    }
  }
  const fonts = pickFonts(setup, drawn);
  let encoded = encode(drawn, fonts.fonts, first, setup.spaceGap, setup.font.twoByte, {
    paints: colours?.paints,
  });

  // Width and room, along the line in page space. A line read right to left keeps its right
  // edge and grows to the left.
  const width = Math.abs(encoded.advance * setup.unit);
  const lineBox = rectToFrame(rotation, line.bbox);
  const limit = roomLimit(analysis, setup);
  const room = Math.max(0, setup.rtl ? setup.end - limit - 1 : limit - start - 1);
  const oldWidth = (setup.rtl ? setup.end : lineBox[2]) - start;
  const tooWide = width > room && width > oldWidth + 0.5;
  checkClips(setup, width, oldWidth);
  if (setup.rtl) {
    // Moved along so it ends where the line did.
    const lead = ((oldWidth - width) * 1000) / (setup.unit * first.fs * first.th);
    encoded = encode(drawn, fonts.fonts, first, setup.spaceGap, setup.font.twoByte, { lead });
  }

  const check = describeEdit(setup, setup.font, encoded.usesOwn, {
    fallback: fonts.fallback,
    missing: fonts.missing,
    tooWide,
    width,
    room,
  });
  const fontName = fonts.fallback ? freeFontName(analysis, fonts.fallback) : null;
  const edits: EditMap = new Map();
  lineReplacements(setup, encoded, fontName, edits);
  // The old text's box and where the new text will be, along the line (right to left text is
  // kept at its right end).
  const along: [number, number] = setup.rtl
    ? [Math.min(lineBox[0], setup.end - width), Math.max(lineBox[2], setup.end)]
    : [Math.min(lineBox[0], start), Math.max(lineBox[2], start + width)];
  const region = rectFromFrame(rotation, [along[0], lineBox[1], along[1], lineBox[3]]);
  return {
    check,
    edits: finishEdits(edits, [setup]),
    addFont: fonts.fallback && fontName ? { name: fontName, font: fonts.fallback } : null,
    region,
  };
}
