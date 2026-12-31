// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One page as a picture for a printer: at the page's own size, with annotations, form answers
// and signatures, always dark ink on white. It's drawn as a printer would, not as the screen
// does: a PDF can mark things as only for one of them (a "Submit" button, a stamp that only
// shows on paper), and MuPDF follows that.

import * as mupdf from "mupdf";
import type { PrintPage } from "./printRules";
import { MAX_PRINT_DPI, MIN_PRINT_DPI, printScale } from "./printRules";

const JPEG_QUALITY = 92;

/**
 * Whether a page is mostly flat colour (text and drawings), judged from some of its rows. Those
 * are smallest and quickest as PNG, which keeps letters perfectly sharp; a scan or a photo as
 * PNG is several times bigger than as JPEG, and takes seconds to make.
 */
export function mostlyFlat(pixels: ArrayLike<number>, stride: number, height: number): boolean {
  let same = 0;
  let seen = 0;
  for (let y = 0; y < height; y += 16) {
    const end = (y + 1) * stride;
    for (let at = y * stride + 3; at + 2 < end; at += 3) {
      seen++;
      if (
        pixels[at] === pixels[at - 3] &&
        pixels[at + 1] === pixels[at - 2] &&
        pixels[at + 2] === pixels[at - 1]
      ) {
        same++;
      }
    }
  }
  return seen === 0 || same / seen > 0.7;
}

export function printPage(page: mupdf.PDFPage | mupdf.Page, index: number, dpi: number): PrintPage {
  if (!(dpi >= MIN_PRINT_DPI && dpi <= MAX_PRINT_DPI)) {
    throw new Error(`Choose a resolution from ${MIN_PRINT_DPI} to ${MAX_PRINT_DPI} dpi`);
  }
  const [x0, y0, x1, y1] = page.getBounds();
  const width = Math.abs(x1 - x0);
  const height = Math.abs(y1 - y0);
  const scale = printScale(width, height, dpi);
  const matrix = mupdf.Matrix.scale(scale, scale);
  const pixmap =
    page instanceof mupdf.PDFPage
      ? page.toPixmap(matrix, mupdf.ColorSpace.DeviceRGB, false, true, "Print")
      : page.toPixmap(matrix, mupdf.ColorSpace.DeviceRGB, false, true);
  try {
    const flat = mostlyFlat(pixmap.getPixels(), pixmap.getStride(), pixmap.getHeight());
    // Copied out of MuPDF's memory, which moves when it grows.
    const bytes = (flat ? pixmap.asPNG() : pixmap.asJPEG(JPEG_QUALITY)).slice();
    return { page: index, bytes, mime: flat ? "image/png" : "image/jpeg", width, height };
  } finally {
    pixmap.destroy();
  }
}
