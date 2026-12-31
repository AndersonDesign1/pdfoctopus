// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Limits and types for printing, with no MuPDF import, so the UI can use them (print.ts draws
// the pages).

/**
 * A page picture is made smaller than asked if it would have more pixels than this: an A2 page
 * at 300 dpi just fits, and an A0 poster gets about 150 dpi.
 */
export const MAX_PRINT_PIXELS = 36_000_000;

export const MIN_PRINT_DPI = 36;
export const MAX_PRINT_DPI = 600;

/**
 * The most a file gets that only allows low-quality printing. 150 dpi is what other PDF programs
 * use: readable, but not good enough to make another original from.
 */
export const LOW_PRINT_DPI = 150;

export interface PrintPage {
  /** 0-based page index. */
  page: number;
  bytes: Uint8Array;
  mime: "image/png" | "image/jpeg";
  /** The page's size as it's shown (rotated, cropped), in points. */
  width: number;
  height: number;
}

/** The scale a page is drawn at for a resolution, kept within MAX_PRINT_PIXELS. */
export function printScale(width: number, height: number, dpi: number): number {
  const scale = dpi / 72;
  const pixels = width * scale * (height * scale);
  return pixels > MAX_PRINT_PIXELS ? Math.sqrt(MAX_PRINT_PIXELS / (width * height)) : scale;
}
