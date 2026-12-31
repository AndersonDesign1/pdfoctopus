// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Several documents can be open in tabs, and those behind the front one stay in the page,
// hidden, with whatever is half done in them. So an id, or a group of radio buttons, needs a name
// of its own in each tab, and looking for something by class has to look in the front tab.

import { createContext, useCallback, useContext } from "react";

/** The number of the tab a component is in, from 1. */
export const TabNumber = createContext(1);

/** Makes names unique to this tab: "pdfo-main" in the first one, "pdfo-main-2" in the second. */
export function useTabName(): (name: string) => string {
  const number = useContext(TabNumber);
  return useCallback((name) => (number === 1 ? name : `${name}-${number}`), [number]);
}

/** Find something in the tab in front. */
export function findInTab<E extends HTMLElement = HTMLElement>(selector: string): E | null {
  const front = document.querySelector(".tab-panel:not([hidden])") ?? document;
  return front.querySelector<E>(selector);
}

/** Put the focus on the document or, without one, on the start screen. */
export function focusDocument(): void {
  (findInTab(".pdfo-scroller") ?? findInTab("main"))?.focus({ preventScroll: true });
}

/** Whether a dialog is open: it has the user's attention, and its own keys. */
export function dialogOpen(): boolean {
  return document.querySelector("dialog[open]") !== null;
}
