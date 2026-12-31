// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Performance guards that are stable on a shared CI machine: they count things (pages drawn,
// canvases, live bitmaps and their bytes, workers) rather than time them, and the only time
// limits are generous ones. See "Phase 7: performance pass" in PHASES.md for the measurements.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { writeBigPdf } from "./bigPdf";
import { fixture, start } from "./helpers";

/** What the instrumentation below counts in the page. */
interface Counts {
  /** ImageBitmaps made and not yet closed, and their pixels' bytes. */
  bitmaps: number;
  bitmapBytes: number;
  /** ImageBitmaps made since the page loaded. */
  bitmapsMade: number;
  /** Page-sized ones of those (not thumbnails), and their bytes. */
  pageBitmapsMade: number;
  pageBytesMade: number;
  /** Object URLs made and not yet revoked. */
  urls: number;
  pageCanvases: number;
  thumbCanvases: number;
}

/**
 * Bitmaps at least this big are pages rendered for the main view: a page at fit-width there is
 * about 5 MB, a thumbnail about 65 KB. (A page shown stretched from its thumbnail while its own
 * render is under way doesn't count as drawn.)
 */
const PAGE_BITMAP_BYTES = 1024 * 1024;

/**
 * Counts live ImageBitmaps (and their bytes) and object URLs, and marks a canvas `data-drawn`
 * once a page-sized bitmap is drawn on it (any bitmap, for thumbnails). Runs in the page
 * before the app.
 */
function instrument(pageBitmapBytes: number) {
  const counts = {
    bitmaps: 0,
    bitmapBytes: 0,
    bitmapsMade: 0,
    pageBitmapsMade: 0,
    pageBytesMade: 0,
    urls: 0,
  };
  (window as unknown as { __counts: typeof counts }).__counts = counts;
  const create = window.createImageBitmap.bind(window) as (
    ...args: unknown[]
  ) => Promise<ImageBitmap>;
  window.createImageBitmap = (async (...args: unknown[]) => {
    const bitmap = await create(...args);
    const bytes = bitmap.width * bitmap.height * 4;
    counts.bitmaps++;
    counts.bitmapsMade++;
    counts.bitmapBytes += bytes;
    if (bytes >= pageBitmapBytes) {
      counts.pageBitmapsMade++;
      counts.pageBytesMade += bytes;
    }
    const close = bitmap.close.bind(bitmap);
    let closed = false;
    bitmap.close = () => {
      if (!closed) {
        closed = true;
        counts.bitmaps--;
        counts.bitmapBytes -= bytes;
      }
      close();
    };
    return bitmap;
  }) as typeof window.createImageBitmap;
  const live = new Set<string>();
  const { createObjectURL, revokeObjectURL } = URL;
  URL.createObjectURL = (object: Blob | MediaSource) => {
    const url = createObjectURL(object);
    live.add(url);
    counts.urls = live.size;
    return url;
  };
  URL.revokeObjectURL = (url: string) => {
    live.delete(url);
    counts.urls = live.size;
    revokeObjectURL(url);
  };
  const drawImage = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (
    this: CanvasRenderingContext2D,
    ...args: unknown[]
  ) {
    const source = args[0] as { width: number; height: number };
    const small = source.width * source.height * 4 < pageBitmapBytes;
    if (!small || !this.canvas.closest(".pdfo-page")) {
      this.canvas.dataset.drawn = "1";
    }
    return (drawImage as (...a: unknown[]) => void).apply(this, args);
  };
}

async function counts(page: Page): Promise<Counts> {
  return page.evaluate(() => ({
    ...(window as unknown as { __counts: Omit<Counts, "pageCanvases" | "thumbCanvases"> }).__counts,
    pageCanvases: document.querySelectorAll(".pdfo-page canvas").length,
    thumbCanvases: document.querySelectorAll(".pdfo-thumb canvas").length,
  }));
}

/** Choose a file by path and wait until its page `page` (1-based) is drawn. */
async function openFile(page: Page, path: string, pages: number): Promise<void> {
  await page.locator('input[type="file"][accept*="pdf"]').first().setInputFiles(path);
  await waitForDrawn(page, 1, pages);
}

async function waitForDrawn(page: Page, number: number, pages: number): Promise<void> {
  const canvas = page.getByRole("img", { name: new RegExp(`^Page ${number} of ${pages}\\b`) });
  // Generous: on a busy CI machine. Locally, a 2,000-page file shows its first page in 0.2 s.
  await expect(canvas).toHaveAttribute("data-drawn", "1", { timeout: 30_000 });
}

