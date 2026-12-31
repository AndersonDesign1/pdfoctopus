// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Pages copied into new PDFs. The open document is unchanged.

import * as mupdf from "mupdf";
import { ensureForm } from "../formBuild";
import { addExtras, copyPages, noExtras } from "../pageCopy";
import type { EngineContext } from "./context";
import { requireCopyAllowed } from "./passwords";

/** Copy pages, in the order given, into a new PDF. The open document is unchanged. */
export function extractPages(ctx: EngineContext, pages: readonly number[]): Uint8Array {
  const pdf = ctx.requirePdf();
  if (pages.length === 0) {
    throw new Error("Select at least one page");
  }
  const count = pdf.countPages();
  for (const p of pages) {
    if (!Number.isInteger(p) || p < 0 || p >= count) {
      throw new Error(`Page ${p + 1} doesn't exist`);
    }
  }
  const out = new mupdf.PDFDocument();
  try {
    const extras = noExtras();
    copyPages(out, pdf, pages, extras);
    addExtras(out, extras, ensureForm);
    const buffer = out.saveToBuffer("garbage");
    try {
      return buffer.asUint8Array().slice();
    } finally {
      buffer.destroy();
    }
  } finally {
    out.destroy();
  }
}

/**
 * Pages copied into a new PDF to have their content converted to another format (Word). Like
 * exportPage, refused when the file doesn't allow copying its content, unless its permissions
 * were unlocked, and when a page can't be drawn safely (a drawing that contains itself or is
 * nested too deeply): the converter draws each page with MuPDF too, in the desktop app's own
 * process.
 */
export function pagesForConversion(ctx: EngineContext, pages: readonly number[]): Uint8Array {
  ctx.requirePdf();
  requireCopyAllowed(ctx);
  for (const index of pages) {
    ctx.checkDrawable(index);
  }
  return extractPages(ctx, pages);
}

/** Split into one new PDF per group of pages. The open document is unchanged. */
export function splitPages(
  ctx: EngineContext,
  groups: readonly (readonly number[])[],
): Uint8Array[] {
  if (groups.length === 0) {
    throw new Error("Choose at least one range to split into");
  }
  return groups.map((group) => extractPages(ctx, group));
}
