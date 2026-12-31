// SPDX-License-Identifier: AGPL-3.0-or-later

import { useSyncExternalStore } from "react";
import { isOffline } from "../offline";

function subscribe(changed: () => void): () => void {
  window.addEventListener("online", changed);
  window.addEventListener("offline", changed);
  return () => {
    window.removeEventListener("online", changed);
    window.removeEventListener("offline", changed);
  };
}

/**
 * Whether the device is offline, kept up to date: a load that failed for that reason is
 * explained as such, even when the browser notices the connection is gone a moment later.
 */
export function useOffline(): boolean {
  return useSyncExternalStore(subscribe, isOffline);
}
