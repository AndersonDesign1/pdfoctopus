// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { toastTime } from "./toastTime";

describe("toastTime", () => {
  it("keeps errors and ongoing work until something replaces them", () => {
    expect(toastTime({ text: "Could not open a.pdf", alert: true })).toBeNull();
    expect(toastTime({ text: "Saving…", alert: false })).toBeNull();
  });

  it("gives longer messages more time, up to a limit", () => {
    const short = toastTime({ text: "Moved 1 page.", alert: false }) ?? 0;
    const long = toastTime({ text: "word ".repeat(25), alert: false }) ?? 0;
    expect(short).toBeGreaterThanOrEqual(5_000);
    expect(long).toBeGreaterThan(short);
    expect(toastTime({ text: "word ".repeat(500), alert: false })).toBe(20_000);
  });
});
