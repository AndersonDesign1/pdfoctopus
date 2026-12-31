// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Page operations. Each one is a single undoable step and returns the updated document. Pages
// are 0-based. Page objects removed from the page tree are kept by the history (not copied), so
// undo puts the very same objects back.

import * as mupdf from "mupdf";
import { PasswordRequiredError } from "../errors";
import { ensureForm, restoreEntries, snapshotEntries } from "../formBuild";
import { nestingProblem } from "../nesting";
import { addExtras, copyPages, entriesForExtras, noExtras } from "../pageCopy";
import {
  applyLabels,
  planLabels,
  removeLabels,
  restoreLabels,
  simplifyLabelTree,
} from "../pageLabels";
import { pageTreeProblem } from "../pageTree";
import type { EngineContext, Step } from "./context";
import { normaliseRotation, readRotation } from "./pageGeometry";
import type { EditResult, InsertResult, PageSize, PdfSource, RotationDelta } from "./types";

/** Rotate pages clockwise by `degrees`, on top of any rotation they already have. */
export function rotatePages(
  ctx: EngineContext,
  pages: readonly number[],
  degrees: RotationDelta,
): EditResult {
  const pdf = ctx.requirePdf();
  const indices = ctx.checkPages(pages);
  if (![90, 180, 270, -90].includes(degrees)) {
    throw new Error("Rotate by 90, 180 or 270 degrees");
  }
  const objects = indices.map((i) => pdf.findPage(i));
  const before = objects.map((obj) => readRotation(obj));
  const apply = (rotations: number[]) => {
    objects.forEach((obj, i) => {
      obj.put("Rotate", rotations[i] as number);
    });
  };
  const after = before.map((r) => normaliseRotation(r + degrees));
  return ctx.run({
    label: `Rotate ${countLabel(indices.length)}`,
    undo: () => apply(before),
    redo: () => apply(after),
  });
}

/** Delete pages. At least one page must be left. */
export function deletePages(ctx: EngineContext, pages: readonly number[]): EditResult {
  const pdf = ctx.requirePdf();
  const indices = ctx.checkPages(pages);
  checkPageTree(ctx, pdf, indices);
  simplifyLabelTree(pdf);
  if (indices.length >= pdf.countPages()) {
    throw new Error("A PDF needs at least one page, so not every page can be deleted");
  }
  let removed: PageEntry[] = [];
  return ctx.run(
    labelled(ctx, {
      label: `Delete ${countLabel(indices.length)}`,
      redo: () => {
        removed = removePages(ctx, indices);
      },
      undo: () => insertPages(ctx, removed),
    }),
  );
}

/**
 * Move pages, keeping their order, so the first one ends up at index `to` of the result.
 * `to` counts positions in the document after the moved pages are taken out, so it runs
 * from 0 to pageCount - pages.length.
 */
export function movePages(ctx: EngineContext, pages: readonly number[], to: number): EditResult {
  const pdf = ctx.requirePdf();
  const indices = ctx.checkPages(pages);
  checkPageTree(ctx, pdf, indices);
  simplifyLabelTree(pdf);
  const maxTo = pdf.countPages() - indices.length;
  if (!Number.isInteger(to) || to < 0 || to > maxTo) {
    throw new Error(`Move target ${to} is out of range (0 to ${maxTo})`);
  }
  const unchanged = indices.every((p, i) => p === to + i);
  let original: PageEntry[] = [];
  return ctx.run(
    labelled(ctx, {
      label: `Move ${countLabel(indices.length)}`,
      redo: () => {
        original = removePages(ctx, indices);
        insertPages(
          ctx,
          original.map((e, i) => ({ index: to + i, object: e.object })),
        );
      },
      undo: () => {
        const moved = removePages(
          ctx,
          original.map((_, i) => to + i),
        );
        insertPages(
          ctx,
          original.map((e, i) => ({
            index: e.index,
            object: moved[i]?.object as mupdf.PDFObject,
          })),
        );
      },
    }),
    unchanged,
  );
}

/**
 * Insert `count` blank pages before index `at` (pageCount appends). The size defaults to
 * that of the neighbouring page, or A4 in an empty document.
 */
