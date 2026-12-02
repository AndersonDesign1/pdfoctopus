// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { tabId, tabKey } from "./Tabs";

describe("tabKey", () => {
  it("moves to the next or previous tab, round the ends", () => {
    expect(tabKey("ArrowRight", 0, 3)).toBe(1);
    expect(tabKey("ArrowDown", 1, 3)).toBe(2);
    expect(tabKey("ArrowRight", 2, 3)).toBe(0);
    expect(tabKey("ArrowLeft", 1, 3)).toBe(0);
    expect(tabKey("ArrowUp", 0, 3)).toBe(2);
  });

  it("goes to the first and last tabs with Home and End", () => {
    expect(tabKey("Home", 2, 3)).toBe(0);
    expect(tabKey("End", 0, 3)).toBe(2);
  });

  it("leaves other keys alone", () => {
    expect(tabKey("Enter", 0, 3)).toBeNull();
    expect(tabKey(" ", 0, 3)).toBeNull();
    expect(tabKey("Tab", 0, 3)).toBeNull();
  });
});

describe("tabId", () => {
  it("joins the base and the tab", () => {
    expect(tabId("r1", "draw")).toBe("r1-draw");
  });
});
