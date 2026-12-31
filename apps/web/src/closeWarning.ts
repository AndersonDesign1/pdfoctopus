// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Asking before unsaved changes are lost by closing. Browsers do it themselves ("Leave site?",
// beforeunload); a desktop window closes without asking the page, so there the app asks.

import { isTauri } from "@tauri-apps/api/core";
import { askUser } from "./askUser";

const QUESTION = "You have unsaved changes.\n\nClose PDFoctopus anyway? Your changes will be lost.";

/**
 * Ask before the tab or window closes, until the returned function is called. `onCantAsk` is
 * called when the desktop app couldn't ask and so stayed open.
 */
export function warnBeforeClosing(onCantAsk: () => void): () => void {
  const warn = (e: BeforeUnloadEvent) => {
    e.preventDefault();
  };
  window.addEventListener("beforeunload", warn);
  let stopped = false;
  let unlisten: (() => void) | undefined;
  if (isTauri()) {
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) =>
        getCurrentWindow().onCloseRequested(async (event) => {
          // Saved a moment ago, while this was being taken down: nothing to ask. If the question
          // can't be shown, the window stays open: text still being typed isn't in the
          // recovery copy. Once the changes are saved it closes without asking.
          if (!stopped && !(await askUser(QUESTION, onCantAsk))) {
            event.preventDefault();
          }
        }),
      )
      .then((stop) => {
        if (stopped) {
          stop();
        } else {
          unlisten = stop;
        }
      })
      .catch((err) => console.error("Closing won't ask about unsaved changes", err));
  }
  return () => {
    stopped = true;
    window.removeEventListener("beforeunload", warn);
    unlisten?.();
  };
}
