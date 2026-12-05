// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { engineLoadMessage, isOffline, loadPart } from "./offline";

describe("isOffline", () => {
  it("is true only when the browser says it has no connection", () => {
    expect(isOffline({ onLine: false })).toBe(true);
    expect(isOffline({ onLine: true })).toBe(false);
    expect(isOffline(undefined)).toBe(false);
  });
});

describe("engineLoadMessage", () => {
  it("says when the engine failed because the device is offline", () => {
    expect(engineLoadMessage(true)).toMatch(/^You're offline/);
    expect(engineLoadMessage(false)).toMatch(/Check your connection/);
  });
});

describe("loadPart", () => {
  it("passes a loaded part through", async () => {
    expect(await loadPart("The tools", async () => 42)).toBe(42);
  });

  it("explains a failed load, offline and online, keeping the cause", async () => {
    const failure = new TypeError("Failed to fetch dynamically imported module");
    const fail = async () => {
      throw failure;
    };
    const offline = loadPart("The signing tools", fail, () => true);
    await expect(offline).rejects.toThrow(
      "The signing tools couldn't be loaded: you're offline, and they haven't been saved",
    );
    const online = await loadPart("The signing tools", fail, () => false).catch((e) => e);
    expect(online.message).toBe(
      "The signing tools couldn't be loaded. Check your connection and try again, or reload the page.",
    );
    expect(online.cause).toBe(failure);
  });
});
