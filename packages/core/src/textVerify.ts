// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Checking a text edit before it's kept (Phase 6 quality). Once the new content is on the page,
// three things are checked, and if any fails the engine puts the page back and says which:
//
//   1. Glyphs really drawn: every character typed is drawn, with something visible, by a glyph
//      the font has (not .notdef, not blank).
//   2. Reads back as typed: the text the page now gives, around the edit, is what was typed
//      (ignoring spaces and line breaks, and with ligatures such as "ﬁ" read as "fi").
//   3. Nothing else changed: the page drawn before and after is the same outside the edited
//      region, and so is the text MuPDF reads there.
//
// The page is drawn at scale 1 (one pixel a point) without its annotations, which a text edit
// never touches. That keeps the comparison to one cheap render each way.

import * as mupdf from "mupdf";
import type { PageAnalysis } from "./textAnalysis";
import type { Rect4 } from "./textGeometry";
import { EDIT_REFUSED_PREFIX } from "./textLimits";
import { quoteList } from "./textLineSetup";
import type { PageChar, PageLine } from "./textPage";
import { partnerless, replacementReadback } from "./textReadback";

/** The page's content (no annotations) drawn on white at one pixel a point. */
export interface ContentPixels {
  width: number;
  height: number;
  /** Red, green and blue for each pixel. */
  pixels: Uint8ClampedArray;
  /** Pixels a point: 1, less for a huge page (see MAX_PIXELS). */
  scale: number;
  /** Where the first pixel is, in device pixels (the page's top-left corner times `scale`). */
  originX: number;
  originY: number;
}

/** The most pixels a page is drawn with, for the same reason the viewer caps its renders. */
export const MAX_PIXELS = 16_000_000;

export function renderContent(page: mupdf.PDFPage): ContentPixels {
  const bounds = page.getBounds();
  const area = Math.max(1, (bounds[2] - bounds[0]) * (bounds[3] - bounds[1]));
  // A page too big to draw at a pixel a point is drawn smaller, both times, so what's compared
  // stays like for like.
  const scale = area > MAX_PIXELS ? Math.sqrt(MAX_PIXELS / area) : 1;
  const matrix = scale === 1 ? mupdf.Matrix.identity : mupdf.Matrix.scale(scale, scale);
  const box: mupdf.Rect = [
    Math.floor(bounds[0] * scale),
    Math.floor(bounds[1] * scale),
    Math.ceil(bounds[2] * scale),
    Math.ceil(bounds[3] * scale),
  ];
  const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, box, false);
  try {
    pixmap.clear(255);
    const device = new mupdf.DrawDevice(mupdf.Matrix.identity, pixmap);
    try {
      page.runPageContents(device, matrix);
      device.close();
    } finally {
      device.destroy();
    }
    return {
      width: pixmap.getWidth(),
      height: pixmap.getHeight(),
      pixels: new Uint8ClampedArray(pixmap.getPixels()),
      scale,
      originX: box[0],
      originY: box[1],
    };
  } finally {
    pixmap.destroy();
  }
}

/** Space round the edited region that's allowed to change, in points. */
export const REGION_PADDING = 2;
/**
 * A pixel counts as changed when a colour channel moves by more than this (of 255). Text after
 * an edit in the same operator is moved back by a computed amount, so it can sit a few
 * millionths of a point off, which turns a pixel on a sub-pixel step over: that shows as a
 * small change, so smaller ones are ignored.
 */
export const PIXEL_THRESHOLD = 32;
/**
 * How many pixels outside the region may still differ by more than that. Across all the
 * fixtures the sub-pixel cases come to a few pixels at most; a character that really moved or
 * appeared is dozens, and is caught by the text comparison too.
 */
export const PIXEL_TOLERANCE = 64;
/** The least difference between lightest and darkest pixel under a glyph for it to be drawn. */
const INK = 8;

