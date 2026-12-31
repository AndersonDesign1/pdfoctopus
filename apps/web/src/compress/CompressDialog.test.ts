// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import type { CompressOutcome } from "./CompressDialog";
import { outcomeMatches, savingPercent, worthSaving } from "./CompressDialog";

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

describe("worthSaving", () => {
  it("keeps a copy under the target savable even if it saves less than 1%", () => {
    const outcome: CompressOutcome = {
      ...targetOutcome,
      size: 994_000,
      target: { bytes: 995_000, reached: true, over: 0, attempts: 1, setting: "high" },
    };
    expect(savingPercent(outcome, 1_000_000)).toBe(0);
    expect(worthSaving(outcome, 1_000_000)).toBe(true);
  });

  it("doesn't offer a target copy that isn't smaller than the file", () => {
    const outcome: CompressOutcome = { ...targetOutcome, size: 1_000_000 };
    expect(worthSaving(outcome, 1_000_000)).toBe(false);
  });

  it("still needs 1% from a preset", () => {
    const preset: CompressOutcome = { mode: "preset", preset: "high", size: 994_000, images: 0 };
    expect(worthSaving(preset, 1_000_000)).toBe(false);
    expect(worthSaving({ ...preset, size: 980_000 }, 1_000_000)).toBe(true);
  });
});