export function insertBlankPages(
  ctx: EngineContext,
  at: number,
  count = 1,
  size?: PageSize,
): EditResult {
  const pdf = ctx.requirePdf();
  checkPageTree(ctx, pdf);
  simplifyLabelTree(pdf);
  const pageCount = pdf.countPages();
  checkInsertAt(at, pageCount);
  if (!Number.isInteger(count) || count < 1 || count > 1000) {
    throw new Error("Insert between 1 and 1000 blank pages");
  }
  const { width, height } = size ?? neighbourSize(ctx, at, pageCount);
  if (!(width > 0 && height > 0 && width <= 14_400 && height <= 14_400)) {
    throw new Error("Page size must be between 1 and 14400 points");
  }
  const objects: mupdf.PDFObject[] = [];
  for (let i = 0; i < count; i++) {
    objects.push(pdf.addPage([0, 0, width, height], 0, pdf.newDictionary(), ""));
  }
  return insertStep(ctx, `Insert ${countLabel(count, "blank page")}`, at, objects);
}

/**
 * Insert pages from other PDFs before index `at` (pageCount appends, which is a merge), with
 * their annotations, links, form fields and bookmarks (see pageCopy.ts).
 */
export function insertPdfs(
  ctx: EngineContext,
  at: number,
  sources: readonly PdfSource[],
): InsertResult {
  const pdf = ctx.requirePdf();
  checkPageTree(ctx, pdf);
  simplifyLabelTree(pdf);
  checkInsertAt(at, pdf.countPages());
  if (sources.length === 0) {
    throw new Error("Choose at least one PDF to insert");
  }
  // Graft every page first, at the end of the document, so a failure part-way through
  // (a bad file, a wrong password) can be cleaned up without touching existing pages.
  const start = pdf.countPages();
  const extras = noExtras();
  const opened: mupdf.Document[] = [];
  try {
    for (const source of sources) {
      const src = openSource(source);
      opened.push(src);
      const srcPdf = src.asPDF() as mupdf.PDFDocument;
      const srcCount = srcPdf.countPages();
      const wanted = source.pages ?? Array.from({ length: srcCount }, (_, i) => i);
      for (const p of wanted) {
        if (!Number.isInteger(p) || p < 0 || p >= srcCount) {
          throw new Error(`Page ${p + 1} doesn't exist in the file being inserted`);
        }
      }
      copyPages(pdf, srcPdf, wanted, extras);
    }
  } catch (err) {
    while (pdf.countPages() > start) {
      pdf.deletePage(pdf.countPages() - 1);
    }
    throw err;
  } finally {
    for (const src of opened) {
      src.destroy();
    }
  }
  const added = pdf.countPages() - start;
  if (added === 0) {
    throw new Error("There were no pages to insert");
  }
  // Take the new pages back out, then insert them where they belong as one undoable step.
  const objects = removePages(
    ctx,
    Array.from({ length: added }, (_, i) => start + i),
  ).map((e) => e.object);
  // The form fields and bookmarks that came with the pages are part of the same step.
  const changing = entriesForExtras(pdf, extras);
  const before = snapshotEntries(pdf, changing);
  try {
    addExtras(pdf, extras, ensureForm);
  } catch (err) {
    restoreEntries(pdf, before);
    throw err;
  }
  const after = snapshotEntries(pdf, [...changing, ...entriesForExtras(pdf, extras)]);
  const what = sources.length === 1 ? countLabel(added) : `${sources.length} files`;
  const result = insertStep(ctx, at === start ? `Add ${what}` : `Insert ${what}`, at, objects, {
    redo: () => restoreEntries(pdf, after),
    undo: () => restoreEntries(pdf, before),
  });
  return { ...result, signaturesLeftOut: extras.signaturesLeftOut };
}

function insertStep(
  ctx: EngineContext,
  label: string,
  at: number,
  objects: mupdf.PDFObject[],
  extras?: Pick<Step, "redo" | "undo">,
): EditResult {
  const entries = objects.map((object, i) => ({ index: at + i, object }));
  return ctx.run(
    labelled(ctx, {
      label,
      redo: () => {
        insertPages(ctx, entries);
        extras?.redo();
      },
      undo: () => {
        extras?.undo();
        removePages(
          ctx,
          entries.map((e) => e.index),
        );
      },
    }),
  );
}

/**
 * A step that changes which pages are where, made to keep page labels with their pages:
 * each page stays in its label section, and sections are numbered again in order. Undo
 * puts back the labels exactly as they were.
 */
function labelled(ctx: EngineContext, step: Step): Step {
  const pdf = ctx.requirePdf();
  const plan = planLabels(pdf);
  if (!plan) {
    // No labels: keep it that way (MuPDF adds some when it inserts pages).
    return {
      label: step.label,
      redo: () => {
        step.redo();
        removeLabels(pdf);
      },
      undo: () => {
        step.undo();
        removeLabels(pdf);
      },
    };
  }
  return {
    label: step.label,
    redo: () => {
      step.redo();
      applyLabels(pdf, plan);
    },
    undo: () => {
      step.undo();
      restoreLabels(pdf, plan);
    },
  };
}

