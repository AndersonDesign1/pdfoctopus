// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The "Dark pages" view setting: read light text on dark paper. It's display only (the file,
// saving, printing and exports never see it) and is remembered on this device, in localStorage
// when available (it may not be, e.g. in private windows).

import { useState } from "react";

export const DARK_PAGES_KEY = "pdfoctopus.dark-pages";

export function loadDarkPages(): boolean {
  try {
    return localStorage.getItem(DARK_PAGES_KEY) === "on";
  } catch {
    return false;
  }
}

export function saveDarkPages(on: boolean): void {
  try {
    if (on) {
      localStorage.setItem(DARK_PAGES_KEY, "on");
    } else {
      localStorage.removeItem(DARK_PAGES_KEY);
    }
  } catch {
    // Not remembered this time; the setting still applies.
  }
}

export function useDarkPages(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(loadDarkPages);
  return [
    on,
    (next) => {
      saveDarkPages(next);
      setOn(next);
    },
  ];
}
