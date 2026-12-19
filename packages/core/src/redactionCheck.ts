// SPDX-License-Identifier: AGPL-3.0-or-later
//
// After redacting a page, look at the result and prove the content under each redacted area is
// really gone: no letter whose centre is inside an area, and no picture pixel inside one that
// still has its colours. This reads what a reader of the saved file would get (the page's
// structured text and its pictures), not what the redaction code believes it did.

import type * as mupdf from "mupdf";

/** An area in page space: [left, top, right, bottom], y down, as MuPDF reports a page. */
export type Box = [number, number, number, number];

/** What was left under the areas of one page (all zero when the redaction really worked). */
export interface Leftovers {
  /** Letters whose centre is inside an area. */
  characters: number;
  /** Picture pixels inside an area that still hold picture content. */
  pixels: number;
  /** How many pictures were looked at (those that touch an area). */
  imagesChecked: number;
}

function inside(box: Box, x: number, y: number): boolean {
  return x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3];
}

/** Whether a box touches any area. */
function touches(box: readonly number[], areas: readonly Box[]): boolean {
  return areas.some(
    (a) =>
      (box[0] as number) < a[2] &&
      a[0] < (box[2] as number) &&
      (box[1] as number) < a[3] &&
      a[1] < (box[3] as number),
  );
}

/**
 * Check a page that has been redacted. `areas` are the redacted areas in page space.
 * MuPDF blanks picture pixels under an area to the colour space's white (no ink), and the black
 * box is drawn over that; a pixel counts as blanked when every colour sample is at an extreme
 * (all 0 or all 255) or it's fully transparent. An untouched photo pixel is almost never that.
 */
export function findLeftovers(page: mupdf.Page, areas: readonly Box[]): Leftovers {
  const found: Leftovers = { characters: 0, pixels: 0, imagesChecked: 0 };
  const text = page.toStructuredText("preserve-images");
  try {
    text.walk({
      onChar(_c, _origin, _font, _size, quad) {
        const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4;
        const y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
        if (areas.some((a) => inside(a, x, y))) found.characters++;
      },
      onImageBlock(bbox, transform, image) {
        if (!touches(bbox, areas)) return;
        found.imagesChecked++;
        found.pixels += unblankedPixels(image, transform, areas);
      },
    });
  } finally {
    text.destroy();
  }
  return found;
}

/** Count the pixels of a picture that lie inside an area and weren't blanked. */
function unblankedPixels(image: mupdf.Image, t: mupdf.Matrix, areas: readonly Box[]): number {
  const pixmap = image.toPixmap();
  try {
    const w = pixmap.getWidth();
    const h = pixmap.getHeight();
    const colours = pixmap.getNumberOfComponents();
    const stride = colours + pixmap.getAlpha();
    const alphaAt = pixmap.getAlpha() ? colours : -1;
    const samples = pixmap.getPixels();
    const [a, b, c, d, e, f] = t;
    let count = 0;
    // Only the pixels that can fall in an area: the area's corners mapped back into the picture.
    const det = a * d - b * c;
    if (!det) return 0;
    for (const area of areas) {
      let minI = w;
      let maxI = -1;
      let minJ = h;
      let maxJ = -1;
      for (const [px, py] of [
        [area[0], area[1]],
        [area[2], area[1]],
        [area[0], area[3]],
        [area[2], area[3]],
      ] as const) {
        const u = (d * (px - e) - c * (py - f)) / det;
        const v = (-b * (px - e) + a * (py - f)) / det;
        minI = Math.min(minI, Math.floor(u * w));
        maxI = Math.max(maxI, Math.ceil(u * w));
        minJ = Math.min(minJ, Math.floor(v * h));
        maxJ = Math.max(maxJ, Math.ceil(v * h));
      }
      for (let j = Math.max(0, minJ); j <= Math.min(h - 1, maxJ); j++) {
        for (let i = Math.max(0, minI); i <= Math.min(w - 1, maxI); i++) {
          // Where the middle of this pixel lands on the page.
          const u = (i + 0.5) / w;
          const v = (j + 0.5) / h;
          if (!inside(area, a * u + c * v + e, b * u + d * v + f)) continue;
          const at = (j * w + i) * stride;
          if (alphaAt >= 0 && samples[at + alphaAt] === 0) continue;
          let low = true;
          let high = true;
          for (let k = 0; k < colours; k++) {
            if (samples[at + k] !== 0) low = false;
            if (samples[at + k] !== 255) high = false;
          }
          if (!low && !high) count++;
        }
      }
    }
    return count;
  } finally {
    pixmap.destroy();
  }
}
