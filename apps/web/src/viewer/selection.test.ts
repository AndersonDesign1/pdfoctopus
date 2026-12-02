// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  clampSelection,
  clickSelection,
  dropIndexAt,
  EMPTY_SELECTION,
  moveTarget,
  selectAll,
  selectRun,
  targetPages,
  thumbnailKey,
} from "./selection";

describe("clickSelection", () => {
  it("selects one page on a plain click", () => {
    const s = clickSelection({ pages: [1, 2], anchor: 1 }, 5);
    expect(s).toEqual({ pages: [5], anchor: 5 });
  });

  it("toggles with Ctrl/Cmd", () => {
    let s = clickSelection(EMPTY_SELECTION, 3, { toggle: true });
    s = clickSelection(s, 1, { toggle: true });
    expect(s.pages).toEqual([1, 3]);
    s = clickSelection(s, 3, { toggle: true });
    expect(s.pages).toEqual([1]);
  });

  it("selects a range with Shift, from the anchor either way", () => {
    const start = clickSelection(EMPTY_SELECTION, 4);
    expect(clickSelection(start, 7, { range: true }).pages).toEqual([4, 5, 6, 7]);
    expect(clickSelection(start, 2, { range: true }).pages).toEqual([2, 3, 4]);
    const kept = clickSelection({ pages: [0], anchor: 4 }, 5, { range: true, toggle: true });
    expect(kept.pages).toEqual([0, 4, 5]);
  });

  it("treats Shift without an anchor as a plain click", () => {
    expect(clickSelection(EMPTY_SELECTION, 2, { range: true }).pages).toEqual([2]);
  });
});

describe("helpers", () => {
  it("selects all, a run, and clamps after pages are removed", () => {
    expect(selectAll(3).pages).toEqual([0, 1, 2]);
    expect(selectRun(4, 2)).toEqual({ pages: [4, 5], anchor: 4 });
    expect(clampSelection({ pages: [1, 5, 6], anchor: 6 }, 6)).toEqual({
      pages: [1, 5],
      anchor: null,
    });
  });

  it("targets the selection, or the current page", () => {
    expect(targetPages(EMPTY_SELECTION, 3)).toEqual([3]);
    expect(targetPages({ pages: [0, 2], anchor: 0 }, 3)).toEqual([0, 2]);
  });
});

describe("moveTarget", () => {
  it("counts the drop position without the moved pages", () => {
    // Pages 1 and 4 of 0..5 dropped before page 4 → after 0, 2, 3.
    expect(moveTarget([4, 1], 4)).toBe(3);
    expect(moveTarget([3], 0)).toBe(0);
    expect(moveTarget([0], 4)).toBe(3);
  });

  it("returns null when the pages would stay where they are", () => {
    expect(moveTarget([2], 2)).toBeNull();
    expect(moveTarget([2], 3)).toBeNull();
    expect(moveTarget([1, 2], 1)).toBeNull();
    expect(moveTarget([1, 3], 2)).toBe(1);
  });
});

describe("dropIndexAt", () => {
  it("finds the gap under the pointer", () => {
    const tops = [0, 100, 200];
    const heights = [80, 80, 80];
    expect(dropIndexAt(10, tops, heights)).toBe(0);
    expect(dropIndexAt(50, tops, heights)).toBe(1);
    expect(dropIndexAt(239, tops, heights)).toBe(2);
    expect(dropIndexAt(250, tops, heights)).toBe(3);
  });
});

