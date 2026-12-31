// SPDX-License-Identifier: AGPL-3.0-or-later
//
// New versions of the app: on the web, one that has been downloaded and waits for a reload
// (serviceWorker.ts); on the desktop, one to download and install (desktopUpdate.ts).

import { useEffect, useRef, useState } from "react";
import type { UpdateState, WorkInProgress } from "../desktopUpdate";
import {
  savedUpdateChecks,
  tauriUpdater,
  UpdateController,
  updateMessage,
  whyNotNow,
} from "../desktopUpdate";
import { onUpdateReady, reloadToUpdate } from "../serviceWorker";

/** Set in a browser tab that has been reloaded to update. */
const RELOADED_KEY = "pdfoctopus.reloaded-to-update";

function reloadedBefore(): boolean {
  try {
    return sessionStorage.getItem(RELOADED_KEY) !== null;
  } catch {
    return false;
  }
}

/**
 * `work` says what reloading or restarting would lose now; `say` tells the user why an update
 * has to wait.
 */
export function useUpdates(work: () => WorkInProgress, say: (text: string) => void) {
  // Web: a new version waits. It's only mentioned: the page is never reloaded for the user.
  const [ready, setReady] = useState(false);
  useEffect(() => onUpdateReady(() => setReady(true)), []);
  // "Not now": it takes over by itself once every tab of the app has been closed.
  const [later, setLater] = useState(false);
  const [reloaded] = useState(reloadedBefore);

  // Desktop: nothing is looked for until the user agrees, and nothing is downloaded until they
  // click "Download and install".
  const [desktop, setDesktop] = useState<UpdateState>({ kind: "idle" });
  const [available, setAvailable] = useState(false);
  const [checkAtStart, setCheckAtStart] = useState(() => savedUpdateChecks() === "on");
  const updater = useRef<UpdateController | null>(null);
  useEffect(() => {
    if (updater.current) {
      return;
    }
    // `start` reports a change as soon as it knows this build can update, before the check
    // at start (which can take a while), so the footer's settings show straight away.
    const controller: UpdateController = new UpdateController(tauriUpdater, (state) => {
      setDesktop(state);
      setAvailable(controller.available);
    });
    updater.current = controller;
    controller.start().catch(() => {});
  }, []);

  function reload() {
    // Reloading drops the open documents and whatever is half done. The new version may also
    // take over at once, so this can't wait for the browser's "Leave the page?" question,
    // which the user could answer with Cancel.
    const blocked = whyNotNow(work(), "reload");
    if (blocked) {
      say(blocked);
    } else {
      try {
        sessionStorage.setItem(RELOADED_KEY, "yes");
      } catch {
        // Then it's offered as if for the first time.
      }
      void reloadToUpdate();
    }
  }

  async function install() {
    // The update downloads while the app is in use, so it asks again just before the
    // installer starts (which closes the app).
    const blocked = await updater.current?.install(work);
    if (blocked) {
      say(blocked);
    }
  }

  return {
    /** Web: a new version has been downloaded, and hasn't been put off. */
    ready: ready && !later,
    reload,
    reloadLater: () => setLater(true),
    /** Reloading was tried in this tab: other open tabs can keep the old version going. */
    reloaded,
    desktop,
    /** This build can update itself. */
    available,
    checkAtStart,
    chooseChecks(on: boolean) {
      setCheckAtStart(on);
      void updater.current?.choose(on);
    },
    install,
    dismiss: () => void updater.current?.dismiss(),
    checkNow: () => void updater.current?.checkNow(),
  };
}

export type Updates = ReturnType<typeof useUpdates>;

/** Whether there's anything to say about an update. */
export function updateShowing(updates: Updates): boolean {
  return updates.ready || updateMessage(updates.desktop) !== "";
}
