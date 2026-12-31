// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reading a page again after an edit, to check it changed what it should and nothing else.

import type { PageAnalysis } from "./textAnalysis";
import type { Rect4 } from "./textGeometry";
import { contains } from "./textGeometry";
import type { PageChar, PageLine } from "./textPage";

/**
 * The characters of `a` with no partner in `b`: the same character, within a tenth of a point
 * (or `within`, up to a point; a cell grid keeps it quick).
 */
export function partnerless(a: PageChar[], b: PageChar[], within = 0.1): Set<PageChar> {
  const cell = (v: number) => Math.floor(v);
  const grid = new Map<string, PageChar[]>();
  for (const ch of b) {
    const key = `${cell(ch.x)}:${cell(ch.y)}`;
    const list = grid.get(key);
    if (list) {
      list.push(ch);
    } else {
      grid.set(key, [ch]);
    }
  }
  const used = new Set<PageChar>();
  const missing = new Set<PageChar>();
  for (const ch of a) {
    const partner = freePartner(grid, ch, used, within);
    if (partner) {
      used.add(partner);
    } else {
      missing.add(ch);
    }
  }
  return missing;
}

/** The same character as `ch` within a distance of it that has no partner yet, or null. */
function freePartner(
  grid: ReadonlyMap<string, PageChar[]>,
  ch: PageChar,
  used: ReadonlySet<PageChar>,
  within: number,
): PageChar | null {
  const cx = Math.floor(ch.x);
  const cy = Math.floor(ch.y);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (const h of grid.get(`${cx + dx}:${cy + dy}`) ?? []) {
        const near = Math.abs(h.x - ch.x) <= within && Math.abs(h.y - ch.y) <= within;
        if (near && h.c === ch.c && !used.has(h)) {
          return h;
        }
      }
    }
  }
  return null;
}

/**
 * The text of `lines` (in the order given) that isn't text which was already on the page and
 * is still where it was: what an edit of the lines in `group` put there, without spaces. Text
 * beside the edited line that MuPDF now lists in the same line is left out.
 */
export function replacementReadback(
  before: PageAnalysis,
  group: ReadonlySet<number>,
  lines: PageLine[],
): string {
  const kept = before.raw
    .filter((_, i) => !group.has(before.groupOf[i] as number))
    .flatMap((l) => l.chars);
  const added = partnerless(
    lines.flatMap((l) => l.chars),
    kept,
  );
  return lines
    .map((l) =>
      l.chars
        .filter((ch) => added.has(ch))
        .map((ch) => ch.c)
        .join(""),
    )
    .join(" ")
    .normalize("NFKC")
    .replace(/\s+/g, "");
}

const squash = (s: string) => s.replace(/\s+/g, "");

/** Whether text (without spaces) is on the page in the box it had. */
function isStillAt(after: PageLine[], text: string, box: Rect4): boolean {
  return after.some((l) => squash(l.text).includes(text) && contains(l.bbox, box, 0.6));
}

/** Whether every line but the edited one is where it was. */
function othersStillThere(before: PageAnalysis, id: number, after: PageLine[]): boolean {
  return before.raw.every((old, i) => {
    const want = before.groupOf[i] === id ? "" : squash(old.text);
    return !want || isStillAt(after, want, old.bbox);
  });
}

/**
 * Whether the edited line's old words are still where they were, though the new text doesn't
 * have them (shortening "Paper Co." to "Paper" must not leave the old line behind).
 */
function oldWordsLeft(
  before: PageAnalysis,
  id: number,
  after: PageLine[],
  wanted: string,
): boolean {
  if (before.infos[id]?.direction === "rtl") {
    return false;
  }
  return before.raw.some((old, i) => {
    const was = before.groupOf[i] === id ? squash(old.text) : "";
    return was !== "" && !wanted.includes(was) && isStillAt(after, was, old.bbox);
  });
}

/**
 * After an edit: every other line must still be there, where it was (it may have joined the
 * edited line), and the new text must be on the page.
 */
export function editLooksRight(
  before: PageAnalysis,
  id: number,
  after: PageLine[],
  newText: string,
  /** The lines' text in reading order, when that isn't MuPDF's (right-to-left text). */
  givenTexts?: string[],
): boolean {
  const afterTexts = givenTexts ?? after.map((l) => l.text);
  const wanted = squash(newText);
  if (!othersStillThere(before, id, after) || oldWordsLeft(before, id, after, wanted)) {
    return false;
  }
  if (!wanted) {
    return true;
  }
  // Text read right to left or turned can't be isolated in reading order: it only has to be
  // somewhere in the lines.
  const loose = givenTexts !== undefined;
  const turned = (before.infos[id]?.rotation ?? 0) !== 0;
  if ((loose || turned) && afterTexts.some((t) => squash(t).includes(wanted))) {
    return true;
  }
  const rows = before.raw.filter((_, i) => before.groupOf[i] === id).map((l) => l.bbox);
  const top = Math.min(...rows.map((r) => r[1]));
  const bottom = Math.max(...rows.map((r) => r[3]));
  // The lines of the edited row that weren't there as they were (the slashes between hints).
  // Pieces of the line that now sit further apart can be listed as lines of their own (a label
  // and its hint, once the label is shorter): the new text is then across those, in order.
  const near = after
    .map((l, i) => ({ l, t: afterTexts[i] as string }))
    .filter(({ l }) => (l.bbox[1] + l.bbox[3]) / 2 >= top && (l.bbox[1] + l.bbox[3]) / 2 <= bottom)
    .filter(
      ({ l }) =>
        !before.raw.some(
          (o, i) =>
            before.groupOf[i] !== id &&
            o.text === l.text &&
            o.bbox.every((v, k) => Math.abs(v - (l.bbox[k] as number)) < 0.5),
        ),
    )
    .sort((a, b) => a.l.bbox[0] - b.l.bbox[0]);
  if (loose || turned) {
    return squash(near.map((n) => n.t).join(" ")).includes(wanted);
  }
  // Exactly what was typed, once the text already beside it is taken out: "Hix" is not "Hi".
  const ordered = near
    .map((n) => n.l)
    .sort((a, b) => a.bbox[3] - b.bbox[3] || a.bbox[0] - b.bbox[0]);
  return replacementReadback(before, new Set([id]), ordered) === wanted.normalize("NFKC");
}
