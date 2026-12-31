// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Finding text, and patterns such as email addresses, on every page.

import type * as mupdf from "mupdf";
import type { findPatternMatches, PatternKind } from "../patterns";
import type { EngineContext } from "./context";
import type { SearchHit } from "./types";

/** Upper bound on search hits returned at once, so a common word can't flood the UI. */
export const MAX_SEARCH_HITS = 5000;

export type FindMatches = typeof findPatternMatches;

/** Find text (ignoring case and accents) on every page. Stops after MAX_SEARCH_HITS hits. */
export function search(
  ctx: EngineContext,
  query: string,
): { hits: SearchHit[]; truncated: boolean } {
  const doc = ctx.requireDoc();
  const hits: SearchHit[] = [];
  if (!query.trim()) {
    return { hits, truncated: false };
  }
  const pageCount = doc.countPages();
  for (let i = 0; i < pageCount; i++) {
    // A page that can't be drawn safely can't be searched either: it's skipped.
    if (ctx.drawingBlocker(i)) {
      continue;
    }
    const page = doc.loadPage(i);
    try {
      const [x0, y0] = page.getBounds();
      for (const hit of page.search(query, "ignore-case,ignore-diacritics")) {
        // Make coordinates relative to the page's visible top-left corner.
        const quads = hit.map((q) => q.map((v, j) => v - (j % 2 === 0 ? x0 : y0)));
        // Collect one hit past the limit, so exactly MAX_SEARCH_HITS isn't reported as more.
        if (hits.length === MAX_SEARCH_HITS) {
          return { hits, truncated: true };
        }
        hits.push({ page: i, quads });
      }
    } finally {
      page.destroy();
    }
  }
  return { hits, truncated: false };
}

/**
 * Find every match of a pattern (email, phone number, IBAN, card number, date, web address)
 * in the text of every page, as search results: a quad per line of each match, in points from
 * the page's top-left corner as shown. Stops after MAX_SEARCH_HITS matches.
 * Pages that can't be drawn safely are not searched; they're listed in `skippedPages` (0-based)
 * so the caller can say the result doesn't cover them. `findMatches` is findPatternMatches
 * (patterns.ts), which the worker loads when it's first needed.
 */
export function findPattern(
  ctx: EngineContext,
  kind: PatternKind,
  findMatches: FindMatches,
): {
  hits: SearchHit[];
  truncated: boolean;
  skippedPages: number[];
} {
  const doc = ctx.requireDoc();
  const hits: SearchHit[] = [];
  const skippedPages: number[] = [];
  for (let i = 0; i < doc.countPages(); i++) {
    if (ctx.drawingBlocker(i)) {
      skippedPages.push(i);
      continue;
    }
    const page = doc.loadPage(i);
    try {
      const [x0, y0] = page.getBounds();
      for (const quads of patternQuads(page, kind, findMatches)) {
        if (hits.length === MAX_SEARCH_HITS) {
          return { hits, truncated: true, skippedPages };
        }
        hits.push({
          page: i,
          quads: quads.map((q) => q.map((v, j) => v - (j % 2 === 0 ? x0 : y0))),
        });
      }
    } finally {
      page.destroy();
    }
  }
  return { hits, truncated: false, skippedPages };
}

/**
 * The text of a page with where each letter is, searched for one pattern. A match gives one quad
 * per line it covers (first letter's left edge to the last letter's right edge, so it follows
 * rotated text). Lines are separated by a line break, which no pattern spans.
 */
function patternQuads(page: mupdf.Page, kind: PatternKind, findMatches: FindMatches): number[][][] {
  let text = "";
  // For each UTF-16 unit of `text`: which letter it came from (-1 for line breaks).
  const owner: number[] = [];
  const letters: { quad: mupdf.Quad; line: number }[] = [];
  let line = 0;
  const stext = page.toStructuredText("");
  try {
    stext.walk({
      beginLine() {
        line++;
        if (text && !text.endsWith("\n")) {
          text += "\n";
          owner.push(-1);
        }
      },
      onChar(c, _origin, _font, _size, quad) {
        letters.push({ quad, line });
        text += c;
        for (let k = 0; k < c.length; k++) {
          owner.push(letters.length - 1);
        }
      },
    });
  } finally {
    stext.destroy();
  }
  const out: number[][][] = [];
  for (const { start, end } of findMatches(kind, text)) {
    const byLine = new Map<number, number[]>();
    for (let k = start; k < end; k++) {
      const letter = owner[k] as number;
      if (letter < 0) {
        continue;
      }
      const l = letters[letter] as { line: number };
      const seen = byLine.get(l.line) ?? [];
      if (seen.at(-1) !== letter) {
        seen.push(letter);
      }
      byLine.set(l.line, seen);
    }
    const quads: number[][] = [];
    for (const ids of byLine.values()) {
      const first = (letters[ids[0] as number] as { quad: mupdf.Quad }).quad;
      const last = (letters[ids.at(-1) as number] as { quad: mupdf.Quad }).quad;
      // Upper left, upper right, lower left, lower right.
      quads.push([first[0], first[1], last[2], last[3], first[4], first[5], last[6], last[7]]);
    }
    if (quads.length > 0) {
      out.push(quads);
    }
  }
  return out;
}
