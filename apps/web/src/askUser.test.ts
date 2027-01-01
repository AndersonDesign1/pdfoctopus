// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, expect, it, vi } from "vitest";

const desktop = vi.hoisted(() => ({ on: true, ask: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => desktop.on, invoke: desktop.ask }));

import { askUser } from "./askUser";

const confirm = vi.fn();
beforeEach(() => {
  desktop.on = true;
  desktop.ask.mockReset();
  confirm.mockReset();
  vi.stubGlobal("window", { confirm });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("asks with a native dialog in the desktop app, never window.confirm", async () => {
  desktop.ask.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  expect(await askUser("Sure?")).toBe(false);
  expect(await askUser("Sure?")).toBe(true);
  expect(desktop.ask.mock.calls).toEqual([
    ["ask_user", { question: "Sure?" }],
    ["ask_user", { question: "Sure?" }],
  ]);
  expect(confirm).not.toHaveBeenCalled();
});

it("takes a question that couldn't be shown as no, and says it failed", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  desktop.ask.mockRejectedValue(new Error("not allowed"));
  expect(await askUser("Sure?")).toBe(false);
  const onFailed = vi.fn();
  expect(await askUser("Sure?", onFailed)).toBe(false);
  expect(onFailed).toHaveBeenCalledTimes(1);

  desktop.ask.mockResolvedValue(false);
  await askUser("Sure?", onFailed);
  expect(onFailed).toHaveBeenCalledTimes(1);
});

it("uses the browser's question on the web", async () => {
  desktop.on = false;
  confirm.mockReturnValueOnce(false).mockReturnValueOnce(true);
  expect(await askUser("Sure?")).toBe(false);
  expect(await askUser("Sure?")).toBe(true);
  expect(desktop.ask).not.toHaveBeenCalled();
});
