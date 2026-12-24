// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, expect, it, vi } from "vitest";

type CloseHandler = (event: { preventDefault(): void }) => Promise<void>;
const desktop = vi.hoisted(() => ({
  on: true,
  handler: null as CloseHandler | null,
  ask: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => desktop.on }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async (handler: CloseHandler) => {
      desktop.handler = handler;
      return () => {
        desktop.handler = null;
      };
    },
  }),
}));

vi.mock("./askUser", () => ({ askUser: desktop.ask }));

import { warnBeforeClosing } from "./closeWarning";

const target = new EventTarget();

beforeEach(() => {
  desktop.on = true;
  desktop.handler = null;
  desktop.ask.mockReset();
  vi.stubGlobal("window", {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
  });
});
afterEach(() => vi.unstubAllGlobals());

function leaveTab(): boolean {
  return !target.dispatchEvent(new Event("beforeunload", { cancelable: true }));
}

it("keeps the desktop window open unless the user agrees", async () => {
  const stop = warnBeforeClosing(() => {});
  await vi.waitFor(() => expect(desktop.handler).not.toBeNull());
  const preventDefault = vi.fn();

  desktop.ask.mockResolvedValue(false);
  await desktop.handler?.({ preventDefault });
  expect(preventDefault).toHaveBeenCalledTimes(1);

  desktop.ask.mockResolvedValue(true);
  await desktop.handler?.({ preventDefault });
  expect(preventDefault).toHaveBeenCalledTimes(1);

  stop();
  expect(desktop.handler).toBeNull();
});

it("stays open, and says so, when the question can't be shown", async () => {
  const onCantAsk = vi.fn();
  const stop = warnBeforeClosing(onCantAsk);
  await vi.waitFor(() => expect(desktop.handler).not.toBeNull());
  desktop.ask.mockImplementation(async (_question: string, onFailed?: () => void) => {
    onFailed?.();
    return false;
  });
  const preventDefault = vi.fn();
  await desktop.handler?.({ preventDefault });
  expect(preventDefault).toHaveBeenCalledTimes(1);
  expect(onCantAsk).toHaveBeenCalledTimes(1);
  stop();
});

it("doesn't stay on when it's stopped before the window module has loaded", async () => {
  warnBeforeClosing(() => {})();
  await vi.dynamicImportSettled();
  await Promise.resolve();
  await vi.waitFor(() => expect(desktop.handler).toBeNull());
});

it("uses the browser's own warning on the web", () => {
  desktop.on = false;
  const stop = warnBeforeClosing(() => {});
  expect(leaveTab()).toBe(true);
  stop();
  expect(leaveTab()).toBe(false);
  expect(desktop.ask).not.toHaveBeenCalled();
});
