// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { CLICKS, LONG_QUIET_MS, looksStuck, QUIET_MS } from "./stuck";

describe("looksStuck", () => {
  it("needs a quiet spell and a few clicks", () => {
    expect(looksStuck(QUIET_MS, CLICKS, true)).toBe(true);
    expect(looksStuck(QUIET_MS - 1, CLICKS, true)).toBe(false);
    expect(looksStuck(QUIET_MS, CLICKS - 1, true)).toBe(false);
  });

  it("or a long quiet spell while they're still there", () => {
    expect(looksStuck(LONG_QUIET_MS, 0, true)).toBe(true);
    expect(looksStuck(LONG_QUIET_MS, 0, false)).toBe(false);
  });
});
