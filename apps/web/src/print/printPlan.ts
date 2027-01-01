// SPDX-License-Identifier: AGPL-3.0-or-later
//
// How sharp to print. Every page is held as a picture until the print window has it, so a long
// document is drawn less sharply, never below what's still easy to read, to keep that within
// reason.

import type { PageSize } from "@pdfoctopus/core";
import { MAX_PRINT_PIXELS } from "@pdfoctopus/core";
import type { PrintLayout } from "./printLayout";

/** What laser and inkjet printers resolve in ordinary text. */
export const PRINT_DPI = 300;
/** The least a long document gets: text is still clean on paper. */
export const LONG_PRINT_DPI = 150;
/**
 * Pixels in the whole print before it's made less sharp, by layout (printLayout.ts). Chromium
 * reads one page picture at a time, so that's about 345 A4 pages at 300 dpi, mostly to keep the
 * wait short. WebKit holds every page unpacked until the print is over, at 4 bytes a pixel: this
 * much is 1.6 GB, and 46 A4 pages at 300 dpi. (500 pages took over 12 GB, and the Linux app's
 * web view was killed.)
 */
export const MAX_JOB_PIXELS: Readonly<Record<PrintLayout, number>> = {
  named: 3_000_000_000,
  paper: 3_000_000_000,
  fit: 400_000_000,
};
/** The page pictures of one print may take this much; past it, the user is asked for fewer pages. */
export const MAX_JOB_BYTES = 1024 * 1024 * 1024;

/**
 * The resolution for a print of pages of these sizes (in points). Throws, saying how many pages
 * do fit, when there are too many for WebKit at any resolution worth printing.
 */
export function printDpi(sizes: readonly PageSize[], layout: PrintLayout): number {
  const pixels = (dpi: number) =>
    sizes.reduce(
      (sum, { width, height }) =>
        sum + Math.min((width * height * dpi * dpi) / (72 * 72), MAX_PRINT_PIXELS),
      0,
    );
  const most = MAX_JOB_PIXELS[layout];
  const total = pixels(PRINT_DPI);
  if (total <= most) {
    return PRINT_DPI;
  }
  const dpi = Math.floor(PRINT_DPI * Math.sqrt(most / total));
  if (dpi >= LONG_PRINT_DPI) {
    return dpi;
  }
  if (layout === "fit") {
    const fits = Math.max(1, Math.floor((sizes.length * most) / pixels(LONG_PRINT_DPI)));
    throw new Error(`That's too many pages to print at once here. Choose up to ${fits} at a time.`);
  }
  return LONG_PRINT_DPI;
}
