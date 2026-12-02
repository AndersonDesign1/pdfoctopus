// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { tabId, tabKey } from "./Tabs";

const key = (k: string, mods: { alt?: boolean; ctrl?: boolean; meta?: boolean } = {}) => ({
  key: k,
  altKey: !!mods.alt,
  ctrlKey: !!mods.ctrl,
  metaKey: !!mods.meta,
});

describe("tabKey", () => {
  it("moves to the next or previous tab, round the ends", () => {
    expect(tabKey(key("ArrowRight"), 0, 3)).toBe(1);
    expect(tabKey(key("ArrowDown"), 1, 3)).toBe(2);
    expect(tabKey(key("ArrowRight"), 2, 3)).toBe(0);
    expect(tabKey(key("ArrowLeft"), 1, 3)).toBe(0);
    expect(tabKey(key("ArrowUp"), 0, 3)).toBe(2);
  });

  it("goes to the first and last tabs with Home and End", () => {
    expect(tabKey(key("Home"), 2, 3)).toBe(0);
    expect(tabKey(key("End"), 0, 3)).toBe(2);
  });

  it("leaves other keys alone", () => {
    expect(tabKey(key("Enter"), 0, 3)).toBeNull();
    expect(tabKey(key(" "), 0, 3)).toBeNull();
    expect(tabKey(key("Tab"), 0, 3)).toBeNull();
  });

  it("leaves arrows with Alt, Ctrl or Cmd to the browser and the app", () => {
    expect(tabKey(key("ArrowLeft", { alt: true }), 1, 3)).toBeNull();
    expect(tabKey(key("ArrowRight", { ctrl: true }), 1, 3)).toBeNull();
    expect(tabKey(key("ArrowRight", { meta: true }), 1, 3)).toBeNull();
    expect(tabKey(key("Home", { meta: true }), 1, 3)).toBeNull();
  });
});

describe("tabId", () => {
  it("joins the base and the tab", () => {
    expect(tabId("r1", "draw")).toBe("r1-draw");
  });
});
