// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Where things are on a page as it is shown.

import type * as mupdf from "mupdf";
import type { Matrix6 } from "../annotationObjects";
import type { EngineContext } from "./context";

/** From PDF space to points from the page's top-left corner as shown. */
export function shownTransform(ctx: EngineContext, index: number): Matrix6 {
  const page = ctx.requirePdf().loadPage(index);
  try {
    const [a, b, c, d, e, f] = page.getTransform();
    const [x0, y0] = page.getBounds();
    return [a, b, c, d, e - x0, f - y0];
  } finally {
    page.destroy();
  }
}

/** Where the page's visible top-left corner is, in MuPDF's page coordinates. */
export function pageOrigin(ctx: EngineContext, index: number): [number, number] {
  const page = ctx.requireDoc().loadPage(index);
  try {
    const [x0, y0] = page.getBounds();
    return [x0, y0];
  } finally {
    page.destroy();
  }
}

/**
 * Throw unless a rect (in points as shown) is on the page, give or take rounding. With
 * `allowCover`, a rect bigger than the page one way (some apps make those) may instead cover
 * the page that way, so it can still be moved.
 */
export function checkOnPage(
  ctx: EngineContext,
  index: number,
  rect: readonly number[],
  message: string,
  allowCover = false,
) {
  const page = ctx.requireDoc().loadPage(index);
  try {
    const [bx0, by0, bx1, by1] = page.getBounds();
    const [x0, y0, x1, y1] = rect as [number, number, number, number];
    const slack = 0.5;
    const fits = (start: number, end: number, size: number) => {
      if (start >= -slack && end <= size + slack) {
        return true;
      }
      return allowCover && end - start > size && start <= slack && end >= size - slack;
    };
    if (!fits(x0, x1, bx1 - bx0) || !fits(y0, y1, by1 - by0)) {
      throw new Error(message);
    }
  } finally {
    page.destroy();
  }
}

export function readRotation(page: mupdf.PDFObject): number {
  const value = page.getInheritable("Rotate");
  return value.isNumber() ? normaliseRotation(value.asNumber()) : 0;
}

/** Bring any multiple of 90 into 0, 90, 180 or 270. Other values count as 0, like MuPDF. */
export function normaliseRotation(degrees: number): number {
  const r = ((Math.round(degrees) % 360) + 360) % 360;
  return r % 90 === 0 ? r : 0;
}
