// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Page selection in the thumbnail sidebar, and the maths for dragging pages to a new place.
// Pure functions, so they can be unit-tested. Pages are 0-based and selections are kept
// sorted and without duplicates.

export interface Selection {
  pages: number[];
  /** Where a Shift-click range starts from. */
  anchor: number | null;
}

export const EMPTY_SELECTION: Selection = { pages: [], anchor: null };

/**
 * Apply a click on a thumbnail. A plain click selects just that page; Ctrl/Cmd toggles it;
 * Shift selects the range from the anchor (added to the selection with Ctrl/Cmd too).
 */
export function clickSelection(
  current: Selection,
  index: number,
  { toggle = false, range = false }: { toggle?: boolean; range?: boolean } = {},
): Selection {
  if (range && current.anchor !== null) {
    const from = Math.min(current.anchor, index);
    const to = Math.max(current.anchor, index);
    const span = Array.from({ length: to - from + 1 }, (_, i) => from + i);
    return {
      pages: normalise(toggle ? [...current.pages, ...span] : span),
      anchor: current.anchor,
    };
  }
  if (toggle) {
    const has = current.pages.includes(index);
    return {
      pages: has ? current.pages.filter((p) => p !== index) : normalise([...current.pages, index]),
      anchor: index,
    };
  }
  return { pages: [index], anchor: index };
}

/** Select every page. */
export function selectAll(pageCount: number): Selection {
  return { pages: Array.from({ length: pageCount }, (_, i) => i), anchor: 0 };
}

/** Select a run of pages, e.g. the pages just inserted or moved. */
export function selectRun(start: number, count: number): Selection {
  return { pages: Array.from({ length: count }, (_, i) => start + i), anchor: start };
}

/** Drop pages that no longer exist after the document shrank. */
export function clampSelection(selection: Selection, pageCount: number): Selection {
  const pages = selection.pages.filter((p) => p < pageCount);
  const anchor =
    selection.anchor !== null && selection.anchor < pageCount ? selection.anchor : null;
  return { pages, anchor };
}

/** The pages a page tool acts on: the selection, or the current page when nothing is selected. */
export function targetPages(selection: Selection, currentPage: number): number[] {
  return selection.pages.length ? selection.pages : [currentPage];
}

/**
 * Turn a drop position into the engine's move target. `dropBefore` is the index of the page
 * the dragged pages were dropped in front of (pageCount for the very end). The engine wants
 * the position counted after the moved pages are taken out. Returns null for a drop that
 * would change nothing.
 */
export function moveTarget(pages: readonly number[], dropBefore: number): number | null {
  const sorted = normalise(pages);
  const to = dropBefore - sorted.filter((p) => p < dropBefore).length;
  return sorted.every((p, i) => p === to + i) ? null : to;
}

/**
 * Which gap a pointer is over while dragging: before page i (0..pageCount). `tops` and
 * `heights` are the thumbnails' positions; the pointer counts as before a page while it's in
 * that page's top half.
 */
export function dropIndexAt(
  y: number,
  tops: readonly number[],
  heights: readonly number[],
): number {
  // Binary search for the first page whose middle is below y (it runs on every dragover).
  let lo = 0;
  let hi = tops.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((tops[mid] as number) + (heights[mid] as number) / 2 > y) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  return lo;
}

/** What a key pressed on a thumbnail does. */
export type ThumbnailAction =
  /** Move the keyboard focus to another thumbnail, and show its page unless `show` is false. */
  | { type: "focus"; index: number; show: boolean }
  /** Change the selection as a click with these modifier keys would, and focus that page. */
  | { type: "select"; index: number; modifiers: { toggle: boolean; range: boolean } }
  /** Move pages (like dropping them in front of `dropBefore`); the focus follows to `focus`. */
  | { type: "move"; pages: readonly number[]; dropBefore: number; focus: number };

interface KeyPress {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

/**
 * The page list from the keyboard. Arrow keys (and Home, End) go through the pages, showing
 * each one; with Ctrl/Cmd they only move the focus. Shift with them selects a range. Space
 * adds the page to the selection or takes it out (Shift+Space: a range). Alt with the up and
 * down arrows moves `moving` (the selection, when the focused page is in it) past one page:
 * Alt+Up puts them all, in order, just before the page above the first of them, and Alt+Down
 * just after the page below the last of them. Pages spread out are gathered together there,
 * so those further from that end move more than one place.
 * Enter is the button's own click. Null for keys that aren't the page list's.
 */
export function thumbnailKey(
  e: KeyPress,
  index: number,
  pageCount: number,
  moving: readonly number[],
): ThumbnailAction | null {
  const mod = e.ctrlKey || e.metaKey;
  if (e.altKey) {
    if (mod || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) {
      return null;
    }
    const pages = normalise(moving);
    if (!pages.length) {
      return null;
    }
    const dropBefore =
      e.key === "ArrowUp" ? (pages[0] as number) - 1 : (pages.at(-1) as number) + 2;
    if (dropBefore < 0 || dropBefore > pageCount) {
      return null;
    }
    const to = moveTarget(pages, dropBefore);
    if (to === null) {
      return null;
    }
    const at = pages.indexOf(index);
    return { type: "move", pages, dropBefore, focus: to + Math.max(0, at) };
  }
  if (e.key === " ") {
    return { type: "select", index, modifiers: { toggle: !e.shiftKey || mod, range: e.shiftKey } };
  }
  let next: number;
  switch (e.key) {
    case "ArrowDown":
    case "ArrowRight":
      next = index + 1;
      break;
    case "ArrowUp":
    case "ArrowLeft":
      next = index - 1;
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = pageCount - 1;
      break;
    default:
      return null;
  }
  next = Math.min(Math.max(0, next), pageCount - 1);
  if (e.shiftKey) {
    return { type: "select", index: next, modifiers: { toggle: mod, range: true } };
  }
  return { type: "focus", index: next, show: !mod };
}

function normalise(pages: readonly number[]): number[] {
  return [...new Set(pages)].sort((a, b) => a - b);
}
