// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Writing files in the desktop app (saveFile.ts).

import { beforeEach, expect, it, vi } from "vitest";
import { FileChangedError, writeFiles, writeToDestination } from "./saveFile";

const desktop = vi.hoisted(() => ({ invoke: vi.fn(), exists: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: desktop.invoke }));
vi.mock("@tauri-apps/plugin-fs", () => ({ exists: desktop.exists }));

beforeEach(() => {
  vi.resetAllMocks();
  desktop.invoke.mockResolvedValue({ path: "", name: "", size: 3, modified: 20 });
});

const bytes = new Uint8Array([1, 2, 3]);
const to = (path: string, seen?: string) => ({
  headers: {
    "x-file-path": encodeURIComponent(path),
    ...(seen && { "x-file-seen": seen }),
  },
});

it("saves back to the file through the app's own command", async () => {
  const target = { kind: "path", path: "C:\\Work\\Zürich 100%.pdf" } as const;
  const saved = await writeToDestination(
    { kind: "target", target, fileName: "Zürich 100%.pdf" },
    bytes,
  );
  const seen = { size: 3, modified: 20 };
  expect(saved).toEqual({
    result: "saved",
    target: { ...target, seen },
    fileName: "Zürich 100%.pdf",
  });
  expect(desktop.invoke.mock.calls).toEqual([["save_file", bytes, to(target.path)]]);
  // A header takes only plain characters.
  expect(to(target.path).headers["x-file-path"]).toMatch(/^[!-~]+$/);
});

it("doesn't write over what another program saved since", async () => {
  desktop.invoke.mockRejectedValueOnce({ code: "changed", message: "Changed." });
  const target = { kind: "path", path: "/a.pdf", seen: { size: 5, modified: 10 } } as const;
  const saving = writeToDestination({ kind: "target", target, fileName: "a.pdf" }, bytes);
  await expect(saving).rejects.toBeInstanceOf(FileChangedError);
  expect(desktop.invoke.mock.calls).toEqual([["save_file", bytes, to("/a.pdf", "5:10")]]);
});

it("says why a save failed", async () => {
  desktop.invoke.mockRejectedValue({ code: "not-saved", message: "The disk is full." });
  const target = { kind: "path", path: "/a.pdf" } as const;
  const saving = writeToDestination({ kind: "target", target, fileName: "a.pdf" }, bytes);
  await expect(saving).rejects.toMatchObject({ code: "not-saved", message: "The disk is full." });
});

it("writes the parts of a split into the chosen folder, under names not taken", async () => {
  desktop.exists.mockImplementation(async (path: string) => path === "/home/me/Split/a.pdf");
  const files = [
    { name: "a.pdf", bytes },
    { name: "b.pdf", bytes },
  ];
  expect(await writeFiles({ kind: "path", path: "/home/me/Split" }, files)).toBe("saved");
  expect(desktop.invoke.mock.calls).toEqual([
    ["save_file", bytes, to("/home/me/Split/a 2.pdf")],
    ["save_file", bytes, to("/home/me/Split/b.pdf")],
  ]);
});
