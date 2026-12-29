// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, expect, it, vi } from "vitest";

const desktop = vi.hoisted(() => ({ on: true, setFocus: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => desktop.on }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ setFocus: desktop.setFocus }),
}));

import { takeKeyboard, takeKeyboardAfterFilePicker } from "./windowFocus";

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

it("gives it back after a file picker closes, and after nothing else", async () => {
  vi.useFakeTimers();
  class Input {
    constructor(readonly type: string) {}
  }
  const listeners = new Map<string, (event: { target: unknown }) => void>();
  vi.stubGlobal("HTMLInputElement", Input);
  vi.stubGlobal("document", {
    hasFocus: () => focused,
    addEventListener: (type: string, fn: (event: { target: unknown }) => void) =>
      listeners.set(type, fn),
  });
  takeKeyboardAfterFilePicker();
  listeners.get("change")?.({ target: new Input("text") });
  await vi.runAllTimersAsync();
  expect(desktop.setFocus).not.toHaveBeenCalled();
  listeners.get("change")?.({ target: new Input("file") });
  await vi.runAllTimersAsync();
  listeners.get("cancel")?.({ target: new Input("file") });
  await vi.runAllTimersAsync();
  expect(desktop.setFocus).toHaveBeenCalledTimes(2);
  vi.useRealTimers();
});

it("carries on when the window refuses", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  desktop.setFocus.mockRejectedValue(new Error("not allowed"));
  await expect(takeKeyboard()).resolves.toBeUndefined();
  expect(log).toHaveBeenCalledOnce();
});
