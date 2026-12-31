// SPDX-License-Identifier: AGPL-3.0-or-later

import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import {
  clearRecentFiles,
  noteRecentFile,
  openRecentFile,
  pinRecentFile,
  recentFiles,
  removeRecentFile,
  setRecentFilesEnabled,
} from "./recentFiles";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));

beforeEach(() => {
  invoke.mockReset();
});

const src = (path: string) =>
  readFileSync(new URL(`../../../desktop/src-tauri/${path}`, import.meta.url), "utf8");

it("calls commands the desktop app has and allows", async () => {
  const path = "/home/me/a.pdf";
  await recentFiles();
  await noteRecentFile(path);
  await openRecentFile(path);
  await pinRecentFile(path, true);
  await removeRecentFile(path);
  await clearRecentFiles();
  await setRecentFilesEnabled(false);
  expect(invoke.mock.calls.map(([command, args]) => [command, args])).toEqual([
    ["recent_list", undefined],
    ["recent_note", { path }],
    ["recent_open", { path }],
    ["recent_pin", { path, pinned: true }],
    ["recent_remove", { path }],
    ["recent_clear", undefined],
    ["recent_set_enabled", { enabled: false }],
  ]);
  for (const [command] of invoke.mock.calls) {
    expect(src("src/lib.rs")).toContain(`files::recent::${command},`);
    expect(src("build.rs")).toContain(`"${command}"`);
    expect(src("capabilities/default.json")).toContain(
      `"allow-${String(command).replaceAll("_", "-")}"`,
    );
  }
});

it("says when a recent file is gone", async () => {
  invoke.mockRejectedValue({ code: "missing", message: "The file isn't there any more." });
  await expect(openRecentFile("/a.pdf")).rejects.toMatchObject({ code: "missing" });
});
