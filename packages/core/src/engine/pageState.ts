// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A page kept as it is, to put back on undo.

import type * as mupdf from "mupdf";
import { copyContainer, copyDirect } from "../annotationObjects";

/** A page's content, resources and annotations, copied so later changes can't reach them. */
export type PageState = Map<string, mupdf.PDFObject | null>;

const PAGE_STATE_KEYS = ["Contents", "Resources", "Annots"] as const;

export function capturePage(pdf: mupdf.PDFDocument, index: number): PageState {
  const page = pdf.findPage(index);
  const state: PageState = new Map();
  for (const key of PAGE_STATE_KEYS) {
    const v = page.get(key);
    state.set(key, v.isNull() ? null : copyContainer(pdf, v));
  }
  return state;
}

export function restorePage(pdf: mupdf.PDFDocument, index: number, state: PageState): void {
  const page = pdf.findPage(index);
  for (const [key, v] of state) {
    if (v === null) {
      page.delete(key);
    } else {
      page.put(key, copyDirect(pdf, v));
    }
  }
}
