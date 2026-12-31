// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The recovered work the app offers back (recovery/): what was left unsaved by a browser tab or
// an app that is gone. One list for the whole app, whatever documents are open.

import type { RecoveryRecord, RecoveryStore } from "../recovery/recoveryStore";
import { Observable } from "./observable";

export interface RecoveryOffersState {
  /** What's offered; the first is shown. */
  records: RecoveryRecord[];
  /** True once the first look for kept copies has finished (for the tests to wait on). */
  checked: boolean;
}

export class RecoveryOffers extends Observable<RecoveryOffersState> {
  private opened: Promise<RecoveryStore | null> | null = null;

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

  /** Read again which copies should be offered (those of browser tabs that are gone). */
  async refresh(): Promise<void> {
    try {
      const store = await this.store();
      if (store) {
        this.set({ records: await store.offers() });
      }
    } catch {
      // Nothing can be read: nothing to offer.
    }
    this.set({ checked: true });
  }

  /** Offer this one first. */
  offer(record: RecoveryRecord): void {
    this.set({ records: [record, ...this.state.records.filter((r) => r.key !== record.key)] });
  }

  /** Did an earlier session leave unsaved work on this document? The newest, if several did. */
  async offerFor(key: string): Promise<void> {
    try {
      const [kept] = (await (await this.store())?.offers(key)) ?? [];
      if (kept) {
        this.offer(kept);
      }
    } catch {
      // As above.
    }
  }

  /** Stop offering the copies that match: they were restored, or no longer exist. */
  withdraw(match: (record: RecoveryRecord) => boolean): void {
    this.set({ records: this.state.records.filter((r) => !match(r)) });
  }

  /** Delete a copy the user doesn't want. Returns what to tell them. */
  async discard(record: RecoveryRecord): Promise<string> {
    const result = await (await this.store())?.discard(record).catch(() => "changed");
    // Whatever happened, show what is there now.
    await this.refresh();
    return result === "discarded"
      ? `Discarded the recovered changes to ${record.fileName}.`
      : "Those changes were changed or are open in another tab, so nothing was discarded.";
  }
}
