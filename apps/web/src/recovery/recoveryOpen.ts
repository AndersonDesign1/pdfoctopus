// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Opens the recovery store for this tab. Loaded on first use, not with the app.

import { openRecoveryBackends } from "./recoveryBackends";
import type { RecoveryStore } from "./recoveryStore";
import { combineStores, createRecoveryStore } from "./recoveryStore";
import { openTabs } from "./recoveryTab";

/** The store over every place a copy may be kept, or null where there is none. */
export async function openRecoveryStore(): Promise<RecoveryStore | null> {
  const backends = await openRecoveryBackends();
  if (backends.length === 0) {
    return null;
  }
  return combineStores(
    backends.map((backend) => createRecoveryStore({ backend, liveOwners: openTabs })),
  );
}
