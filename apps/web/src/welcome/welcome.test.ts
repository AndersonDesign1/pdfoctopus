// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { NEWS } from "./news";
import { Welcome } from "./welcome";

function storage(saved: Record<string, string> = {}) {
  const items = new Map(Object.entries(saved));
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}

describe("what the start screen may open with", () => {
  it("asks new users about recent files, and has no news for them", () => {
    const store = storage();
    expect(new Welcome(store, () => false).state).toEqual({ news: "seen", offerRecent: true });
    // Nor at the next start, when they have used it: what's there now was there from the start.
    expect(new Welcome(store, () => true).state.news).toBe("seen");
  });

  it("tells those who used an older version what's new, once", () => {
    const store = storage();
    const welcome = new Welcome(store, () => true);
    expect(welcome.state.news).toBe("due");
    welcome.newsSeen();
    // The news has a switch for recent files, so they aren't asked about as well.
    const seen = { news: "seen", offerRecent: false };
    expect(welcome.state).toEqual(seen);
    expect(new Welcome(store, () => true).state).toEqual(seen);
  });

  it("has news again after the next version with some", () => {
    const store = storage({ "pdfoctopus.whats-new": `not ${NEWS}` });
    expect(new Welcome(store, () => false).state.news).toBe("due");
  });

  it("asks about recent files once, whatever the answer", () => {
    const store = storage();
    new Welcome(store, () => false).recentAnswered();
    expect(new Welcome(store, () => false).state.offerRecent).toBe(false);
  });

  it("shows nothing by itself where it couldn't remember that it did", () => {
    const quiet = { news: "seen", offerRecent: false };
    expect(new Welcome(null, () => true).state).toEqual(quiet);
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {},
    };
    const welcome = new Welcome(blocked, () => true);
    expect(welcome.state).toEqual(quiet);
    welcome.showNews();
    expect(welcome.state.news).toBe("asked");
  });
});
