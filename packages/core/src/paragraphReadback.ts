// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reading a page again after a paragraph edit, to check nothing else on it changed.

import type { ParagraphPlan } from "./paragraphEdit";
import { paragraphsOf } from "./paragraphs";
import type { PageAnalysis } from "./textAnalysis";
import type { Rect4 } from "./textGeometry";
import { overlaps } from "./textGeometry";
import type { PageChar, PageLine } from "./textPage";
import type { Glyph } from "./textWalk";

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