async function scrollTo(page: Page, fraction: number): Promise<void> {
  await page.locator(".pdfo-scroller").evaluate((el, f) => {
    el.scrollTop = (el.scrollHeight - el.clientHeight) * f;
  }, fraction);
}

/** Wait until every page in the main view has its own render drawn (not a placeholder). */
async function waitForPagesDrawn(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const canvases = [...document.querySelectorAll<HTMLCanvasElement>(".pdfo-page canvas")];
      return canvases.length > 0 && canvases.every((c) => c.dataset.drawn === "1");
    },
    null,
    { timeout: 30_000, polling: 20 },
  );
}

/** Made once per test process: a 2,000-page text file (1 MB). */
let longFile: string | undefined;
function long(): string {
  longFile ??= writeBigPdf(join(tmpdir(), `pdfoctopus-2000-pages-${process.pid}.pdf`), {
    pages: 2000,
  });
  return longFile;
}

// Bitmap caches (apps/web/src/viewer/renderer.ts): at most 96 MB of pages and 16 MB of
// thumbnails. Allow for a render or two that has arrived but isn't in a cache yet.
const BITMAP_BUDGET = 128 * 1024 * 1024;

test.beforeEach(async ({ page }) => {
  await page.addInitScript(instrument, PAGE_BITMAP_BYTES);
});

test("a 2,000-page file opens, and only the pages shown are rendered", async ({ page }) => {
  await start(page);
  await openFile(page, long(), 2000);
  let now = await counts(page);
  // The pages on screen and one either side, and the thumbnails in view: not 2,000 of each.
  expect(now.pageCanvases).toBeLessThanOrEqual(6);
  expect(now.thumbCanvases).toBeLessThanOrEqual(20);
  expect(now.bitmapsMade).toBeLessThanOrEqual(30);

  // Going straight to the end renders the pages there, not everything in between.
  const before = now.bitmapsMade;
  await scrollTo(page, 1);
  await waitForDrawn(page, 2000, 2000);
  now = await counts(page);
  expect(now.bitmapsMade - before).toBeLessThanOrEqual(30);
  expect(now.pageCanvases).toBeLessThanOrEqual(6);
});

test("scrolling through a long file keeps canvases and bitmaps bounded", async ({ page }) => {
  await start(page);
  await openFile(page, long(), 2000);
  let peak = { pageCanvases: 0, thumbCanvases: 0, bitmapBytes: 0 };
  // 60 stops from top to bottom, each waiting for the pages there to render, so the caches
  // fill up whatever the machine's speed.
  for (let i = 1; i <= 60; i++) {
    await scrollTo(page, i / 60);
    await waitForPagesDrawn(page);
    const now = await counts(page);
    peak = {
      pageCanvases: Math.max(peak.pageCanvases, now.pageCanvases),
      thumbCanvases: Math.max(peak.thumbCanvases, now.thumbCanvases),
      bitmapBytes: Math.max(peak.bitmapBytes, now.bitmapBytes),
    };
  }
  await waitForDrawn(page, 2000, 2000);
  const end = await counts(page);
  // Far more page bitmaps were made than the caches may keep, so their limits were tested.
  expect(end.pageBitmapsMade).toBeGreaterThan(60);
  expect(end.pageBytesMade).toBeGreaterThan(2 * BITMAP_BUDGET);
  expect(peak.pageCanvases).toBeLessThanOrEqual(6);
  expect(peak.thumbCanvases).toBeLessThanOrEqual(20);
  expect(peak.bitmapBytes).toBeLessThanOrEqual(BITMAP_BUDGET);
  // Viewing makes no object URLs (they're only for downloads).
  expect(end.urls).toBe(0);
});

test("a tab behind keeps no pages drawn, and closing it frees the rest", async ({ page }) => {
  await start(page);
  await openFile(page, long(), 2000);
  for (let i = 1; i <= 10; i++) {
    await scrollTo(page, i / 10);
    await page.waitForTimeout(50);
  }
  await waitForDrawn(page, 2000, 2000);
  const before = await counts(page);
  expect(before.bitmaps).toBeGreaterThan(10);

  await openFile(page, fixture("generated/invoice.pdf"), 1);
  // Its thumbnails (16 MB at most), the invoice's page (about 5 MB), and at most one render
  // that was under way.
  await expect.poll(async () => (await counts(page)).bitmapBytes).toBeLessThan(28 * 1024 * 1024);
  // Its canvases are still in the page, with nothing in them.
  const drawnBehind = await page
    .locator(".tab-panel[hidden] .pdfo-page canvas")
    .evaluateAll((all) => all.filter((c) => (c as HTMLCanvasElement).width > 0).length);
  expect(drawnBehind).toBe(0);

  await page
    .getByRole("tab", { name: /^pdfoctopus-2000-pages/ })
    .locator(".doc-tab-close")
    .click();
  const after = await counts(page);
  expect(after.bitmaps).toBeLessThanOrEqual(3);
  expect(after.pageCanvases).toBe(1);
  expect(after.thumbCanvases).toBe(1);
});