export interface VerifyInput {
  before: PageAnalysis;
  /** The listed lines being replaced. */
  oldLines: number[];
  /** Where the new text goes (page space), as planned. */
  region: Rect4;
  /** What was typed. */
  typed: string;
  /** Text that reads right to left or is turned can't be read back in order: only its letters. */
  lettersOnly: boolean;
  /** The new text may run over what's below it, so what's read there can be mixed up. */
  mayOverlap: boolean;
  beforePixels: ContentPixels;
  /** Where the glyphs are that the edit redraws (see rewrittenGlyphs). */
  rewritten: { x: number; y: number }[];
  /** The page with the edit made but the new text drawn invisibly. */
  hiddenPixels: ContentPixels;
  afterPixels: ContentPixels;
  afterLines: PageLine[];
}

const squash = (s: string) => s.normalize("NFKC").replace(/\s+/g, "");
// Characters that draw nothing on their own: marks, joiners, soft hyphens.
const NO_INK = /[\p{M}\p{Cf}\p{Z}\p{C}]/u;
const visible = (c: string) => !NO_INK.test(c);

function inside(x: number, y: number, r: Rect4): boolean {
  return x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3];
}

function letterCounts(s: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const c of squash(s)) {
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  return counts;
}

/** Whether every letter in `want` is in `have`, as often as it's wanted. */
function hasLetters(want: Map<string, number>, have: Map<string, number>): boolean {
  for (const [c, n] of want) {
    if ((have.get(c) ?? 0) < n) {
      return false;
    }
  }
  return true;
}

/** The pixels of a box (page space), clipped to the render, or null if none are on it. */
function pixelBox(pix: ContentPixels, box: Rect4): [number, number, number, number] | null {
  const x0 = Math.max(0, Math.floor(box[0] * pix.scale - pix.originX));
  const y0 = Math.max(0, Math.floor(box[1] * pix.scale - pix.originY));
  const x1 = Math.min(pix.width, Math.ceil(box[2] * pix.scale - pix.originX));
  const y1 = Math.min(pix.height, Math.ceil(box[3] * pix.scale - pix.originY));
  return x1 <= x0 || y1 <= y0 ? null : [x0, y0, x1, y1];
}

/**
 * Whether a glyph that was already on the page (same letter, same place) still shows something:
 * its box has lighter and darker pixels. Each channel on its own: red text on black has no
 * spread in the darkest channel, but the red channel has.
 */
function hasInk(pix: ContentPixels, box: Rect4): boolean {
  const at = pixelBox(pix, box);
  if (!at) {
    return true; // Off the page: the text-reading checks cover it.
  }
  const lo = [255, 255, 255];
  const hi = [0, 0, 0];
  for (let y = at[1]; y < at[3]; y++) {
    for (let x = at[0]; x < at[2]; x++) {
      const i = (y * pix.width + x) * 3;
      for (let c = 0; c < 3; c++) {
        const v = pix.pixels[i + c] as number;
        if (v < (lo[c] as number)) {
          lo[c] = v;
        }
        if (v > (hi[c] as number)) {
          hi[c] = v;
        }
      }
    }
  }
  return Math.max(...hi.map((h, c) => h - (lo[c] as number))) >= INK;
}

/**
 * Whether a new glyph draws something of its own: its box looks different from the same box in
 * the page made with the new text invisible. Whatever is under it (a checkerboard, a picture,
 * the old text) is in both, so only the glyph's ink shows as a difference.
 */
function drawsInk(hidden: ContentPixels, after: ContentPixels, box: Rect4): boolean {
  const at = pixelBox(after, box);
  if (!at) {
    return true; // Off the page: the text-reading checks cover it.
  }
  // Not like for like (the edit changed the page's size): the page is refused anyway.
  if (hidden.width !== after.width || hidden.height !== after.height) {
    return hasInk(after, box);
  }
  for (let y = at[1]; y < at[3]; y++) {
    for (let x = at[0]; x < at[2]; x++) {
      const i = (y * after.width + x) * 3;
      for (let c = 0; c < 3; c++) {
        if (Math.abs((after.pixels[i + c] as number) - (hidden.pixels[i + c] as number)) >= INK) {
          return true;
        }
      }
    }
  }
  return false;
}

