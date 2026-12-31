// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Noticing when someone seems stuck, so a small "Need a hand?" card can offer the next step.
// Apart from the card itself, so the app can watch without loading the card's code and
// styles until they're needed.
//
// Stuck means: a document is open, nothing has changed in it for a while, and they keep
// clicking (looking for something) or have been moving around without getting anywhere. The
// card shows at most once a session, and "Don't show this again" turns it off for good.

import { useEffect, useRef, useState } from "react";

const OFF_KEY = "pdfoctopus.stuck-help";
/** No change for this long, with a few clicks in that time, counts as stuck. */
export const QUIET_MS = 45_000;
export const CLICKS = 4;
/** Or no change for this long while they're still using the app at all. */
export const LONG_QUIET_MS = 120_000;

let shownThisSession = false;

/** Whether the card is turned off ("Don't show this again", or storage that can't say). */
export function stuckHelpOff(): boolean {
  try {
    return localStorage.getItem(OFF_KEY) === "off";
  } catch {
    return true;
  }
}

export function turnStuckHelpOff(): void {
  try {
    localStorage.setItem(OFF_KEY, "off");
  } catch {
    // Not remembered; it still shows at most once a session.
  }
}

/** Whether the signals add up to stuck: quiet for long enough, and still trying. */
export function looksStuck(quietMs: number, clicks: number, active: boolean): boolean {
  return (quietMs >= QUIET_MS && clicks >= CLICKS) || (quietMs >= LONG_QUIET_MS && active);
}

/**
 * Watch for someone stuck while `watching` (a document open, nothing else on screen). Any
 * change to `progress` (an edit, a new job or tool) starts the quiet time again.
 */
export function useStuck(watching: boolean, progress: unknown): [boolean, () => void] {
  const [stuck, setStuck] = useState(false);
  const since = useRef(Date.now());
  const clicks = useRef(0);
  const active = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: progress, or starting to watch, restarts the quiet time.
  useEffect(() => {
    since.current = Date.now();
    clicks.current = 0;
    active.current = false;
  }, [progress, watching]);

  useEffect(() => {
    if (!watching || stuck || shownThisSession || stuckHelpOff()) {
      return;
    }
    const onClick = () => {
      clicks.current++;
      active.current = true;
    };
    const onMove = () => {
      active.current = true;
    };
    const timer = window.setInterval(() => {
      // Not while a dialog, a menu, the Details panel or the tour is up: those are being used,
      // and the quiet time starts again once they close.
      if (
        document.querySelector(
          "dialog[open], [role='dialog'], .menu-list, .pdfo-details, .pdfo-tour",
        )
      ) {
        since.current = Date.now();
        clicks.current = 0;
        active.current = false;
        return;
      }
      if (looksStuck(Date.now() - since.current, clicks.current, active.current)) {
        shownThisSession = true;
        setStuck(true);
      }
    }, 5000);
    document.addEventListener("pointerdown", onClick, true);
    document.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("keydown", onMove, true);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("pointerdown", onClick, true);
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("keydown", onMove, true);
    };
  }, [watching, stuck]);

  // Hidden again while not watching (another document, the tour, the palette).
  return [stuck && watching, () => setStuck(false)];
}
