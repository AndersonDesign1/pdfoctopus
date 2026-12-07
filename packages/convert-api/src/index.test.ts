// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from "vitest";
import { dayOf, isOfficeType, isReason, LIMITS, leftToday, nextReset, REASONS } from "./index";

describe("the daily reset", () => {
  test("is the next midnight, UTC", () => {
    expect(nextReset(Date.parse("2026-12-07T13:45:00Z")).toISOString()).toBe(
      "2026-12-08T00:00:00.000Z",
    );
    // A moment after midnight: the next one, a day later.
    expect(nextReset(Date.parse("2026-12-08T00:00:00.001Z")).toISOString()).toBe(
      "2026-12-09T00:00:00.000Z",
    );
    // Exactly midnight belongs to the new day.
    expect(nextReset(Date.parse("2026-12-08T00:00:00Z")).toISOString()).toBe(
      "2026-12-09T00:00:00.000Z",
    );
    // Across a month and a year.
    expect(nextReset(Date.parse("2026-12-31T23:59:59Z")).toISOString()).toBe(
      "2027-01-01T00:00:00.000Z",
    );
  });

  test("days are UTC dates", () => {
    expect(dayOf(Date.parse("2026-12-07T23:59:59.999Z"))).toBe("2026-12-07");
    expect(dayOf(Date.parse("2026-12-08T00:00:00Z"))).toBe("2026-12-08");
  });
});

describe("the API's vocabulary", () => {
  test("every reason the owner listed, and nothing else", () => {
    expect([...REASONS].sort()).toEqual(
      [
        "too_large",
        "rate_minute",
        "daily_ip",
        "daily_global",
        "busy",
        "disabled",
        "timeout",
        "failed",
        "unsupported",
      ].sort(),
    );
    expect(isReason("busy")).toBe(true);
    expect(isReason("nope")).toBe(false);
    expect(isReason(3)).toBe(false);
  });

  test("the agreed limits", () => {
    expect(LIMITS.maxFileBytes).toBe(25 * 1024 * 1024);
    expect(LIMITS.perMinute).toBe(3);
    expect(LIMITS.dailyPerIp).toBe(20);
    expect(LIMITS.dailyGlobal).toBe(300);
    expect(LIMITS.timeoutSeconds).toBe(60);
    expect(LIMITS.servers).toBe(3);
  });

  test("office types", () => {
    expect(isOfficeType("docx")).toBe(true);
    expect(isOfficeType("pdf")).toBe(false);
    expect(isOfficeType("constructor")).toBe(false);
  });

  test("what's left is the lower of one's own and everyone's", () => {
    expect(leftToday({ ipLeft: 17, globalLeft: 250 })).toBe(17);
    expect(leftToday({ ipLeft: 17, globalLeft: 4 })).toBe(4);
    expect(leftToday({ ipLeft: -1, globalLeft: 4 })).toBe(0);
    expect(leftToday({ ipLeft: null, globalLeft: null })).toBeNull();
  });
});
