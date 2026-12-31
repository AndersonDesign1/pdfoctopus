// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Putting annotations on a page and taking them off, shared by stamps, comments and redaction.

import type * as mupdf from "mupdf";
import type { EngineContext } from "./context";
import type { EditResult } from "./types";

/** Annotation flag (PDF 1.7, 12.5.3): shown when printed. */
export const ANNOT_FLAG_PRINT = 4;

/** The page's /Annots array, created if the page has none. */
export function annotsOf(pdf: mupdf.PDFDocument, pageIndex: number): mupdf.PDFObject {
  const page = pdf.findPage(pageIndex);
  let annots = page.get("Annots");
  if (!annots.isArray()) {
    annots = pdf.newArray();
    page.put("Annots", annots);
  }
  return annots;
}

export function attachAnnotation(
  pdf: mupdf.PDFDocument,
  pageIndex: number,
  object: mupdf.PDFObject,
) {
  annotsOf(pdf, pageIndex).push(object);
}

export function detachAnnotation(
  pdf: mupdf.PDFDocument,
  pageIndex: number,
  object: mupdf.PDFObject,
) {
  const annots = annotsOf(pdf, pageIndex);
  const num = object.asIndirect();
  for (let i = annots.length - 1; i >= 0; i--) {
    if (annots.get(i).asIndirect() === num) {
      annots.delete(i);
      return;
    }
  }
}

/**
 * Record an annotation that is already on the page as one undoable step. Undo takes it off
 * the page and redo puts the same object back, so the file doesn't collect copies.
 */
export function annotationStep(
  ctx: EngineContext,
  label: string,
  index: number,
  objects: mupdf.PDFObject[],
): EditResult {
  const pdf = ctx.requirePdf();
  let attached = true;
  return ctx.run({
    label,
    redo: () => {
      if (attached) {
        return;
      }
      for (const object of objects) {
        attachAnnotation(pdf, index, object);
      }
      attached = true;
    },
    undo: () => {
      for (const object of objects) {
        detachAnnotation(pdf, index, object);
      }
      attached = false;
    },
  });
}
