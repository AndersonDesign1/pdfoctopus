// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Writing the operators for a line's new text, and the bare moves that take the place of the
// operators it replaces.

import type { Operand } from "./contentStream";
import { formatName, formatNumber, hexString } from "./contentStream";
import type { PageAnalysis } from "./textAnalysis";
import type { EditPlan } from "./textEdit";
import type { FontInfo } from "./textFonts";
import type { LineSetup } from "./textLineSetup";
import type { Item, Marked, Place, ShowOp } from "./textWalk";
import { num } from "./textWalk";

/**
 * The new text as codes: a run of codes in one font (0 is the line's own font, 1 the standard
 * font standing in for it), or a gap where a space goes.
 */
type Piece = { font: number; codes: number[]; paint?: string } | { gap: number };

export interface Encoded {
  pieces: Piece[];
  /** Width along the line in text space, at the op's size and spacing. */
  advance: number;
  /** Characters none of the fonts has. */
  missing: string[];
  /** Whether any of it is in the line's own font. */
  usesOwn: boolean;
}

/** Byte-range replacements, per stream index. */
export type EditMap = Map<number, { start: number; end: number; text: string }[]>;

/**
 * The replacements that redraw a line with encoded text. `tail` is drawn straight after the new
 * text in the first op (more lines of a paragraph), and must leave the text state as it found it.
 */
export function lineReplacements(
  setup: LineSetup,
  encoded: Pick<Encoded, "pieces" | "advance">,
  standardName: string | null,
  edits: EditMap,
  tail = "",
): void {
  for (const op of setup.ops) {
    const [from, to] = setup.ranges.get(op) as [number, number];
    // Before and after the line, the op's own glyphs and moves are kept as they were.
    const before = showItems(op.items.slice(0, from));
    const after = op.items.slice(to + 1);
    let drawn = 0;
    for (let i = from; i <= to; i++) {
      drawn += (op.items[i] as Item).tx;
    }
    const parts: string[] = [];
    const prefix = linePrefix(op);
    if (prefix) {
      parts.push(prefix);
    }
    if (before) {
      parts.push(`[${before}] TJ`);
    }
    let advance = 0;
    if (op === setup.first) {
      parts.push(...drawRuns(encoded.pieces, op, setup.font, standardName));
      advance = encoded.advance;
    }
    // A move the length of what's gone, so whatever comes next stays where it was.
    const n = (-(drawn - advance) * 1000) / (op.fs * op.th);
    const rest = [Math.abs(n) > 1e-4 ? formatNumber(n) : "", showItems(after)]
      .filter(Boolean)
      .join(" ");
    if (rest) {
      parts.push(`[${rest}] TJ`);
    }
    if (op === setup.first && tail) {
      parts.push(tail);
    }
    addEdit(edits, op, parts.join(" "));
  }
}

export function addEdit(edits: EditMap, place: Place, text: string): void {
  const list = edits.get(place.stream) ?? [];
  list.push({ start: place.start, end: place.end, text });
  edits.set(place.stream, list);
}

/**
 * Drop marked content giving the old text of rewritten lines as "actual text" (it would still
 * read as the old words), sort the replacements and refuse overlapping ones.
 */
export function finishEdits(edits: EditMap, setups: LineSetup[]): EditMap {
  const ranges = new Map<ShowOp, [number, number]>();
  for (const s of setups) {
    for (const [op, r] of s.ranges) {
      ranges.set(op, r);
    }
  }
  const whole = (o: ShowOp) => {
    const r = ranges.get(o);
    return r !== undefined && r[0] === 0 && r[1] === o.items.length - 1;
  };
  const seen = new Set<Marked>();
  for (const op of ranges.keys()) {
    for (const m of op.marked) {
      if (seen.has(m) || !m.actualText || !m.end) {
        continue;
      }
      seen.add(m);
      if (m.ops.every(whole)) {
        addEdit(edits, m.begin, "");
        addEdit(edits, m.end, "");
      }
    }
  }
  for (const list of edits.values()) {
    list.sort((a, b) => a.start - b.start);
    for (let i = 1; i < list.length; i++) {
      if ((list[i] as { start: number }).start < (list[i - 1] as { end: number }).end) {
        throw new Error("This text's drawing instructions overlap, so it can't be edited safely.");
      }
    }
  }
  return edits;
}

