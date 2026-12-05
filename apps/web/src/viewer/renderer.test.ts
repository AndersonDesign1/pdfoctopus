// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { BitmapCache } from "./renderer";

/** Enough of an ImageBitmap for the cache: a size and a close() we can observe. */
function fakeBitmap(width: number, height: number) {
  return {
    width,
    height,
    closed: false,
    close() {
      this.closed = true;
    },
  };
}
type Fake = ReturnType<typeof fakeBitmap>;
const asBitmap = (f: Fake) => f as unknown as ImageBitmap;

describe("BitmapCache", () => {
  it("evicts by memory, least recently used first, and frees evicted bitmaps", () => {
    const mb = 1024 * 1024;
    const cache = new BitmapCache(10 * mb, 1);
    // Each bitmap is 1024 x 1024 x 4 bytes = 4 MB.
    const a = fakeBitmap(1024, 1024);
    const b = fakeBitmap(1024, 1024);
    const c = fakeBitmap(1024, 1024);
    cache.set("0@1", { bitmap: asBitmap(a), scale: 1 });
    cache.set("1@1", { bitmap: asBitmap(b), scale: 1 });
    cache.get("0@1"); // a is now the most recently used
    cache.set("2@1", { bitmap: asBitmap(c), scale: 1 });
    expect(cache.totalBytes).toBe(8 * mb);
    expect(b.closed).toBe(true);
    expect(a.closed).toBe(false);
    expect(cache.get("1@1")).toBeUndefined();
  });

  it("keeps only the newest entry over budget, so the budget is a ceiling", () => {
    const mb = 1024 * 1024;
    // Two 64 MB bitmaps (the largest a page renders at) in a 96 MB cache: only one stays.
    const cache = new BitmapCache(96 * mb);
    const a = fakeBitmap(4096, 4096);
    const b = fakeBitmap(4096, 4096);
    cache.set("0@8", { bitmap: asBitmap(a), scale: 8 });
    cache.set("1@8", { bitmap: asBitmap(b), scale: 8 });
    expect(cache.size).toBe(1);
    expect(cache.totalBytes).toBe(64 * mb);
    expect(a.closed).toBe(true);
    expect(b.closed).toBe(false);
    // A bitmap bigger than the whole budget is still kept, as the newest.
    const tiny = new BitmapCache(1);
    const c = fakeBitmap(100, 100);
    tiny.set("0@1", { bitmap: asBitmap(c), scale: 1 });
    expect(tiny.size).toBe(1);
    expect(c.closed).toBe(false);
  });

  it("finds the closest scale for a placeholder", () => {
    const cache = new BitmapCache(1024 * 1024 * 1024);
    cache.set("3@1", { bitmap: asBitmap(fakeBitmap(10, 10)), scale: 1 });
    cache.set("3@2", { bitmap: asBitmap(fakeBitmap(20, 20)), scale: 2 });
    cache.set("30@1.6", { bitmap: asBitmap(fakeBitmap(16, 16)), scale: 1.6 });
    expect(cache.closest(3, 1.7)?.scale).toBe(2);
    expect(cache.closest(3, 0.5)?.scale).toBe(1);
    expect(cache.closest(4, 1)).toBeUndefined();
  });
});
