// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The two pop-ups the start screen may open with, once each: what's new after an update, and, for
// the web app, whether to keep a list of recent files. What was seen is remembered on this device.

import { Observable } from "../session/observable";
import { tourSeen } from "../ui/tourSeen";
import { NEWS } from "./news";

const NEWS_KEY = "pdfoctopus.whats-new";
const RECENT_KEY = "pdfoctopus.recent-offer";

type Store = Pick<Storage, "getItem" | "setItem">;

function browserStorage(): Store | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export interface WelcomeState {
  /** "due" waits for a quiet moment; "asked" shows at once, as the user wants to see it. */
  news: "seen" | "due" | "asked";
  /** Whether to keep recent files hasn't been asked yet. */
  offerRecent: boolean;
}

export class Welcome extends Observable<WelcomeState> {
  /** `usedBefore`: someone who has never used the app has no old version to compare with. */
  constructor(
    private readonly store: Store | null = browserStorage(),
    usedBefore: () => boolean = tourSeen,
  ) {
    super({ news: "seen", offerRecent: false });
    if (!this.remembers()) {
      return; // It would ask again at every start.
    }
    const seen = store?.getItem(NEWS_KEY);
    if (seen !== NEWS && (seen || usedBefore())) {
      this.set({ news: "due" });
    } else {
      this.remember(NEWS_KEY, NEWS);
    }
    this.set({ offerRecent: !store?.getItem(RECENT_KEY) });
  }

  private remembers(): boolean {
    try {
      this.store?.getItem(NEWS_KEY);
      return this.store !== null;
    } catch {
      return false;
    }
  }

  private remember(key: string, value: string): void {
    try {
      this.store?.setItem(key, value);
    } catch {
      // Not remembered: it may show again at the next start, but not before.
    }
  }

  showNews(): void {
    this.set({ news: "asked" });
  }

  /** Closed. It has a switch for recent files where they can be kept, so don't ask that again. */
  newsSeen(): void {
    this.remember(NEWS_KEY, NEWS);
    this.set({ news: "seen" });
    this.recentAnswered();
  }

  recentAnswered(): void {
    this.remember(RECENT_KEY, "answered");
    this.set({ offerRecent: false });
  }

  /** Its code didn't load: not now, but at the next start. */
  notNow(): void {
    this.set({ news: "seen", offerRecent: false });
  }
}
