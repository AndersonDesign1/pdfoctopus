// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Where the desktop app's save dialogs start (saveFile.ts).

import { beforeEach, expect, it, vi } from "vitest";

const desktop = vi.hoisted(() => ({ invoke: vi.fn(), save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: desktop.invoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: desktop.save, open: desktop.open }));

let files: typeof import("./saveFile");
beforeEach(async () => {
  vi.resetAllMocks();
  vi.resetModules();
  files = await import("./saveFile");
});

const startedIn = (dialog: typeof desktop.save) =>
  dialog.mock.calls.map(([options]) => options.defaultPath);

it("starts an AppImage in Documents, then in the folder last chosen", async () => {
  desktop.invoke.mockResolvedValue("/home/me/Documents");
  desktop.save.mockResolvedValueOnce(null);
  expect(await files.chooseDestination("a.pdf")).toBeNull();
  desktop.save.mockResolvedValueOnce("/home/me/Work/b.pdf");
  expect(await files.chooseDestination("a.pdf")).toMatchObject({ fileName: "b.pdf" });
  desktop.save.mockResolvedValueOnce("/c.pdf");
  await files.chooseDestination("c.pdf");
  await files.chooseFolder();
  expect(desktop.invoke).toHaveBeenCalledWith("save_folder");
  expect(startedIn(desktop.save)).toEqual([
    "/home/me/Documents/a.pdf",
    "/home/me/Documents/a.pdf",
    "/home/me/Work/c.pdf",
  ]);
  expect(startedIn(desktop.open)).toEqual(["/"]);
});

it("remembers the folder chosen for several files, and one whose file has a backslash", async () => {
  desktop.invoke.mockResolvedValue("/home/me/Documents");
  desktop.open.mockResolvedValueOnce("/home/me/Split").mockResolvedValueOnce(null);
  desktop.save.mockResolvedValueOnce("/home/me/Work/draft\\v2.pdf");
  expect(await files.chooseFolder()).toEqual({ kind: "path", path: "/home/me/Split" });
  await files.chooseDestination("a.pdf");
  expect(await files.chooseFolder()).toBeNull();
  expect(startedIn(desktop.save)).toEqual(["/home/me/Split/a.pdf"]);
  expect(startedIn(desktop.open)).toEqual(["/home/me/Documents", "/home/me/Work"]);
});

it("leaves the folder to the system everywhere else", async () => {
  desktop.invoke.mockResolvedValue(null);
  desktop.save.mockResolvedValue("C:\\Work\\a.pdf");
  await files.chooseDestination("a.pdf");
  await files.chooseDestination("b.pdf");
  desktop.open.mockResolvedValue("C:\\Split");
  await files.chooseFolder();
  await files.chooseFolder();
  expect(startedIn(desktop.save)).toEqual(["a.pdf", "b.pdf"]);
  expect(startedIn(desktop.open)).toEqual([undefined, undefined]);
});

it("still asks where to save when the folder can't be found out", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  desktop.invoke.mockRejectedValue(new Error("no"));
  desktop.save.mockResolvedValue("/home/me/a.pdf");
  expect(await files.chooseDestination("a.pdf")).toMatchObject({ fileName: "a.pdf" });
  expect(startedIn(desktop.save)).toEqual(["a.pdf"]);
});