/**
 * Refuse to add, remove or move pages in a page tree whose /Parent links loop: MuPDF would
 * never finish (see pageTree.ts). The whole tree is checked once per file; the pages being
 * changed (as MuPDF finds them) every time.
 */
function checkPageTree(
  ctx: EngineContext,
  pdf: mupdf.PDFDocument,
  indices: readonly number[] = [],
): void {
  const pages = indices.map((i) => pdf.findPage(i));
  const problem = ctx.pageTreeChecked
    ? pageTreeProblem(pdf, pages, false)
    : pageTreeProblem(pdf, pages);
  if (problem) {
    throw new Error(problem);
  }
  ctx.pageTreeChecked = true;
}

interface PageEntry {
  index: number;
  object: mupdf.PDFObject;
}

/**
 * Take pages out of the page tree (indices ascending) and return them with their old
 * indices. Inherited attributes are copied onto each page first, so it looks the same
 * wherever it is put back.
 */
function removePages(ctx: EngineContext, indices: readonly number[]): PageEntry[] {
  const pdf = ctx.requirePdf();
  // Again here, not only when a step is first done: MuPDF can repair a damaged file later
  // (while saving it, say), which brings the file's own label tree back before an undo.
  simplifyLabelTree(pdf);
  const entries = indices.map((index) => {
    const object = pdf.findPage(index);
    flattenInherited(object);
    return { index, object };
  });
  for (let i = entries.length - 1; i >= 0; i--) {
    pdf.deletePage((entries[i] as PageEntry).index);
  }
  return entries;
}

/** Put pages back into the page tree. Entries must be in ascending index order. */
function insertPages(ctx: EngineContext, entries: readonly PageEntry[]): void {
  const pdf = ctx.requirePdf();
  simplifyLabelTree(pdf); // See removePages.
  for (const { index, object } of entries) {
    pdf.insertPage(index >= pdf.countPages() ? -1 : index, object);
  }
}

function checkInsertAt(at: number, pageCount: number): void {
  if (!Number.isInteger(at) || at < 0 || at > pageCount) {
    throw new Error(`Insert position ${at} is out of range (0 to ${pageCount})`);
  }
}

/** Size of the page before `at` (or after it, when inserting at the start). */
function neighbourSize(ctx: EngineContext, at: number, pageCount: number): PageSize {
  if (pageCount === 0) {
    return { width: 595, height: 842 };
  }
  // The size as shown, after the neighbour's own rotation: the new page has no rotation, so
  // this makes it look the same way round as the page next to it.
  const page = ctx.requireDoc().loadPage(Math.min(Math.max(at - 1, 0), pageCount - 1));
  try {
    const [x0, y0, x1, y1] = page.getBounds();
    return { width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) };
  } finally {
    page.destroy();
  }
}

/** Open another PDF to insert from, unlocking it if needed. */
function openSource(source: PdfSource): mupdf.Document {
  const tooDeep = nestingProblem(source.bytes);
  if (tooDeep) {
    throw new Error(tooDeep.replace("This file", "The file being inserted"));
  }
  const doc = mupdf.Document.openDocument(source.bytes, "application/pdf");
  try {
    if (!doc.asPDF()) {
      throw new Error("The file being inserted isn't a PDF");
    }
    if (doc.needsPassword() && doc.authenticatePassword(source.password ?? "") === 0) {
      throw new PasswordRequiredError("The file being inserted is password-protected");
    }
    return doc;
  } catch (err) {
    doc.destroy();
    throw err;
  }
}

/** Keys a page can inherit from its parents in the page tree (PDF 1.7, 7.7.3.4). */
const INHERITABLE_KEYS = ["Resources", "MediaBox", "CropBox", "Rotate"] as const;

/** Copy attributes the page inherits from its parents onto the page itself. */
function flattenInherited(page: mupdf.PDFObject): void {
  for (const key of INHERITABLE_KEYS) {
    if (!page.get(key).isNull()) {
      continue;
    }
    const inherited = page.getInheritable(key);
    if (!inherited.isNull()) {
      page.put(key, inherited);
    }
  }
}

/** "1 page", "3 pages". */
function countLabel(n: number, noun = "page"): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}