/** Operators that an op does before drawing (a line move for ' and "), kept as they were. */
export function linePrefix(op: ShowOp): string {
  if (op.op === "'") {
    return "T* ";
  }
  if (op.op === '"') {
    const [aw, ac] = op.operands as [Operand, Operand];
    return `${formatNumber(num(aw))} Tw ${formatNumber(num(ac))} Tc T* `;
  }
  return "";
}

/** Items of a text-showing operator, as the inside of a TJ array. */
export function showItems(items: Item[]): string {
  const parts: string[] = [];
  let run: number[] = [];
  for (const item of items) {
    if ("glyph" in item) {
      run.push(...item.bytes);
      continue;
    }
    if (run.length > 0) {
      parts.push(hexString(run));
    }
    run = [];
    parts.push(formatNumber(item.value));
  }
  if (run.length > 0) {
    parts.push(hexString(run));
  }
  return parts.join(" ");
}

function showPieces(pieces: Piece[], twoByte: boolean): string {
  const parts: string[] = [];
  for (const p of pieces) {
    if ("gap" in p) {
      parts.push(formatNumber(-p.gap));
      continue;
    }
    const bytes: number[] = [];
    for (const code of p.codes) {
      if (twoByte) {
        bytes.push(code >> 8, code & 0xff);
      } else {
        bytes.push(code);
      }
    }
    parts.push(hexString(bytes));
  }
  return parts.join(" ");
}

/** The first font that has a character, and its code there. */
function firstWith(
  fonts: [number, FontInfo][],
  ch: string,
): { font: number; info: FontInfo; code: number } | null {
  for (const [font, info] of fonts) {
    const code = info.encode(ch);
    if (code !== null) {
      return { font, info, code };
    }
  }
  return null;
}

/**
 * The new text in fonts: each character in the first font that has it. A space no font can
 * draw (common in TeX fonts, which leave gaps instead) becomes a gap of `spaceGap` thousandths
 * of the font size. Fonts come with their number in Piece (0 own, 1 standard).
 *
 * Word spacing (Tw) applies to one-byte spaces. The standard font keeps the line's word
 * spacing when the line's own font showed it (a simple font); when the line's font is a
 * two-byte one, where Tw never applied, it's turned off for the standard font (drawRuns).
 */
export function encode(
  text: string,
  fonts: [number, FontInfo][],
  op: Pick<ShowOp, "fs" | "tc" | "tw" | "th">,
  spaceGap: number,
  ownTwoByte: boolean,
  extra: { lead?: number; space?: number; letter?: number; paints?: (string | null)[] } = {},
): Encoded {
  const pieces: Piece[] = [];
  const missing: string[] = [];
  let advance = 0;
  let usesOwn = false;
  // A move before the text (to align it) and after each space or each character (to justify
  // it), in thousandths of the font size.
  const gap = (value: number) => {
    if (Math.abs(value) < 1e-3) {
      return;
    }
    const last = pieces.at(-1);
    if (last && "gap" in last) {
      last.gap += value;
    } else {
      pieces.push({ gap: value });
    }
    advance += (value / 1000) * op.fs * op.th;
  };
  gap(extra.lead ?? 0);
  const chars = [...text];
  chars.forEach((ch, i) => {
    const normal = ch === "\u00a0" ? " " : ch;
    encodeChar(ch, normal, extra.paints?.[i] ?? undefined);
    if (normal === " " && extra.space) {
      gap(extra.space);
    }
    if (extra.letter && i < chars.length - 1) {
      gap(extra.letter);
    }
  });
  return { pieces, advance, missing, usesOwn };

  function encodeChar(ch: string, normal: string, paint?: string): void {
    const found = firstWith(fonts, normal);
    if (!found) {
      if (normal === " ") {
        gap(spaceGap);
      } else if (!missing.includes(ch)) {
        missing.push(ch);
      }
      return;
    }
    const { font, info, code } = found;
    if (font === 0) {
      usesOwn = true;
    }
    const last = pieces.at(-1);
    if (last && "codes" in last && last.font === font && last.paint === paint) {
      last.codes.push(code);
    } else {
      pieces.push(paint === undefined ? { font, codes: [code] } : { font, codes: [code], paint });
    }
    // Word spacing: only for a one-byte space, and not while a standard font stands in.
    const tw = !info.twoByte && code === 32 && !(font === 1 && ownTwoByte) ? op.tw : 0;
    advance += ((info.width(code) / 1000) * op.fs + op.tc + tw) * op.th;
  }
}

