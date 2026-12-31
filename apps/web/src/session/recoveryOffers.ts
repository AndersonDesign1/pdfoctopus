// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The recovered work the app offers back (recovery/): what was left unsaved by a browser tab or
// an app that is gone, or by a document whose engine stopped. One list for the whole app,
// whatever documents are open.

import type { RecoveryRecord, RecoveryStore } from "../recovery/recoveryStore";
import { tabId } from "../recovery/recoveryTab";
import { Observable } from "./observable";

export interface RecoveryOffersState {
  /** What's offered; the first is shown. */
  records: RecoveryRecord[];
  /** True once the first look for kept copies has finished (for the tests to wait on). */
  checked: boolean;
}

export class RecoveryOffers extends Observable<RecoveryOffersState> {
  private opened: Promise<RecoveryStore | null> | null = null;
  /**
   * The keys of documents that went while this app runs on (their engine stopped). The store
   * doesn't offer their copies, as it takes everything this browser tab owns for live work.
   */
  private readonly lost = new Set<string>();

  constructor(
    // Loaded on first use, rather than with the app: it isn't needed to show a page.
    private readonly open: () => Promise<RecoveryStore | null> = () =>
      import("../recovery/recoveryOpen").then((m) => m.openRecoveryStore()),
  ) {
    super({ records: [], checked: false });
  }

  /** The place copies are kept, opened on first use; null where there isn't one. */
  store(): Promise<RecoveryStore | null> {
    this.opened ??= this.open().catch(() => null);
    return this.opened;
  }

  /** Whether the copy with this key waits to be restored or discarded here. */
  isLost(key: string): boolean {
    return this.lost.has(key);
  }

  /** This app's own copies of documents that went, newest first. */
  private async lostCopies(store: RecoveryStore): Promise<RecoveryRecord[]> {
    if (this.lost.size === 0) {
      return [];
    }
    return (await store.list()).filter((r) => r.owner === tabId && this.lost.has(r.key));
  }

  /** Read again which copies should be offered. */
  async refresh(): Promise<void> {
    try {
      const store = await this.store();
      if (store) {
        this.set({ records: [...(await this.lostCopies(store)), ...(await store.offers())] });
      }
    } catch {
      // Nothing can be read: nothing to offer.
    }
    this.set({ checked: true });
  }

  /** The document with this key went, unsaved: offer its copy, if there is one. */
  offerLost(key: string | undefined): Promise<void> {
    if (key) {
      this.lost.add(key);
    }
    return this.refresh();
  }

  /** Offer this one first. */
  private offer(record: RecoveryRecord): void {
    this.set({ records: [record, ...this.state.records.filter((r) => r.key !== record.key)] });
  }

  /** Did an earlier session leave unsaved work on this document? The newest, if several did. */
  async offerFor(key: string): Promise<void> {
    try {
      const store = await this.store();
      if (store) {
        const lost = (await this.lostCopies(store)).find((r) => r.key === key);
        const kept = lost ?? (await store.offers(key))[0];
        if (kept) {
          this.offer(kept);
        }
      }
    } catch {
      // As above.
    }
  }

  /** Stop offering the copies that match: they were restored, or no longer exist. */
  withdraw(match: (record: RecoveryRecord) => boolean): void {
    for (const record of this.state.records.filter(match)) {
      this.lost.delete(record.key);
    }
    this.set({ records: this.state.records.filter((r) => !match(r)) });
  }

  /** Delete a copy the user doesn't want. Returns what to tell them. */
  async discard(record: RecoveryRecord): Promise<string> {
    const store = await this.store();
    let gone: boolean;
    if (record.owner === tabId && this.lost.has(record.key)) {
      gone = (await store?.remove(record.key, tabId).catch(() => false)) ?? false;
    } else {
      gone = (await store?.discard(record).catch(() => "changed")) === "discarded";
    }
    if (gone) {
      this.lost.delete(record.key);
    }
    // Whatever happened, show what is there now.
    await this.refresh();
    return gone
      ? `Discarded the recovered changes to ${record.fileName}.`
      : "Those changes were changed or are open in another tab, so nothing was discarded.";
  }
}
