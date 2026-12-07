// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { formatKeys, tipBody } from "./Tips";

describe("formatKeys", () => {
  it("shows the first shortcut, the way each system writes it", () => {
    expect(formatKeys("Control+K Meta+K", false)).toBe("Ctrl+K");
    expect(formatKeys("Control+Shift+S", false)).toBe("Ctrl+Shift+S");
    expect(formatKeys("Control+K Meta+K", true)).toBe("⌘K");
    expect(formatKeys("Control+Shift+s", true)).toBe("⌘⇧S");
    expect(formatKeys("Control++", false)).toBe("Ctrl++");
    expect(formatKeys("Control+-", true)).toBe("⌘-");
  });

  it("is empty without a shortcut", () => {
    expect(formatKeys(null, false)).toBe("");
    expect(formatKeys("  ", false)).toBe("");
  });
});

describe("tipBody", () => {
  it("drops a shortcut in brackets, which the card shows on its own", () => {
    expect(tipBody("Zoom in", "Zoom in (Ctrl++)")).toBe("");
    expect(tipBody("Delete", "Delete (Delete key in the page list)")).toBe(
      "Delete (Delete key in the page list)",
    );
    expect(tipBody("Next match", "Next match (Enter)")).toBe("");
    expect(tipBody("Close details", "Close details (Escape)")).toBe("");
  });

  it("says nothing when the title only repeats the name", () => {
    expect(tipBody("Rotate left", "Rotate left")).toBe("");
    expect(tipBody("Sign", "Draw, type or upload your signature")).toBe(
      "Draw, type or upload your signature",
    );
  });
});