/**
 * Where the glyphs are that an edit of the lines in `lines` redraws (page space): those of the
 * lines drawn by an operator the plan rewrites. The new text goes where they were.
 */
export function rewrittenGlyphs(
  analysis: PageAnalysis,
  plan: Pick<EditPlan, "edits">,
  lines: number[],
): { x: number; y: number }[] {
  const mine = new Set(lines);
  return analysis.glyphs
    .filter(
      (g) => mine.has(g.line) && plan.edits.get(g.op.stream)?.some((e) => e.start === g.op.start),
    )
    .map((g) => ({ x: g.x, y: g.y }));
}

let hideNewText = false;

/**
 * Run `fn` (which plans an edit) so that the new text it plans is drawn invisibly (render mode
 * 3) and everything else is as planned. The page made from that plan, drawn, is the page as the
 * edit leaves it but for the new glyphs: what differs from the real edit is their ink.
 */
export function withHiddenNewText<T>(fn: () => T): T {
  hideNewText = true;
  try {
    return fn();
  } finally {
    hideNewText = false;
  }
}

/**
 * The operators that draw encoded text: TJ arrays, switching to the standard font (and back)
 * where it's used. Word spacing is turned off while the standard font is in use.
 */
export function drawRuns(
  pieces: Piece[],
  op: ShowOp,
  own: FontInfo,
  standardName: string | null,
): string[] {
  const parts: string[] = [];
  let current = 0;
  let run: Piece[] = [];
  // The paint (colours, render mode) the op had; pieces of another paint switch to theirs and
  // the op's own is put back after, for what follows.
  let paint = op.paint;
  const size = formatNumber(op.fs);
  const flush = () => {
    if (run.length > 0) {
      parts.push(`[${showPieces(run, current === 0 && own.twoByte)}] TJ`);
    }
    run = [];
  };
  // Word spacing never applied to the two-byte font's spaces, so it's off for the standard one.
  const resetTw = own.twoByte && op.tw !== 0;
  const switchTo = (font: number) => {
    flush();
    if (font === current || !standardName) {
      return;
    }
    if (font === 1) {
      if (resetTw) {
        parts.push("0 Tw");
      }
      parts.push(`${formatName(standardName)} ${size} Tf`);
    } else {
      parts.push(`${formatName(op.fontResource as string)} ${size} Tf`);
      if (resetTw) {
        parts.push(`${formatNumber(op.tw)} Tw`);
      }
    }
    current = font;
  };
  for (const piece of pieces) {
    if ("codes" in piece && piece.font !== current) {
      switchTo(piece.font);
    }
    if ("codes" in piece && piece.paint !== undefined && piece.paint !== paint) {
      flush();
      parts.push(piece.paint);
      if (hideNewText) {
        parts.push("3 Tr");
      }
      paint = piece.paint;
    }
    run.push(piece);
  }
  switchTo(0);
  flush();
  if (paint !== op.paint && op.paint !== null) {
    parts.push(op.paint);
  }
  if (hideNewText) {
    parts.unshift("3 Tr");
    if (paint === op.paint || op.paint === null) {
      parts.push(op.paint ?? `${formatNumber(op.tr)} Tr`);
    }
  }
  return parts;
}
