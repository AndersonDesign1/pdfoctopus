// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { listRecent, rememberRecent, whenOpened } from "./recent";

describe("whenOpened", () => {
  const now = new Date(2026, 11, 7, 15, 0).getTime();
  it("says Today and Yesterday, then a date", () => {
    expect(whenOpened(new Date(2026, 11, 7, 1, 0).getTime(), now)).toBe("Today");
    expect(whenOpened(new Date(2026, 11, 6, 23, 0).getTime(), now)).toBe("Yesterday");
    expect(whenOpened(new Date(2026, 11, 2, 9, 0).getTime(), now)).not.toMatch(/Today|Yesterday/);
  });
});

describe("without IndexedDB", () => {
  it("keeps nothing and never throws", async () => {
    await rememberRecent("a.pdf", new Blob(["%PDF"]));
    expect(await listRecent()).toEqual([]);
  });
});
