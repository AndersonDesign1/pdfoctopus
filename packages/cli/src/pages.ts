// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Page lists as people type them: "1-3,5", "4-", "-2" or "all" (1-based) → 0-based indices.

import { parsePageRanges } from "@pdfoctopus/core";
import { usageError } from "./errors";

/** The pages named, without repeats. Sorted unless `keepOrder` (extract and move care). */
export function selectPages(spec: string | undefined, count: number, keepOrder = false): number[] {
  const text = (spec ?? "all").trim();
  if (text.toLowerCase() === "all") {
    return Array.from({ length: count }, (_, i) => i);
  }
  let groups: number[][];
  try {
    groups = parsePageRanges(text, count);
  } catch (err) {
    throw usageError((err as Error).message);
  }
  const unique = [...new Set(groups.flat())];
  return keepOrder ? unique : unique.sort((a, b) => a - b);
}

/** One group of 0-based pages per range, for split. */
export function pageGroups(spec: string, count: number): number[][] {
  try {
    return parsePageRanges(spec, count);
  } catch (err) {
    throw usageError((err as Error).message);
  }
}

/** Check a 1-based page number from an argument and return it 0-based. */
export function onePage(value: unknown, count: number, what = "page"): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > count) {
    throw usageError(`${what} must be a number from 1 to ${count}`);
  }
  return n - 1;
}
