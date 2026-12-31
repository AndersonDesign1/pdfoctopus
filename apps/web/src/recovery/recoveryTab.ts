// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Tells this browser tab's recovery snapshots from another tab's. A snapshot whose tab is
// still open is that tab's live work, not something lost, so it isn't offered as recovered.
// A tab holds a Web Lock for as long as it lives; the lock goes when the tab does, however it
// ends (closed, crashed, killed).

/** This tab's name, written into each snapshot it takes. */
export const tabId: string =
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : String(Math.random()).slice(2);

const lockName = (owner: string) => `pdfoctopus-tab-${owner}`;

/** Start holding this tab's lock. A browser without Web Locks just can't tell tabs apart. */
export function holdTabLock(): void {
  if (typeof navigator === "undefined" || !navigator.locks) {
    return;
  }
  // Never resolves, so the lock is held until the tab goes.
  void navigator.locks.request(lockName(tabId), () => new Promise<never>(() => {}));
}

/**
 * The tabs that are open right now, this one included. Throws when the browser can't say, so
 * nothing is offered, discarded or evicted on a guess. Where there are no Web Locks, only this
 * tab is known (such a browser can't tell tabs apart).
 */
export async function openTabs(): Promise<Set<string>> {
  const open = new Set<string>([tabId]);
  if (typeof navigator === "undefined" || !navigator.locks) {
    return open;
  }
  const { held } = await navigator.locks.query();
  const prefix = "pdfoctopus-tab-";
  for (const lock of held ?? []) {
    if (lock.name?.startsWith(prefix)) {
      open.add(lock.name.slice(prefix.length));
    }
  }
  return open;
}
