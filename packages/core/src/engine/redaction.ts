// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Redaction: mark areas (or search results), then apply, which removes the text, images and
// drawings under the marks for good. Applying is one undoable step until the file is saved;
// saving then rewrites the whole file, so nothing removed is left in it.

import * as mupdf from "mupdf";
import type { Matrix6 } from "../annotationObjects";
import { copyDirect, readRect, subtype } from "../annotationObjects";
import type { Box } from "../redactionCheck";
import { findLeftovers } from "../redactionCheck";
import { removeTextInAreas } from "../redactText";
import type { EngineContext } from "./context";
import { attachAnnotation, detachAnnotation } from "./pageAnnotations";
import { pageOrigin } from "./pageGeometry";
import type { PageState } from "./pageState";
import { capturePage, restorePage } from "./pageState";
import { MAX_SEARCH_HITS } from "./searching";
import type { EditResult, RedactionResult, RedactionVerification } from "./types";

/** At most this many quads (word boxes) in one markForRedaction call. */
const MAX_REDACTION_QUADS = 20_000;

/**
 * Mark text for redaction, such as every search result, as one undoable step. Each entry's
 * quads are in points from the page's top-left corner as shown (as search returns them).
 */
export function markForRedaction(
  ctx: EngineContext,
  marks: readonly { page: number; quads: readonly (readonly number[])[] }[],
): EditResult {
  const pdf = ctx.requirePdf();
  if (marks.length === 0) {
    throw new Error("There's nothing to mark");
  }
  if (marks.length > MAX_SEARCH_HITS) {
    throw new Error("There are too many to mark at once");
  }
  const quadCount = marks.reduce((n, m) => n + m.quads.length, 0);
  if (quadCount > MAX_REDACTION_QUADS) {
    throw new Error("There are too many to mark at once");
  }
  // Check everything first, so a bad entry leaves every page untouched.
  const checked = marks.map((m) => {
    const [index] = ctx.checkPages([m.page]) as [number];
    if (m.quads.length === 0) {
      throw new Error("A mark has no area");
    }
    for (const q of m.quads) {
      if (q.length !== 8 || !q.every((v) => Number.isFinite(v))) {
        throw new Error("A mark's position isn't valid");
      }
    }
    return { index, quads: m.quads };
  });
  const added: { index: number; object: mupdf.PDFObject }[] = [];
  try {
    for (const { index, quads } of checked) {
      const [ox, oy] = pageOrigin(ctx, index);
      const page = pdf.loadPage(index);
      try {
        const annot = page.createAnnotation("Redact");
        // Tracked straight away, so it's taken off again if anything below fails.
        added.push({ index, object: annot.getObject() });
        annot.setQuadPoints(
          quads.map((q) => q.map((v, i) => v + (i % 2 === 0 ? ox : oy)) as mupdf.Quad),
        );
        annot.setContents("Marked for redaction");
        annot.update();
      } finally {
        page.destroy();
      }
    }
  } catch (err) {
    for (const { index, object } of added) {
      detachAnnotation(pdf, index, object);
    }
    throw err;
  }
  let attached = true;
  return ctx.run({
    label: added.length === 1 ? "Mark for redaction" : `Mark ${added.length} places for redaction`,
    redo: () => {
      if (attached) {
        return;
      }
      for (const { index, object } of added) {
        attachAnnotation(pdf, index, object);
      }
      attached = true;
    },
    undo: () => {
      for (const { index, object } of added) {
        detachAnnotation(pdf, index, object);
      }
      attached = false;
    },
  });
}

/**
 * Refuse marks over form fields. A field's value lives in the form, not only on the page:
 * deleting its box would leave the value in the file. Refuse rather than leave something behind.
 */
function refuseOverFields(pdf: mupdf.PDFDocument, pages: readonly number[]): void {
  for (const index of pages) {
    const page = pdf.findPage(index);
    const regions = redactionRegions(page);
    const annots = page.get("Annots");
    for (let i = 0; i < annots.length; i++) {
      const item = annots.get(i);
      if (
        subtype(item) === "Widget" &&
        item.get("Rect").isArray() &&
        regions.some((r) => overlaps(r, readRect(item)))
      ) {
        throw new Error(
          `A redaction mark on page ${index + 1} covers a form field. Flatten the form first (its fields become ordinary page content, which can be redacted), or move that mark.`,
        );
      }
    }
  }
}

/**
 * Annotations deleted from under the marks, and their entries. Taking them off the page isn't
 * enough: a reply (/IRT), the structure tree of a tagged PDF or anything else can still point
 * at one, and a full save keeps whatever is pointed at. So each is emptied, and its entries
 * kept here (in memory only) for undo.
 */
class EmptiedObjects {
  private readonly pdf: mupdf.PDFDocument;
  private readonly emptied: { object: mupdf.PDFObject; entries: [string, mupdf.PDFObject][] }[] =
    [];

  constructor(pdf: mupdf.PDFDocument) {
    this.pdf = pdf;
  }