const unmatched = (a: PageChar[], b: PageChar[]) => partnerless(a, b).size;

/**
 * Check an edit that is on the page now. Returns why it can't be kept, in plain words for the
 * user, or null when all three checks pass.
 */
export function verifyTextEdit(input: VerifyInput): string | null {
  const { before, region: planned, afterPixels, afterLines } = input;
  const old = input.oldLines.map((i) => (before.lines[i] as PageLine).bbox);
  const box: Rect4 = [planned[0], planned[1], planned[2], planned[3]];
  for (const b of old) {
    box[0] = Math.min(box[0], b[0]);
    box[1] = Math.min(box[1], b[1]);
    box[2] = Math.max(box[2], b[2]);
    box[3] = Math.max(box[3], b[3]);
  }
  const padded: Rect4 = [
    box[0] - REGION_PADDING,
    box[1] - REGION_PADDING,
    box[2] + REGION_PADDING,
    box[3] + REGION_PADDING,
  ];
  const group = new Set(input.oldLines);

  // The lines now on the page that weren't there before, by what they say and where.
  const unchanged = new Map<string, Rect4[]>();
  for (let i = 0; i < before.raw.length; i++) {
    if (group.has(before.groupOf[i] as number)) {
      continue;
    }
    const l = before.raw[i] as PageLine;
    const list = unchanged.get(l.text);
    if (list) {
      list.push(l.bbox);
    } else {
      unchanged.set(l.text, [l.bbox]);
    }
  }
  const fresh = afterLines.filter(
    (l) =>
      !(unchanged.get(l.text) ?? []).some((b) =>
        b.every((v, k) => Math.abs(v - (l.bbox[k] as number)) < 0.5),
      ),
  );
  const freshChars = fresh.flatMap((l) => l.chars).filter((ch) => inside(ch.x, ch.y, padded));
  // 1. Glyphs really drawn.
  const typedLetters = letterCounts(input.typed);
  const cannot = new Set<string>();
  // Letters whose glyph the font has, but that show nothing where they were put.
  const hidden = new Set<string>();
  // A character is new, or redrawn by the edit where an old one was (the same letter in the
  // same place): either must show ink of their own. Others are in operators the edit left
  // alone, drawn the same either way, and are judged as they stand.
  const redrawn = partnerless(
    freshChars,
    before.raw.flatMap((l) => l.chars),
  );
  const wasRewritten = (ch: PageChar) =>
    input.rewritten.some((g) => Math.abs(g.x - ch.x) < 0.5 && Math.abs(g.y - ch.y) < 0.5);
  for (const ch of freshChars) {
    // White text (a hidden note on a white page) leaves nothing to see however it's drawn.
    if (!visible(ch.c) || ch.c === "\uFFFD" || ch.color.every((v) => v >= 0.95)) {
      continue;
    }
    const letters = squash(ch.c);
    if (![...letters].every((c) => typedLetters.has(c))) {
      continue;
    }
    // A box with no width (the second letter of a ligature) has no ink of its own to find.
    const flat = (ch.box[2] - ch.box[0]) * (ch.box[3] - ch.box[1]) < 1;
    const shows =
      flat || !(redrawn.has(ch) || wasRewritten(ch))
        ? hasInk(afterPixels, ch.box)
        : drawsInk(input.hiddenPixels, afterPixels, ch.box);
    if (!shows) {
      for (const c of letters) {
        hidden.add(c);
      }
    }
  }
  if (freshChars.some((ch) => ch.c === "\uFFFD")) {
    // A glyph the font hasn't (.notdef) reads back as U+FFFD: name the typed letters not found.
    const have = new Map<string, number>();
    for (const ch of freshChars) {
      for (const c of squash(ch.c)) {
        have.set(c, (have.get(c) ?? 0) + 1);
      }
    }
    for (const [c, n] of typedLetters) {
      if ((have.get(c) ?? 0) < n) {
        cannot.add(c);
      }
    }
    if (cannot.size === 0) {
      cannot.add("some of the characters");
    }
  }
  if (cannot.size > 0) {
    const list = [...cannot];
    const named = list[0] === "some of the characters" ? list[0] : quoteList(list);
    return `${EDIT_REFUSED_PREFIX} the font can't draw ${named}.`;
  }
  if (hidden.size > 0) {
    // The glyphs are in the font, so it isn't the font's fault: they'd be drawn blank, or
    // covered, or in the page's own background colour.
    return `${EDIT_REFUSED_PREFIX} the edit wouldn't look right: ${quoteList([...hidden])} wouldn't show on the page.`;
  }

  // 2. Reads back as typed, and the old words are gone (shortening "Paper Co." to "Paper" still
  //    contains what was typed if the old line is left in place).
  const want = squash(input.typed);
  const have = new Map<string, number>();
  for (const ch of freshChars) {
    for (const c of squash(ch.c)) {
      have.set(c, (have.get(c) ?? 0) + 1);
    }
  }
  const letters = hasLetters(letterCounts(input.typed), have);
  const near = fresh
    .filter((l) => inside((l.bbox[0] + l.bbox[2]) / 2, (l.bbox[1] + l.bbox[3]) / 2, padded))
    .sort((a, b) => a.bbox[3] - b.bbox[3] || a.bbox[0] - b.bbox[0]);
  const seen = squash(near.map((l) => l.text).join(" "));
  let ok = true;
  if (want) {
    // Exactly what was typed, once the text that was already there (a hint beside the line, say)
    // is taken out of what's read: "Hix" is not "Hi".
    const exact = replacementReadback(before, group, near) === want;
    ok = input.lettersOnly ? letters : exact || (input.mayOverlap && letters);
  }
  if (ok && !input.lettersOnly && !input.mayOverlap) {
    for (const i of input.oldLines) {
      const old = squash((before.lines[i] as PageLine).text);
      if (old && !want.includes(old) && seen.includes(old)) {
        ok = false;
      }
    }
  }
  if (!ok) {
    return `${EDIT_REFUSED_PREFIX} the page wouldn't show what you typed.`;
  }

  // 3. Nothing else changed: the text read outside the region, and the pixels.
  const outside = (ch: PageChar) => !inside(ch.x, ch.y, padded) && !/\s/.test(ch.c);
  const was = before.raw
    .filter((_, i) => !group.has(before.groupOf[i] as number))
    .flatMap((l) => l.chars)
    .filter(outside);
  const now = afterLines.flatMap((l) => l.chars).filter(outside);
  const changed = unmatched(was, now) + unmatched(now, was) > 0;
  const other = `${EDIT_REFUSED_PREFIX} the edit would have changed other parts of the page.`;
  if (changed) {
    return other;
  }
  const { width, height, pixels } = afterPixels;
  const old_ = input.beforePixels;
  if (old_.width !== width || old_.height !== height || old_.scale !== afterPixels.scale) {
    return other;
  }
  const k = afterPixels.scale;
  const x0 = (box[0] - REGION_PADDING) * k - afterPixels.originX;
  const y0 = (box[1] - REGION_PADDING) * k - afterPixels.originY;
  const x1 = (box[2] + REGION_PADDING) * k - afterPixels.originX;
  const y1 = (box[3] + REGION_PADDING) * k - afterPixels.originY;
  let differing = 0;
  for (let y = 0; y < height; y++) {
    const rowInside = y + 1 >= y0 && y <= y1;
    for (let x = 0; x < width; x++) {
      // A pixel straddling the region's edge counts as inside it.
      if (rowInside && x + 1 >= x0 && x <= x1) {
        continue;
      }
      const i = (y * width + x) * 3;
      if (
        (Math.abs((pixels[i] as number) - (old_.pixels[i] as number)) > PIXEL_THRESHOLD ||
          Math.abs((pixels[i + 1] as number) - (old_.pixels[i + 1] as number)) > PIXEL_THRESHOLD ||
          Math.abs((pixels[i + 2] as number) - (old_.pixels[i + 2] as number)) > PIXEL_THRESHOLD) &&
        ++differing > PIXEL_TOLERANCE
      ) {
        return other;
      }
    }
  }
  return null;
}
