// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Dark pages: the pixel look (paper dark grey, ink light, hues kept), which pictures are left in
// their own colours, and that it is display only (saving and exports never see it).

import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import { createPdf } from "./create";
import { DARK_PAGE_BG, DARK_PAGE_FG, darkenPixels, photoBoxes } from "./darkPages";
import { createBlankPdf, PdfEngine } from "./engine";

function rgba(...pixels: [number, number, number][]): Uint8ClampedArray {
  return Uint8ClampedArray.from(pixels.flatMap(([r, g, b]) => [r, g, b, 255]));
}

describe("the pixel look", () => {
  it("turns white paper dark grey and black ink light", () => {
    const px = darkenPixels(rgba([255, 255, 255], [0, 0, 0]), 2, 1, 1);
    expect(Array.from(px.slice(0, 4))).toEqual([...DARK_PAGE_BG, 255]);
    expect(Array.from(px.slice(4, 8))).toEqual([...DARK_PAGE_FG, 255]);
    // Dark grey, not pure black.
    expect(Math.max(...DARK_PAGE_BG)).toBeGreaterThan(0);
  });

  it("keeps a saturated colour's hue while flipping its lightness", () => {
    const [red, blue] = [rgba([220, 20, 20]), rgba([20, 20, 220])].map((p) => {
      darkenPixels(p, 1, 1, 1);
      return Array.from(p.slice(0, 3));
    }) as [number[], number[]];
    // Still red: red leads and green and blue are about equal; and now it is lighter than it was.
    expect(red[0]).toBeGreaterThan(red[1] as number);
    expect(Math.abs((red[1] as number) - (red[2] as number))).toBeLessThan(25);
    expect(red[0]).toBeGreaterThan(220 * 0.8);
    // Still blue.
    expect(blue[2]).toBeGreaterThan(blue[0] as number);
    expect(blue[2]).toBeGreaterThan(blue[1] as number);
  });

  it("leaves the boxes it is told to keep, and nothing else", () => {
    // A 4x2 page at scale 1 with the picture in the right half.
    const white: [number, number, number] = [255, 255, 255];
    const px = rgba(white, white, white, white, white, white, white, white);
    darkenPixels(px, 4, 2, 1, [{ x0: 2, y0: 0, x1: 4, y1: 2 }]);
    expect(Array.from(px.slice(0, 3))).toEqual([...DARK_PAGE_BG]);
    expect(Array.from(px.slice(8, 11))).toEqual([255, 255, 255]);
    expect(Array.from(px.slice(28, 31))).toEqual([255, 255, 255]);
    expect(Array.from(px.slice(16, 19))).toEqual([...DARK_PAGE_BG]);
  });
});

describe("which pictures keep their colours", () => {
  it("keeps photos and logos, and darkens a page-sized scan", () => {
    const keep = photoBoxes(
      [
        { x0: 50, y0: 50, x1: 250, y1: 200 },
        // A scan: more than 80% of a 600 x 800 page.
        { x0: 0, y0: 0, x1: 600, y1: 800 },
        // Entirely off the page.
        { x0: 700, y0: 0, x1: 800, y1: 100 },
      ],
      600,
      800,
    );
    expect(keep).toEqual([{ x0: 50, y0: 50, x1: 250, y1: 200 }]);
  });

  it("treats exactly 80% coverage as a photo and clips boxes to the page", () => {
    // 80% is not "more than 80%".
    expect(photoBoxes([{ x0: 0, y0: 0, x1: 80, y1: 100 }], 100, 100)).toHaveLength(1);
    expect(photoBoxes([{ x0: -20, y0: -20, x1: 40, y1: 40 }], 100, 100)).toEqual([
      { x0: 0, y0: 0, x1: 40, y1: 40 },
    ]);
  });
});

