// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { type CompressOutcome, outcomeMatches } from "./CompressDialog";

const targetOutcome: CompressOutcome = {
  mode: "target",
  preset: "balanced",
  size: 900_000,
  images: 2,
  target: { bytes: 1_000_000, reached: true, over: 0, attempts: 2, setting: "balanced" },
};

describe("outcomeMatches", () => {
  it("accepts a target copy only for the size it was made for", () => {
    expect(outcomeMatches(targetOutcome, { target: 1_000_000 })).toBe(true);
    expect(outcomeMatches(targetOutcome, { target: 2_000_000 })).toBe(false);
    expect(outcomeMatches(targetOutcome, { preset: "balanced" })).toBe(false);
  });

  it("accepts a preset copy only for the preset it was made with", () => {
    const outcome: CompressOutcome = { mode: "preset", preset: "smallest", size: 1, images: 0 };
    expect(outcomeMatches(outcome, { preset: "smallest" })).toBe(true);
    expect(outcomeMatches(outcome, { preset: "high" })).toBe(false);
    expect(outcomeMatches(outcome, { target: 1_000_000 })).toBe(false);
  });
});