  empty(object: mupdf.PDFObject): void {
    const entries: [string, mupdf.PDFObject][] = [];
    object.forEach((value, key) => {
      entries.push([String(key), copyDirect(this.pdf, value)]);
    });
    for (const [key] of entries) {
      object.delete(key);
    }
    this.emptied.push({ object, entries });
  }

  refill(): void {
    for (const { object, entries } of this.emptied) {
      for (const [key, value] of entries) {
        object.put(key, copyDirect(this.pdf, value));
      }
    }
  }

  emptyAgain(): void {
    for (const { object, entries } of this.emptied) {
      for (const [key] of entries) {
        object.delete(key);
      }
    }
  }
}

/** Delete the annotations under a mark (and a note's pop-up with it). Returns how many. */
function removeCovered(
  page: mupdf.PDFObject,
  regions: readonly Box[],
  emptied: EmptiedObjects,
): number {
  let removed = 0;
  const annots = page.get("Annots");
  const doomed = new Set<number>();
  for (let i = 0; i < annots.length; i++) {
    const item = annots.get(i);
    const type = subtype(item);
    if (type === "Redact" || type === "Popup" || !item.get("Rect").isArray()) {
      continue;
    }
    if (regions.some((r) => overlaps(r, readRect(item)))) {
      doomed.add(item.asIndirect());
    }
  }
  for (let i = annots.length - 1; i >= 0; i--) {
    const item = annots.get(i);
    const parent = item.get("Parent");
    const ownPopup =
      subtype(item) === "Popup" && parent.isIndirect() && doomed.has(parent.asIndirect());
    if (doomed.has(item.asIndirect()) || ownPopup) {
      annots.delete(i);
      emptied.empty(item);
      if (!ownPopup) {
        removed++;
      }
    }
  }
  return removed;
}

/** Remove a page's content under the marks. Returns the marked areas in page space. */
function removeContent(pdf: mupdf.PDFDocument, index: number, regions: readonly Box[]): Box[] {
  const loaded = pdf.loadPage(index);
  try {
    const areas = toPageSpace(regions, loaded.getTransform());
    loaded.applyRedactions(
      true,
      mupdf.PDFPage.REDACT_IMAGE_PIXELS,
      // Any drawing a mark touches goes, even partly: what's outside the mark goes too,
      // rather than leave something recoverable under the black box.
      mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_TOUCHED,
      mupdf.PDFPage.REDACT_TEXT_REMOVE,
    );
    // MuPDF misjudges where some text is (a scan's hidden text layer with horizontal
    // scaling, say) and leaves letters under the box. Take out what it missed.
    const left = removeTextInAreas(
      pdf,
      pdf.findPage(index),
      loaded.getTransform() as Matrix6,
      areas,
    );
    if (left?.contents) {
      pdf.findPage(index).put("Contents", left.contents);
    }
    return areas;
  } finally {
    loaded.destroy();
  }
}

/**
 * Apply every redaction mark, as one undoable step: the text, images and drawings under the
 * marks are removed from the pages' content and black boxes drawn in their place, and any
 * annotation under a mark (a comment, a highlight, a link) is deleted too. From then on every
 * save rewrites the whole file (see DocumentInfo.redacted).
 */
export function applyRedactions(ctx: EngineContext): RedactionResult {
  const pdf = ctx.requirePdf();
  const pages: number[] = [];
  for (let i = 0; i < pdf.countPages(); i++) {
    if (redactionRegions(pdf.findPage(i)).length > 0) {
      pages.push(i);
    }
  }
  if (pages.length === 0) {
    throw new Error("Nothing is marked for redaction");
  }
  for (const index of pages) {
    ctx.checkDrawable(index);
  }

  refuseOverFields(pdf, pages);

  const capture = (index: number) => capturePage(pdf, index);
  const putBack = (index: number, state: PageState) => restorePage(pdf, index, state);

  const before = pages.map(capture);
  let removedAnnotations = 0;
  // Each redacted page's areas in page space, for checking the result afterwards.
  const areasByPage = new Map<number, Box[]>();
  const regionsByPage = new Map<number, Box[]>();
  const emptied = new EmptiedObjects(pdf);
  let verification: RedactionVerification = { areas: 0, charactersChecked: 0, imagesChecked: 0 };
  try {
    for (const index of pages) {
      const page = pdf.findPage(index);
      const regions = redactionRegions(page);
      regionsByPage.set(index, regions);
      removedAnnotations += removeCovered(page, regions, emptied);
      areasByPage.set(index, removeContent(pdf, index, regions));
    }
    // Don't take the library's word for it: look at the result, and undo it all if anything
    // is left under a mark.
    verification = verifyRedactions(ctx, pages, areasByPage, regionsByPage);
  } catch (err) {
    emptied.refill();
    pages.forEach((index, i) => {
      putBack(index, before[i] as PageState);
    });
    throw err;
  }
  const after = pages.map(capture);
  ctx.redacted = true;

  let applied = true;
  const result = ctx.run({
    label: "Apply redactions",
    redo: () => {
      if (applied) {
        return;
      }
      emptied.emptyAgain();
      pages.forEach((index, i) => {
        putBack(index, after[i] as PageState);
      });
      applied = true;
    },
    undo: () => {
      emptied.refill();
      pages.forEach((index, i) => {
        putBack(index, before[i] as PageState);
      });
      applied = false;
    },
  });
  return { ...result, pages: pages.length, annotationsRemoved: removedAnnotations, verification };
}

