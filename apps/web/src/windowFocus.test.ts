// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, expect, it, vi } from "vitest";

const desktop = vi.hoisted(() => ({ on: true, setFocus: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => desktop.on }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ setFocus: desktop.setFocus }),
}));

import { takeKeyboard } from "./windowFocus";

let focused = false;

beforeEach(() => {
  desktop.on = true;
  desktop.setFocus.mockReset().mockResolvedValue(undefined);
  focused = false;
  vi.stubGlobal("document", { hasFocus: () => focused });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("gives the page the keyboard when the desktop window lost it", async () => {
  await takeKeyboard();
  expect(desktop.setFocus).toHaveBeenCalledOnce();
});

it("does nothing when the page has the keyboard already, or in a browser", async () => {
  focused = true;
  await takeKeyboard();
  focused = false;
  desktop.on = false;
  await takeKeyboard();
  expect(desktop.setFocus).not.toHaveBeenCalled();
});

it("carries on when the window refuses", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  desktop.setFocus.mockRejectedValue(new Error("not allowed"));
  await expect(takeKeyboard()).resolves.toBeUndefined();
  expect(log).toHaveBeenCalledOnce();
});
