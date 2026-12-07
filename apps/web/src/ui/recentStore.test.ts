// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The recent list with IndexedDB there (fake-indexeddb stands in for the browser's).

import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  clearRecent,
  forgetRecent,
  listRecent,
  RECENT_LIMIT,
  RECENT_MAX_BYTES,
  readRecent,
  rememberRecent,
} from "./recent";

const pdf = (text: string) => new Blob([`%PDF ${text}`], { type: "application/pdf" });

describe("recent files", () => {
  beforeEach(async () => {
    await clearRecent();
  });

  it("keeps a copy that opens again, newest first", async () => {
    await rememberRecent("a.pdf", pdf("a"));
    await new Promise((r) => setTimeout(r, 2));
    await rememberRecent("b.pdf", pdf("b"));
    expect((await listRecent()).map((f) => f.name)).toEqual(["b.pdf", "a.pdf"]);
    const file = await readRecent("a.pdf");
    expect(file?.name).toBe("a.pdf");
    expect(await file?.text()).toBe("%PDF a");
  });

  it("replaces the copy of a file of the same name", async () => {
    await rememberRecent("a.pdf", pdf("old"));
    await rememberRecent("a.pdf", pdf("saved"));
    expect(await listRecent()).toHaveLength(1);
    expect(await (await readRecent("a.pdf"))?.text()).toBe("%PDF saved");
  });

  it("drops the old copy when the new one is too big to keep", async () => {
    await rememberRecent("a.pdf", pdf("small"));
    const big = { size: RECENT_MAX_BYTES + 1 } as Blob;
    await rememberRecent("a.pdf", big);
    expect(await readRecent("a.pdf")).toBeNull();
  });

  it("keeps only the newest few", async () => {
    for (let i = 0; i < RECENT_LIMIT + 2; i++) {
      await rememberRecent(`${i}.pdf`, pdf(String(i)));
      await new Promise((r) => setTimeout(r, 2));
    }
    const names = (await listRecent()).map((f) => f.name);
    expect(names).toHaveLength(RECENT_LIMIT);
    expect(names[0]).toBe(`${RECENT_LIMIT + 1}.pdf`);
    expect(await readRecent("0.pdf")).toBeNull();
  });

  it("forgets one, or all", async () => {
    await rememberRecent("a.pdf", pdf("a"));
    await rememberRecent("b.pdf", pdf("b"));
    await forgetRecent("a.pdf");
    expect((await listRecent()).map((f) => f.name)).toEqual(["b.pdf"]);
    await clearRecent();
    expect(await listRecent()).toEqual([]);
  });
});
