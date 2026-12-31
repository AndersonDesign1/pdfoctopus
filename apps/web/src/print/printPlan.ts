// SPDX-License-Identifier: AGPL-3.0-or-later
//
// How sharp to print. Every page is held as a picture until the print window has it, so a long
// document is drawn less sharply, never below what's still easy to read, to keep that within
// reason.

import type { PageSize } from "@pdfoctopus/core";
import { MAX_PRINT_PIXELS } from "@pdfoctopus/core";

/** What laser and inkjet printers resolve in ordinary text. */
export const PRINT_DPI = 300;
/** The least a long document gets: text is still clean on paper. */
export const LONG_PRINT_DPI = 150;
/** Pixels in the whole print before it's made less sharp: about 345 A4 pages at 300 dpi. */
export const MAX_JOB_PIXELS = 3_000_000_000;
/** The page pictures of one print may take this much; past it, the user is asked for fewer pages. */
export const MAX_JOB_BYTES = 1024 * 1024 * 1024;

/** The resolution for a print of pages of these sizes (in points). */
export function printDpi(sizes: readonly PageSize[]): number {
  const pixels = (dpi: number) =>
    sizes.reduce(
      (sum, { width, height }) =>
        sum + Math.min((width * height * dpi * dpi) / (72 * 72), MAX_PRINT_PIXELS),
      0,
    );
  const total = pixels(PRINT_DPI);
  if (total <= MAX_JOB_PIXELS) {
    return PRINT_DPI;
  }
  const dpi = Math.floor(PRINT_DPI * Math.sqrt(MAX_JOB_PIXELS / total));
  return Math.max(LONG_PRINT_DPI, dpi);
}
