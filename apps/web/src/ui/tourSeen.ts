// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Whether the first-run tour has been seen. Apart from the tour itself, so the app can check
// without loading the tour (and its styles) until it's needed.

const KEY = "pdfoctopus.tour";

/** Whether the tour has been seen (or can't be remembered, so it doesn't open every time). */
export function tourSeen(): boolean {
  if (seenThisSession) {
    return true;
  }
  try {
    return localStorage.getItem(KEY) === "done";
  } catch {
    return true;
  }
}

/** Seen in this session, for when storage can't remember it (full, or turned off). */
let seenThisSession = false;

export function markSeen() {
  seenThisSession = true;
  try {
    localStorage.setItem(KEY, "done");
  } catch {
    // Not remembered; it just won't open by itself again this session.
  }
}
