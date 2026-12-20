// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  noPatternMatchesMessage,
  patternMarkedMessage,
  redactionAppliedMessage,
  skippedPagesNote,
} from "./redactionMessages";

describe("skipped pages", () => {
  it("says nothing when every page was searched", () => {
    expect(skippedPagesNote([])).toBe("");
  });

  it("counts from page 1 and lists them", () => {
    expect(skippedPagesNote([2])).toBe("1 page could not be searched: 3.");
    expect(skippedPagesNote([0, 4])).toBe("2 pages could not be searched: 1, 5.");
  });

  it("keeps a long list short", () => {
    const many = Array.from({ length: 20 }, (_, i) => i);
    expect(skippedPagesNote(many)).toBe(
      "20 pages could not be searched: 1, 2, 3, 4, 5, 6, 7, 8 and 12 more.",
    );
  });

  it("doesn't say 'No … found' without the warning when pages were skipped", () => {
    expect(noPatternMatchesMessage("email addresses", [])).toBe(
      "No email addresses found in the text of this PDF.",
    );
    expect(noPatternMatchesMessage("email addresses", [1])).toBe(
      "No email addresses found in the text of this PDF. 1 page could not be searched: 2.",
    );
  });

  it("warns after marking hits from the pages that could be searched", () => {
    expect(patternMarkedMessage(2, "dates", [3])).toContain("1 page could not be searched: 4.");
    expect(patternMarkedMessage(1, "dates", [])).not.toContain("could not be searched");
  });
});

describe("the message after Apply", () => {
  it("says what was checked and doesn't claim more", () => {
    const text = redactionAppliedMessage("2 pages", 0);
    expect(text).toContain("Checked: no text, image pixels or comments remain under the marks.");
    expect(text).not.toMatch(/nothing is left/i);
    expect(text).not.toMatch(/drawing/i);
  });

  it("mentions deleted annotations", () => {
    expect(redactionAppliedMessage("1 page", 1)).toContain("deleted 1 annotation under");
    expect(redactionAppliedMessage("1 page", 3)).toContain("deleted 3 annotations under");
  });
});