/**
 * Prove the content under each redacted area is gone, by reading the pages as they are now:
 * no letter centred in an area, no picture pixel in one that still has its colours, and no
 * annotation (or leftover mark) touching one. Throws, in plain words, if anything is left.
 * `areas` are in page space, `regions` (for annotations) in PDF space.
 */
function verifyRedactions(
  ctx: EngineContext,
  pages: readonly number[],
  areas: ReadonlyMap<number, Box[]>,
  regions: ReadonlyMap<number, Box[]>,
): RedactionVerification {
  const pdf = ctx.requirePdf();
  const done: RedactionVerification = { areas: 0, charactersChecked: 0, imagesChecked: 0 };
  const fail = (index: number, what: string): never => {
    throw new Error(
      `The redaction on page ${index + 1} could not be confirmed: ${what}. Nothing was changed.`,
    );
  };
  for (const index of pages) {
    const pageAreas = areas.get(index) ?? [];
    const page = pdf.loadPage(index);
    try {
      const left = findLeftovers(page, pageAreas);
      if (left.characters > 0) {
        fail(index, "some text under a marked area is still there");
      }
      if (left.pixels > 0) {
        fail(index, "some of a picture under a marked area is still there");
      }
      done.imagesChecked += left.imagesChecked;
      done.charactersChecked += countCharacters(page);
    } finally {
      page.destroy();
    }
    const annots = pdf.findPage(index).get("Annots");
    for (let i = 0; annots.isArray() && i < annots.length; i++) {
      const item = annots.get(i);
      if (subtype(item) === "Popup" || !item.get("Rect").isArray()) {
        continue;
      }
      if ((regions.get(index) ?? []).some((r) => overlaps(r, readRect(item)))) {
        fail(index, "a comment or mark under a marked area is still there");
      }
    }
    done.areas += pageAreas.length;
  }
  return done;
}

/** How many redaction marks there are on all pages. */
export function countRedactionMarks(ctx: EngineContext): number {
  const pdf = ctx.doc?.asPDF();
  if (!pdf) {
    return 0;
  }
  let count = 0;
  for (let i = 0; i < pdf.countPages(); i++) {
    const annots = pdf.findPage(i).get("Annots");
    if (!annots.isArray()) {
      continue;
    }
    for (let j = 0; j < annots.length; j++) {
      if (subtype(annots.get(j)) === "Redact") {
        count++;
      }
    }
  }
  return count;
}

/** Areas in PDF space as boxes in page space, given the page's PDF-to-page matrix. */
function toPageSpace(regions: readonly Box[], m: readonly number[]): Box[] {
  const [a, b, c, d, e, f] = m as [number, number, number, number, number, number];
  return regions.map(([x0, y0, x1, y1]) => {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const [x, y] of [
      [x0, y0],
      [x1, y0],
      [x0, y1],
      [x1, y1],
    ] as const) {
      xs.push(a * x + c * y + e);
      ys.push(b * x + d * y + f);
    }
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  });
}

/** How many letters a page's text has (only to report how much was looked at). */
function countCharacters(page: mupdf.Page): number {
  const text = page.toStructuredText("");
  try {
    let n = 0;
    text.walk({
      onChar() {
        n++;
      },
    });
    return n;
  } finally {
    text.destroy();
  }
}

/** The areas a page's redaction marks cover, in PDF space: each quad's box, or the mark's box. */
function redactionRegions(page: mupdf.PDFObject): [number, number, number, number][] {
  const annots = page.get("Annots");
  const regions: [number, number, number, number][] = [];
  if (!annots.isArray()) {
    return regions;
  }
  for (let i = 0; i < annots.length; i++) {
    const item = annots.get(i);
    if (subtype(item) !== "Redact") {
      continue;
    }
    const quads = item.get("QuadPoints");
    if (quads.isArray() && quads.length >= 8) {
      for (let q = 0; q + 8 <= quads.length; q += 8) {
        const xs = [0, 2, 4, 6].map((k) => quads.get(q + k).asNumber());
        const ys = [1, 3, 5, 7].map((k) => quads.get(q + k).asNumber());
        regions.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
      }
    } else if (item.get("Rect").isArray()) {
      regions.push(readRect(item));
    }
  }
  return regions;
}

/** Whether two boxes [x0, y0, x1, y1] overlap (touching edges don't count). */
function overlaps(a: readonly number[], b: readonly number[]): boolean {
  return (
    (a[0] as number) < (b[2] as number) &&
    (b[0] as number) < (a[2] as number) &&
    (a[1] as number) < (b[3] as number) &&
    (b[1] as number) < (a[3] as number)
  );
}
