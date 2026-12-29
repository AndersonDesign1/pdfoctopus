// SPDX-License-Identifier: AGPL-3.0-or-later
//
// In the desktop app on Windows, the page can be left without the keyboard after the system's
// file picker closes: the window is in front and a field looks focused, but typing does nothing
// until something is clicked. A browser gives the focus back by itself.

import { isTauri } from "@tauri-apps/api/core";

/** Give the page the keyboard back, in the desktop app, when it doesn't have it. */
export async function takeKeyboard(): Promise<void> {
  if (!isTauri() || document.hasFocus()) return;
  try {
    const { getCurrentWebview } = await import("@tauri-apps/api/webview");
    await getCurrentWebview().setFocus();
  } catch (err) {
    // A click still works, as before.
    console.error("The page couldn't take the keyboard focus", err);
  }
}