describe("thumbnailKey", () => {
  const key = (
    k: string,
    mods: { shift?: boolean; ctrl?: boolean; meta?: boolean; alt?: boolean } = {},
  ) => ({
    key: k,
    shiftKey: !!mods.shift,
    ctrlKey: !!mods.ctrl,
    metaKey: !!mods.meta,
    altKey: !!mods.alt,
  });
  const focus = (index: number, show = true) => ({ type: "focus", index, show });

  it("goes through the pages with the arrow keys, Home and End, and stops at the ends", () => {
    expect(thumbnailKey(key("ArrowDown"), 2, 10, [2])).toEqual(focus(3));
    expect(thumbnailKey(key("ArrowRight"), 2, 10, [2])).toEqual(focus(3));
    expect(thumbnailKey(key("ArrowUp"), 2, 10, [2])).toEqual(focus(1));
    expect(thumbnailKey(key("ArrowLeft"), 2, 10, [2])).toEqual(focus(1));
    expect(thumbnailKey(key("ArrowUp"), 0, 10, [0])).toEqual(focus(0));
    expect(thumbnailKey(key("ArrowDown"), 9, 10, [9])).toEqual(focus(9));
    expect(thumbnailKey(key("Home"), 5, 10, [5])).toEqual(focus(0));
    expect(thumbnailKey(key("End"), 5, 10, [5])).toEqual(focus(9));
  });

  it("only moves the focus with Ctrl, and selects a range with Shift", () => {
    expect(thumbnailKey(key("ArrowDown", { ctrl: true }), 2, 10, [2])).toEqual(focus(3, false));
    // Cmd on a Mac.
    expect(thumbnailKey(key("ArrowDown", { meta: true }), 2, 10, [2])).toEqual(focus(3, false));
    expect(thumbnailKey(key("ArrowDown", { shift: true, meta: true }), 2, 10, [2])).toEqual({
      type: "select",
      index: 3,
      modifiers: { toggle: true, range: true },
    });
    expect(thumbnailKey(key("ArrowDown", { shift: true }), 2, 10, [2])).toEqual({
      type: "select",
      index: 3,
      modifiers: { toggle: false, range: true },
    });
  });

  it("adds or removes a page with Space, and selects a range with Shift+Space", () => {
    expect(thumbnailKey(key(" "), 4, 10, [4])).toEqual({
      type: "select",
      index: 4,
      modifiers: { toggle: true, range: false },
    });
    expect(thumbnailKey(key(" ", { shift: true }), 4, 10, [4])).toEqual({
      type: "select",
      index: 4,
      modifiers: { toggle: false, range: true },
    });
    // Cmd+Shift+Space adds the range to the selection.
    expect(thumbnailKey(key(" ", { shift: true, meta: true }), 4, 10, [4])).toEqual({
      type: "select",
      index: 4,
      modifiers: { toggle: true, range: true },
    });
  });

  it("moves pages one place with Alt and the up and down arrows, focus and all", () => {
    expect(thumbnailKey(key("ArrowUp", { alt: true }), 3, 10, [3])).toEqual({
      type: "move",
      pages: [3],
      dropBefore: 2,
      focus: 2,
    });
    expect(thumbnailKey(key("ArrowDown", { alt: true }), 3, 10, [3])).toEqual({
      type: "move",
      pages: [3],
      dropBefore: 5,
      focus: 4,
    });
    // The selection moves together; the focused page keeps its place among them.
    expect(thumbnailKey(key("ArrowDown", { alt: true }), 4, 10, [4, 3, 5])).toEqual({
      type: "move",
      pages: [3, 4, 5],
      dropBefore: 7,
      focus: 5,
    });
    // Pages spread out are gathered just above the first of them.
    expect(thumbnailKey(key("ArrowUp", { alt: true }), 6, 10, [2, 6])).toEqual({
      type: "move",
      pages: [2, 6],
      dropBefore: 1,
      focus: 2,
    });
  });

  it("can't move pages past either end", () => {
    expect(thumbnailKey(key("ArrowUp", { alt: true }), 0, 10, [0, 1])).toBeNull();
    expect(thumbnailKey(key("ArrowDown", { alt: true }), 9, 10, [9])).toBeNull();
  });

  it("leaves other keys alone", () => {
    expect(thumbnailKey(key("Enter"), 1, 10, [1])).toBeNull();
    expect(thumbnailKey(key("Delete"), 1, 10, [1])).toBeNull();
    expect(thumbnailKey(key("a", { ctrl: true }), 1, 10, [1])).toBeNull();
    expect(thumbnailKey(key("ArrowLeft", { alt: true }), 1, 10, [1])).toBeNull();
    expect(thumbnailKey(key("ArrowUp", { alt: true, meta: true }), 1, 10, [1])).toBeNull();
  });
});
