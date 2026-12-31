// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Refusing to rewrite a file whose objects are linked in too long a chain. Rewriting a file
// leaves out the objects nothing refers to, and MuPDF finds the others by following every
// reference by calling itself. A chain of many thousands of objects, each referring to the
// next, overflows the JavaScript engine's stack part-way through ("Maximum call stack size
// exceeded"), which abandons MuPDF in the middle of its work: it can't be trusted after that.
// The fuzzer found it with 20,000 linked objects. So the chain MuPDF would follow is measured
// here first (without calling itself), and the document stays open and usable. Saving
// incrementally follows no references, so it isn't affected.

import type * as mupdf from "mupdf";
import { MAX_OBJECT_NESTING } from "./nesting";

/**
 * Longest chain allowed, counting each object and each array or dictionary in it: 6,000 linked
 * dictionaries. In Node (the same JavaScript engine as Chrome) MuPDF managed 8,000 and
 * overflowed at 12,000. Bookmarks on one level are such a chain.
 */
export const MAX_LINK_DEPTH = 12_000;

export const LINKED_TOO_DEEPLY =
  "This PDF can't be rewritten: its contents are linked in too long a chain (the file may be damaged or made to crash PDF readers)";

/** What matters in an object's text: strings (skipped whole), brackets and references. */
const TOKENS = /\((?:\\[\s\S]|[^\\)])*\)|<<|>>|[[\]]|(\d+) \d+ R\b/g;

/** The objects `object` refers to, in order, each with how many containers it's inside. */
function references(object: mupdf.PDFObject): { num: number; inside: number }[] {
  const out: { num: number; inside: number }[] = [];
  let inside = 0;
  // Read as text, in one call: asking MuPDF about each value took ten times as long.
  for (const token of object.toString(true, true).matchAll(TOKENS)) {
    const text = token[0];
    if (token[1] !== undefined) {
      out.push({ num: Number(token[1]), inside });
    } else if (text === "<<" || text === "[") {
      inside++;
    } else if (text === ">>" || text === "]") {
      inside--;
    }
  }
  return out;
}

/** Whether following every reference, in the order MuPDF does, goes too deep. */
export function linkedTooDeeply(pdf: mupdf.PDFDocument, limit = MAX_LINK_DEPTH): boolean {
  const count = pdf.countObjects();
  // Too few objects to go that deep, however much each one nests: no need to measure.
  if (count * (MAX_OBJECT_NESTING + 1) <= limit) {
    return false;
  }
  const seen = new Uint8Array(count);
  /** The objects being followed: their references, the next one, and how deep they are. */
  const path = [{ refs: references(pdf.getTrailer()), next: 0, depth: 0 }];
  while (path.length > 0) {
    const current = path.at(-1) as (typeof path)[number];
    const ref = current.refs[current.next++];
    if (!ref) {
      path.pop();
      continue;
    }
    if (ref.num >= count || seen[ref.num]) {
      continue;
    }
    seen[ref.num] = 1;
    const refs = references(pdf.newIndirect(ref.num).resolve());
    if (refs.length === 0) {
      continue;
    }
    const depth = current.depth + ref.inside + 1;
    if (depth > limit) {
      return true;
    }
    path.push({ refs, next: 0, depth });
  }
  return false;
}

/** Throw, with the document untouched, if it can't be rewritten safely. */
export function checkLinkDepth(pdf: mupdf.PDFDocument): void {
  if (linkedTooDeeply(pdf)) {
    throw new Error(LINKED_TOO_DEEPLY);
  }
}