test("each tab has an engine of its own, gone when the tab closes", async ({ page }) => {
  const closed: string[] = [];
  page.on("worker", (worker) => worker.on("close", () => closed.push(worker.url())));
  await start(page);
  await openFile(page, fixture("generated/report-500-pages.pdf"), 500);
  await openFile(page, fixture("generated/invoice.pdf"), 1);
  expect(closed).toHaveLength(0);
  // Its memory goes with it: MuPDF's never shrinks while its worker lives.
  await page.getByRole("tab", { name: "report-500-pages.pdf" }).locator(".doc-tab-close").click();
  await expect.poll(() => closed.length).toBe(1);
  await waitForDrawn(page, 1, 1);
});

// ---- What the first visit downloads ----

const dist = fileURLToPath(new URL("../../web/dist/", import.meta.url));

/** Built files, gzip-compressed sizes in bytes (servers compress them). */
function gzipped(file: string): number {
  return gzipSync(readFileSync(join(dist, file))).length;
}

/**
 * Size budgets for what the browser downloads before the app works, about 15% over the
 * sizes when they were set (2026-12-04). If one fails, look at what made it grow before
 * raising it: a big dependency or a rarely used feature can usually be loaded only when needed
 * (as signing is).
 */
const BUDGET = {
  /** The app's own script (React included), gzipped: 126 KB. */
  entry: 145 * 1024,
  /** Its stylesheet, gzipped: 5 KB. */
  css: 8 * 1024,
  /** The worker's scripts (MuPDF's JavaScript included), gzipped: 79 KB. */
  worker: 92 * 1024,
  /**
   * MuPDF's WebAssembly, uncompressed: 6.5 MB (2.9 MB gzipped), our own PDF-only build
   * (packages/mupdf), set 2026-12-13. It was 10.4 MB from npm.
   */
  wasm: 7.5 * 1024 * 1024,
};

test("the first download stays within its size budget", () => {
  const html = readFileSync(join(dist, "index.html"), "utf8");
  const entry = html.match(/<script type="module"[^>]*src="\/(assets\/[^"]+\.js)"/)?.[1];
  const css = html.match(/<link rel="stylesheet"[^>]*href="\/(assets\/[^"]+\.css)"/)?.[1];
  expect(entry, "index.html has the app's script").toBeTruthy();
  expect(css, "index.html has the app's stylesheet").toBeTruthy();
  // The engine's files are hinted (see engineHints in apps/web/vite.config.ts), so they
  // download alongside the page instead of one after another once the app has started.
  const hinted = [...html.matchAll(/<link rel="prefetch" href="\/(assets\/[^"]+)"/g)].map(
    (m) => m[1] as string,
  );
  const wasm = hinted.filter((f) => f.endsWith(".wasm"));
  const scripts = hinted.filter((f) => f.endsWith(".js"));
  expect(wasm, "MuPDF's .wasm is hinted").toHaveLength(1);
  expect(scripts.some((f) => /\/worker-/.test(f))).toBe(true);
  expect(scripts.some((f) => /\/engine-/.test(f))).toBe(true);
  // Every built file that's hinted exists (the hints can't point at an old build's files).
  const built = new Set(readdirSync(join(dist, "assets")).map((f) => `assets/${f}`));
  for (const file of hinted) {
    expect(built.has(file), file).toBe(true);
  }
  // The worker's own requests reuse the prefetched files only if they may be cached without
  // asking the server again. Otherwise the browser downloads the 6.5 MB .wasm twice.
  const headers = readFileSync(join(dist, "_headers"), "utf8");
  expect(headers).toMatch(/^\/assets\/\*\n\s+Cache-Control: public, max-age=31536000, immutable$/m);

  const sizes = {
    entry: gzipped(entry as string),
    css: gzipped(css as string),
    worker: scripts.reduce((sum, f) => sum + gzipped(f), 0),
    wasm: statSync(join(dist, wasm[0] as string)).size,
  };
  for (const key of Object.keys(BUDGET) as (keyof typeof BUDGET)[]) {
    expect(sizes[key], `${key}: ${sizes[key]} bytes`).toBeLessThanOrEqual(BUDGET[key]);
  }
});
