// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Pages as pixels: on screen, for a printer, and exported.

import * as mupdf from "mupdf";
import { exportPage } from "../convert";
import type { PageBox } from "../darkPages";
import { darkenPixels, photoBoxes } from "../darkPages";
import type { ExportOptions } from "../exportFiles";
import { printPage } from "../print";
import type { PrintPage } from "../printRules";
import { LOW_PRINT_DPI } from "../printRules";
import type { EngineContext } from "./context";
import { requireCopyAllowed, securityInfo } from "./passwords";
import type { RenderedPage } from "./types";

/**
 * Render a page (0-based) to RGBA pixels on white. `scale` 1 = 72 dpi. With `dark` the pixels
 * are turned to light-on-dark for reading (see darkPages.ts); that is display only, and
 * saving, printing and exports never pass it.
 */
export function renderPage(
  ctx: EngineContext,
  index: number,
  scale = 1.5,
  dark = false,
): RenderedPage {
  const doc = ctx.requireDoc();
  ctx.checkDrawable(index);
  const page = doc.loadPage(index);
  try {
    const pixmap = page.toPixmap(
      mupdf.Matrix.scale(scale, scale),
      mupdf.ColorSpace.DeviceRGB,
      false,
      true,
    );
    try {
      const width = pixmap.getWidth();
      const height = pixmap.getHeight();
      const pixels = rgbToRgba(pixmap.getPixels(), width, height, pixmap);
      if (dark) {
        const [x0, y0, x1, y1] = page.getBounds();
        const keep = photoBoxes(imageBoxes(page, x0, y0), x1 - x0, y1 - y0);
        darkenPixels(pixels, width, height, scale, keep);
      }
      return { width, height, pixels };
    } finally {
      pixmap.destroy();
    }
  } finally {
    page.destroy();
  }
}

/** Where pictures are placed on a page, in points from its top-left corner. */
function imageBoxes(page: mupdf.PDFPage | mupdf.Page, originX: number, originY: number) {
  const boxes: PageBox[] = [];
  const text = page.toStructuredText("preserve-images");
  try {
    text.walk({
      onImageBlock(bbox, _transform, image) {
        // A picture with see-through parts (a soft mask or a mask) would keep the paper and
        // text behind it light, so it is darkened with the page like a logo or line art.
        // Look before freeing: the walker hands over a kept reference to the image, and
        // it is freed now rather than left to the garbage collector.
        let transparent = false;
        try {
          const mask = image.getMask();
          if (mask) {
            transparent = true;
            mask.destroy();
          }
          if (image.getImageMask()) {
            transparent = true;
          }
        } finally {
          image.destroy();
        }
        if (transparent) {
          return;
        }
        boxes.push({
          x0: bbox[0] - originX,
          y0: bbox[1] - originY,
          x1: bbox[2] - originX,
          y1: bbox[3] - originY,
        });
      },
    });
  } finally {
    text.destroy();
  }
  return boxes;
}

/** The placements of every picture on a page (0-based), in points. For tests and display. */
export function pageImageBoxes(ctx: EngineContext, index: number): PageBox[] {
  const doc = ctx.requireDoc();
  ctx.checkDrawable(index);
  const page = doc.loadPage(index);
  try {
    const [x0, y0] = page.getBounds();
    return imageBoxes(page, x0, y0);
  } finally {
    page.destroy();
  }
}

/** Render a page to PNG (for exports and tests). */
export function renderPagePng(ctx: EngineContext, index: number, scale = 1.5): Uint8Array {
  const doc = ctx.requireDoc();
  ctx.checkDrawable(index);
  const page = doc.loadPage(index);
  try {
    const pixmap = page.toPixmap(
      mupdf.Matrix.scale(scale, scale),
      mupdf.ColorSpace.DeviceRGB,
      false,
      true,
    );
    try {
      return pixmap.asPNG();
    } finally {
      pixmap.destroy();
    }
  } finally {
    page.destroy();
  }
}

/**
 * One page (0-based) as a picture, SVG drawing, text or HTML, with unsaved changes. Refused
 * when the file doesn't allow copying its content, unless its permissions were unlocked.
 */
export function exportOpenPage(
  ctx: EngineContext,
  index: number,
  options: ExportOptions,
): Uint8Array {
  const doc = ctx.requireDoc();
  if (!Number.isInteger(index) || index < 0 || index >= doc.countPages()) {
    throw new Error("There's no such page");
  }
  requireCopyAllowed(ctx);
  ctx.checkDrawable(index);
  const page = doc.loadPage(index);
  try {
    return exportPage(page, index, options);
  } finally {
    page.destroy();
  }
}

/**
 * One page (0-based) as a picture for a printer, with unsaved changes (print.ts). Refused when
 * the file doesn't allow printing, and kept to LOW_PRINT_DPI when it only allows low quality,
 * unless its permissions were unlocked.
 */
export function printOpenPage(ctx: EngineContext, index: number, dpi: number): PrintPage {
  const doc = ctx.requireDoc();
  if (!Number.isInteger(index) || index < 0 || index >= doc.countPages()) {
    throw new Error("There's no such page");
  }
  const { printing } = securityInfo(ctx);
  if (printing === "none") {
    throw new Error(
      "This file doesn't allow printing. To print it, unlock its permissions with the " +
        "permissions password first (Password).",
    );
  }
  ctx.checkDrawable(index);
  const page = doc.loadPage(index);
  try {
    return printPage(page, index, printing === "low" ? Math.min(dpi, LOW_PRINT_DPI) : dpi);
  } finally {
    page.destroy();
  }
}

/** Expand MuPDF's packed RGB samples (rows may be padded to `stride`) to RGBA. */
function rgbToRgba(
  rgb: Uint8ClampedArray,
  width: number,
  height: number,
  pixmap: mupdf.Pixmap,
): Uint8ClampedArray {
  const stride = pixmap.getStride();
  const n = pixmap.getNumberOfComponents();
  const out = new Uint8ClampedArray(width * height * 4);
  let o = 0;
  for (let y = 0; y < height; y++) {
    let i = y * stride;
    for (let x = 0; x < width; x++, i += n) {
      out[o++] = rgb[i] as number;
      out[o++] = rgb[i + 1] as number;
      out[o++] = rgb[i + 2] as number;
      out[o++] = 255;
    }
  }
  return out;
}
