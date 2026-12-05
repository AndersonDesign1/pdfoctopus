// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, describe, expect, test, vi } from "vitest";
import {
  desktopTransport,
  savedServer,
  saveServer,
  serverName,
  timestampsAvailable,
} from "./timestamp";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));

function memory() {
  const items = new Map<string, string>();
  return {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
  };
}

describe("the timestamp server choice", () => {
  test("is DigiCert until another is chosen, then remembered", () => {
    const store = memory();
    expect(savedServer(store)).toBe("digicert");
    saveServer("sectigo", store);
    expect(savedServer(store)).toBe("sectigo");
  });

  test("ignores anything else stored, and storage that throws", () => {
    const store = memory();
    store.setItem("pdfoctopus.timestampServer", "https://example.com");
    expect(savedServer(store)).toBe("digicert");
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(savedServer(broken)).toBe("digicert");
    expect(() => saveServer("sectigo", broken)).not.toThrow();
    expect(savedServer(null)).toBe("digicert");
  });

  test("names for messages", () => {
    expect(serverName("digicert")).toBe("DigiCert's timestamp server");
    expect(serverName("sectigo")).toBe("Sectigo's timestamp server");
  });

  test("timestamps are only offered in the desktop app", () => {
    expect(timestampsAvailable()).toBe(false);
  });
});

describe("desktopTransport", () => {
  afterEach(() => {
    invoke.mockReset();
    vi.unstubAllGlobals();
  });

  test("always asks the native side, even when the webview thinks it's offline", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    invoke.mockResolvedValue(new Uint8Array([1, 2]).buffer);
    expect(await desktopTransport("digicert")(new Uint8Array([9]))).toEqual(new Uint8Array([1, 2]));
    expect(invoke).toHaveBeenCalledWith("timestamp_request", { server: "digicert", request: [9] });
  });

  test("says the device is offline when the request fails while offline", async () => {
    invoke.mockRejectedValue("error sending request: dns error");
    vi.stubGlobal("navigator", { onLine: false });
    await expect(desktopTransport("sectigo")(new Uint8Array([9]))).rejects.toThrow(
      "this device is offline",
    );
    vi.stubGlobal("navigator", { onLine: true });
    await expect(desktopTransport("sectigo")(new Uint8Array([9]))).rejects.toBe(
      "error sending request: dns error",
    );
  });
});
