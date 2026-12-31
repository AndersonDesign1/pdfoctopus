// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Tabs that work like the ARIA tabs pattern: one Tab stop for the whole row, the arrow keys
// (and Home, End) move between tabs and show each one straight away.

import type { KeyboardEvent } from "react";
import { useRef } from "react";

/**
 * The tab a key moves to from tab `index` of `count`, or null for other keys. With Alt, Ctrl or
 * Cmd the arrows are the browser's (back, forward) or the app's, not the tabs'.
 */
export function tabKey(
  e: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean },
  index: number,
  count: number,
): number | null {
  if (e.altKey || e.ctrlKey || e.metaKey) {
    return null;
  }
  switch (e.key) {
    case "ArrowRight":
    case "ArrowDown":
      return (index + 1) % count;
    case "ArrowLeft":
    case "ArrowUp":
      return (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

/** The id of tab `tab` in a TabList with `idBase`, for its panel's aria-labelledby. */
export function tabId(idBase: string, tab: string): string {
  return `${idBase}-${tab}`;
}

export function TabList<T extends string>({
  label,
  tabs,
  selected,
  onSelect,
  idBase,
  panelId,
  disabled = false,
}: {
  label: string;
  tabs: readonly (readonly [T, string])[];
  selected: T;
  onSelect(tab: T): void;
  /** Each tab's id is `${idBase}-${tab}` (see tabId). */
  idBase: string;
  /** The panel the tabs control. */
  panelId: string;
  disabled?: boolean;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = tabKey(e, index, tabs.length);
    const tab = next === null ? undefined : tabs[next];
    if (!tab) {
      return;
    }
    e.preventDefault();
    onSelect(tab[0]);
    listRef.current?.querySelector<HTMLElement>(`#${CSS.escape(tabId(idBase, tab[0]))}`)?.focus();
  }
  return (
    <div ref={listRef} className="pdfo-tabs" role="tablist" aria-label={label}>
      {tabs.map(([id, text], index) => (
        <button
          key={id}
          type="button"
          role="tab"
          id={tabId(idBase, id)}
          aria-selected={selected === id}
          aria-controls={panelId}
          tabIndex={selected === id ? 0 : -1}
          className="pdfo-tab"
          disabled={disabled}
          onClick={() => onSelect(id)}
          onKeyDown={(e) => onKeyDown(e, index)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
