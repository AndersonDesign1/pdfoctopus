// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  alreadyThere,
  formatBytes,
  formatPageSize,
  formatRanges,
  movePosition,
  parsePdfDate,
} from "./format";

describe("parsePdfDate", () => {
  it("parses full dates with time zones", () => {
    expect(parsePdfDate("D:20261103142000+01'00'")?.toISOString()).toBe("2026-11-03T13:20:00.000Z");
    expect(parsePdfDate("D:20261103142000Z")?.toISOString()).toBe("2026-11-03T14:20:00.000Z");
    expect(parsePdfDate("D:20261103142000-05'30")?.toISOString()).toBe("2026-11-03T19:50:00.000Z");
  });

  it("fills in missing parts", () => {
    expect(parsePdfDate("D:2026")?.toISOString()).toBe("2026-01-01T00:00:00.000Z");
  });

  it("keeps years before 100 as written", () => {
    expect(parsePdfDate("D:00500615000000Z")?.getUTCFullYear()).toBe(50);
  });

  it("rejects text that isn't a date", () => {
    expect(parsePdfDate("yesterday")).toBeNull();
  });
});

describe("formatting", () => {
  it("formats sizes", () => {
    expect(formatBytes(500)).toBe("500 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatPageSize(595, 842)).toBe("210 × 297 mm (A4)");
    expect(formatPageSize(842, 595)).toBe("297 × 210 mm (A4, landscape)");
    expect(formatPageSize(612, 792)).toBe("216 × 279 mm (Letter)");
  });
});

describe("parsePdfDate rejects malformed dates", () => {
  it.each([
    "D:20261303000000Z", // month 13
    "D:20260231000000Z", // 31 February
    "D:20261103250000Z", // hour 25
    "D:20261103142000+99'99'", // impossible offset
    "D:20261103142000 trailing junk",
  ])("%s", (value) => {
    expect(parsePdfDate(value)).toBeNull();
  });

  it("still accepts the trailing apostrophe some producers write", () => {
    expect(parsePdfDate("D:20261103142000+01'00'")?.toISOString()).toBe("2026-11-03T13:20:00.000Z");
    expect(parsePdfDate("D:20261103142000+0100")?.toISOString()).toBe("2026-11-03T13:20:00.000Z");
  });
});

describe("formatRanges", () => {
  it("joins runs of pages into ranges", () => {
    expect(formatRanges([])).toBe("");
    expect(formatRanges([4])).toBe("5");
    expect(formatRanges([0, 1, 2, 4, 7, 8])).toBe("1-3, 5, 8-9");
  });
});

describe("movePosition", () => {
  it("turns the page number typed into the index the first page moves to", () => {
    expect(movePosition("1", 10, 1)).toBe(0);
    expect(movePosition(" 10 ", 10, 1)).toBe(9);
    expect(movePosition("8", 10, 3)).toBe(7);
  });

  it("refuses numbers where the pages wouldn't fit, and anything that isn't a number", () => {
    const oneToTen = "Type a page number from 1 to 10.";
    expect(movePosition("0", 10, 1)).toBe(oneToTen);
    expect(movePosition("11", 10, 1)).toBe(oneToTen);
    expect(movePosition("9", 10, 3)).toBe("Type a page number from 1 to 8, so all 3 pages fit.");
    expect(movePosition("8", 10, 3)).toBe(7);
    expect(movePosition("", 10, 1)).toBe(oneToTen);
    expect(movePosition("2.5", 10, 1)).toBe(oneToTen);
    expect(movePosition("-1", 10, 1)).toBe(oneToTen);
    expect(movePosition("abc", 10, 3)).toBe("Type a page number from 1 to 8.");
  });
});

describe("alreadyThere", () => {
  it("is true only when the pages already sit at that place, in a row", () => {
    expect(alreadyThere([2], 2)).toBe(true);
    expect(alreadyThere([2, 3, 4], 2)).toBe(true);
    expect(alreadyThere([2, 3, 4], 3)).toBe(false);
  });

  it("still lets a spread-out selection be gathered at its own first page", () => {
    expect(alreadyThere([1, 4, 6], 1)).toBe(false);
    expect(movePosition("2", 10, 3)).toBe(1);
  });
});