function picturePdf(fit: "picture" | "paper", alpha = false): Uint8Array {
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 120, 120], alpha);
  pix.clear(0);
  if (alpha) {
    // clear() leaves the alpha opaque: make every pixel see-through.
    const px = pix.getPixels();
    for (let i = 3; i < px.length; i += 4) {
      px[i] = 0;
    }
  }
  const bytes = pix.asPNG().slice();
  pix.destroy();
  return createPdf({
    kind: "pictures",
    pictures: [{ bytes, width: 120, height: 120 }],
    layout: fit === "picture" ? { fit: "picture" } : { fit: "paper", paper: "a4" },
  });
}

describe("dark pages in the engine", () => {
  it("finds where a picture sits on the page", () => {
    const engine = new PdfEngine();
    engine.open(picturePdf("paper"));
    const [box] = engine.pageImageBoxes(0);
    expect(box).toBeDefined();
    expect(box!.x1 - box!.x0).toBeGreaterThan(300);
    expect(box!.y0).toBeGreaterThanOrEqual(0);
    engine.close();
  });

  it("keeps a photo's colours and darkens the paper round it", () => {
    const engine = new PdfEngine();
    engine.open(picturePdf("paper"));
    const dark = engine.renderPage(0, 1, true);
    const [box] = engine.pageImageBoxes(0);
    const at = (x: number, y: number) =>
      Array.from(dark.pixels.slice((y * dark.width + x) * 4, (y * dark.width + x) * 4 + 3));
    // The corner is paper (now dark grey); the middle of the (black) picture is untouched black.
    expect(at(2, 2)).toEqual([...DARK_PAGE_BG]);
    expect(at(Math.round((box!.x0 + box!.x1) / 2), Math.round((box!.y0 + box!.y1) / 2))).toEqual([
      0, 0, 0,
    ]);
    engine.close();
  });

  it("darkens a picture with transparency along with the page, as it does a logo", () => {
    const engine = new PdfEngine();
    // Fully transparent: the paper shows through, so it has to go dark too.
    engine.open(picturePdf("paper", true));
    expect(engine.pageImageBoxes(0)).toEqual([]);
    const dark = engine.renderPage(0, 1, true);
    const [x, y] = [Math.floor(dark.width / 2), Math.floor(dark.height / 2)];
    const at = (y * dark.width + x) * 4;
    expect(Array.from(dark.pixels.slice(at, at + 3))).toEqual([...DARK_PAGE_BG]);
    engine.close();
  });

  it("darkens a page-sized scan, picture and all", () => {
    const engine = new PdfEngine();
    engine.open(picturePdf("picture"));
    const dark = engine.renderPage(0, 1, true);
    // The black picture covers the page: it is turned light like ink.
    expect(Array.from(dark.pixels.slice(0, 3))).toEqual([...DARK_PAGE_FG]);
    engine.close();
  });

  it("is display only: the normal render, a save and a PNG export ignore it", () => {
    const engine = new PdfEngine();
    engine.open(createBlankPdf(1, 100, 100));
    const before = engine.renderPage(0, 1);
    const darkened = engine.renderPage(0, 1, true);
    expect(Array.from(darkened.pixels.slice(0, 3))).toEqual([...DARK_PAGE_BG]);
    // Rendering dark left no trace: the plain render is still white, and so is an export.
    expect(Array.from(engine.renderPage(0, 1).pixels.slice(0, 3))).toEqual([255, 255, 255]);
    expect(engine.renderPage(0, 1).pixels).toEqual(before.pixels);
    const png = engine.renderPagePng(0, 1);
    const exported = new mupdf.Image(png).toPixmap().getPixels();
    expect(Array.from(exported.slice(0, 3))).toEqual([255, 255, 255]);
    // Saving doesn't mark the document as changed or alter its bytes.
    const saved = engine.save();
    expect(saved.length).toBeGreaterThan(0);
    const reopened = new PdfEngine();
    reopened.open(saved);
    expect(Array.from(reopened.renderPage(0, 1).pixels.slice(0, 3))).toEqual([255, 255, 255]);
    reopened.close();
    engine.close();
  });
});
