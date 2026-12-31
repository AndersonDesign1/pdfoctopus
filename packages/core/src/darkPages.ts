// SPDX-License-Identifier: AGPL-3.0-or-later
//
// "Dark pages": a display-only look for reading. The rendered pixels are turned light-on-dark
// with their hues kept, and the places where pictures sit are left alone so photos and logos
// keep their natural colours. Nothing here touches the document: saving, printing and
// exporting never call it.

/** A box in page points, top-left origin (the same space the page is rendered in). */
export interface PageBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Page background on dark pages: the dark theme's --surface-2 (#1a1a23). */
export const DARK_PAGE_BG = [0x1a, 0x1a, 0x23] as const;
/** Text and line art on dark pages: the dark theme's --fg (#ededf2). */
export const DARK_PAGE_FG = [0xed, 0xed, 0xf2] as const;

/**
 * A picture covering more than this share of the page is a scan: it is mostly text on paper,
 * so it is turned dark like the rest instead of being left bright (80%).
 */
export const SCAN_COVERAGE = 0.8;

/**
 * The pictures to leave in their own colours: the placements of images that are not scans
 * (see SCAN_COVERAGE). Boxes are clipped to the page; empty ones are dropped.
 */
export function photoBoxes(images: readonly PageBox[], pageWidth: number, pageHeight: number) {
  const pageArea = pageWidth * pageHeight;
  const keep: PageBox[] = [];
  for (const box of images) {
    const x0 = Math.max(0, box.x0);
    const y0 = Math.max(0, box.y0);
    const x1 = Math.min(pageWidth, box.x1);
    const y1 = Math.min(pageHeight, box.y1);
    if (x1 <= x0 || y1 <= y0) {
      continue;
    }
    if (pageArea > 0 && ((x1 - x0) * (y1 - y0)) / pageArea > SCAN_COVERAGE) {
      continue;
    }
    keep.push({ x0, y0, x1, y1 });
  }
  return keep;
}

/**
 * Invert lightness and keep the hue: "invert, then rotate the hue 180 degrees" folded into one
 * matrix (white to black, black to white, red stays red), then squeezed into the range from the
 * dark page colour to the text colour so the paper is dark grey rather than pure black. Rows are
 * the matrix for the red, green and blue output.
 */
const M = [
  [-0.574, 1.43, 0.144],
  [0.426, 0.43, 0.144],
  [0.426, 1.43, -0.856],
] as const;

/**
 * Turn RGBA pixels (in place) to dark pages. `scale` is the render scale (pixels per point);
 * `keep` are the picture boxes to leave untouched, in points. Returns the same array.
 */
export function darkenPixels(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  scale: number,
  keep: readonly PageBox[] = [],
): Uint8ClampedArray {
  // One byte per pixel marking the protected areas; skipped entirely when there are none.
  let mask: Uint8Array | undefined;
  if (keep.length > 0) {
    mask = new Uint8Array(width * height);
    for (const box of keep) {
      const x0 = Math.max(0, Math.floor(box.x0 * scale));
      const x1 = Math.min(width, Math.ceil(box.x1 * scale));
      const y0 = Math.max(0, Math.floor(box.y0 * scale));
      const y1 = Math.min(height, Math.ceil(box.y1 * scale));
      for (let y = y0; y < y1; y++) {
        mask.fill(1, y * width + x0, y * width + x1);
      }
    }
  }
  // Fixed point (x256) so the loop is integer arithmetic, which is about twice as fast as floats
  // here. Output = bg + (fg - bg) * clamp(1 - M * c), folded into one multiply-add per channel:
  // bg + d - (d * M) * c, clamped to the range [bg, fg].
  const lo = DARK_PAGE_BG;
  const hi = DARK_PAGE_FG;
  const coefficients = M.map((row, channel) => {
    const range = (hi[channel] as number) - (lo[channel] as number);
    return row.map((m) => Math.round((range * m * 256) / 255));
  }) as [number[], number[], number[]];
  const [[a0, a1, a2], [b0, b1, b2], [c0, c1, c2]] = coefficients as [
    [number, number, number],
    [number, number, number],
    [number, number, number],
  ];
  // The offset: bg + range, in x256 fixed point, plus 128 to round.
  const o0 = ((lo[0] + hi[0] - lo[0]) << 8) + 128;
  const o1 = ((lo[1] + hi[1] - lo[1]) << 8) + 128;
  const o2 = ((lo[2] + hi[2] - lo[2]) << 8) + 128;
  const min0 = lo[0] << 8;
  const max0 = hi[0] << 8;
  const min1 = lo[1] << 8;
  const max1 = hi[1] << 8;
  const min2 = lo[2] << 8;
  const max2 = hi[2] << 8;
  const count = width * height;
  for (let p = 0, i = 0; p < count; p++, i += 4) {
    if (mask?.[p]) {
      continue;
    }
    const r = pixels[i] as number;
    const g = pixels[i + 1] as number;
    const b = pixels[i + 2] as number;
    let vr = o0 - (a0 * r + a1 * g + a2 * b);
    let vg = o1 - (b0 * r + b1 * g + b2 * b);
    let vb = o2 - (c0 * r + c1 * g + c2 * b);
    vr = vr < min0 ? min0 : Math.min(vr, max0);
    vg = vg < min1 ? min1 : Math.min(vg, max1);
    vb = vb < min2 ? min2 : Math.min(vb, max2);
    pixels[i] = vr >> 8;
    pixels[i + 1] = vg >> 8;
    pixels[i + 2] = vb >> 8;
  }
  return pixels;
}
