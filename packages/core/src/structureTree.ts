// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Mending the one kind of damage in a tagged PDF's structure tree that breaks MuPDF. When the
// tree has a gap (an element without its /P), MuPDF repairs it while drawing a page, going
// through the parent tree (/ParentTree). An entry there that isn't a structure element, such
// as a reference to an object that's missing or unreadable, stops that repair with an error,
// and MuPDF 1.28.1 then frees the same memory twice (find_most_recent_common_ancestor in
// pdf-op-run.c). Nothing shows at the time: the engine crashes later, often on closing the
// file. The fuzzer found it by damaging a tax form.
//
// A reference to a missing object means null in a PDF, and MuPDF copes with a plain null, so
// such entries are replaced by null. Nothing is lost, and sound files aren't touched.

import type * as mupdf from "mupdf";

/** Most entries looked at, so a huge tagged file isn't slow to show (about a second). */
const MAX_ENTRIES = 100_000;

/** Deepest the tree is followed; real files use a few levels. */
const MAX_DEPTH = 64;

/** Replace the parent tree's entries that MuPDF can't cope with. Returns how many. */
export function mendParentTree(pdf: mupdf.PDFDocument): number {
  const tree = pdf.getTrailer().get("Root").get("StructTreeRoot").get("ParentTree");
  const seen = new Set<number>();
  let left = MAX_ENTRIES;
  let mended = 0;
  /** Whether an entry is neither an element nor a plain null. */
  const isBad = (entry: mupdf.PDFObject) =>
    !entry.isDictionary() && (entry.isIndirect() || !entry.isNull());
  const mend = (array: mupdf.PDFObject, index: number) => {
    array.put(index, pdf.newNull());
    mended++;
  };
  const visit = (node: mupdf.PDFObject, depth: number) => {
    if (depth > MAX_DEPTH || !node.isDictionary()) return;
    if (node.isIndirect()) {
      if (seen.has(node.asIndirect())) return;
      seen.add(node.asIndirect());
    }
    const nums = node.get("Nums");
    if (nums.isArray()) {
      // Pairs: a number, then an element or an array of them.
      for (let i = 1; i < nums.length && left > 0; i += 2) {
        left--;
        const value = nums.get(i);
        if (!value.isArray()) {
          if (isBad(value)) mend(nums, i);
          continue;
        }
        for (let j = 0; j < value.length && left > 0; j++) {
          left--;
          if (isBad(value.get(j))) mend(value, j);
        }
      }
    }
    const kids = node.get("Kids");
    if (kids.isArray()) {
      for (let i = 0; i < kids.length && left > 0; i++) {
        left--;
        visit(kids.get(i), depth + 1);
      }
    }
  };
  visit(tree, 0);
  return mended;
}
