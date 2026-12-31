// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import type { FileHandle, SaveTarget } from "../saveFile";
import { openedLabel } from "./openedLabel";
import { RecentFiles } from "./recentFiles";
import type { StoredFile } from "./webRecent";
import { MOST_UNPINNED, webRecent } from "./webRecent";

type Handle = FileHandle & { permission: PermissionState; gone: boolean };

/** A handle on a file; two on the same path are the same file. */
function handle(path: string): Handle {
  return {
    kind: "file",
    name: path,
    permission: "granted",
    gone: false,
    async isSameEntry(other) {
      return other.name === path;
    },
    async getFile() {
      if (this.gone) {
        throw new DOMException("gone", "NotFoundError");
      }
      return new File(["x"], path);
    },
    async queryPermission() {
      return this.permission === "granted" ? "granted" : "prompt";
    },
    async requestPermission() {
      return this.permission;
    },
    createWritable: () => Promise.reject(new Error("not written here")),
  };
}

const place = (h: FileHandle): SaveTarget => ({ kind: "handle", handle: h });

function setUp() {
  const files = new Map<string, StoredFile>();
  const settings = new Map<string, string>();
  const backend = webRecent(
    {
      all: async () => [...files.values()],
      put: async (file) => void files.set(file.id, file),
      async delete(ids) {
        for (const id of ids) {
          files.delete(id);
        }
      },
    },
    {
      getItem: (key) => settings.get(key) ?? null,
      setItem: (key, value) => void settings.set(key, value),
      removeItem: (key) => void settings.delete(key),
    },
  );
  const recent = new RecentFiles(async () => backend);
  const names = () => recent.state.files.map((file) => file.name);
  return { recent, files, names };
}

describe("recent files in the browser", () => {
  it("keeps nothing until it's turned on, and nothing once it's off again", async () => {
    const { recent, files, names } = setUp();
    await recent.refresh();
    expect(recent.state.status).toBe("off");
    await recent.note(place(handle("a.pdf")), { name: "a.pdf", size: 1 });
    expect(files.size).toBe(0);

    await recent.setEnabled(true);
    await recent.note(place(handle("a.pdf")), { name: "a.pdf", size: 1 });
    expect(names()).toEqual(["a.pdf"]);

    await recent.setEnabled(false);
    expect(files.size).toBe(0);
    expect(recent.state).toEqual({ status: "off", files: [] });
  });

  it("puts pinned files first, then the last opened, each once", async () => {
    vi.useFakeTimers({ now: 1000 });
    const { recent, names } = setUp();
    await recent.setEnabled(true);
    for (const name of ["a.pdf", "b.pdf", "c.pdf", "a.pdf"]) {
      vi.advanceTimersByTime(1000);
      await recent.note(place(handle(name)), { name, size: 1 });
    }
    expect(names()).toEqual(["a.pdf", "c.pdf", "b.pdf"]);
    await recent.pin(recent.state.files[2]?.id ?? "", true);
    expect(names()).toEqual(["b.pdf", "a.pdf", "c.pdf"]);
    await recent.remove(recent.state.files[1]?.id ?? "");
    expect(names()).toEqual(["b.pdf", "c.pdf"]);
    vi.useRealTimers();
  });

  it("drops the oldest beyond the limit, but no pinned ones", async () => {
    vi.useFakeTimers({ now: 1000 });
    const { recent, names } = setUp();
    await recent.setEnabled(true);
    await recent.note(place(handle("first.pdf")), { name: "first.pdf", size: 1 });
    await recent.pin(recent.state.files[0]?.id ?? "", true);
    for (let i = 0; i < MOST_UNPINNED + 2; i++) {
      vi.advanceTimersByTime(1000);
      await recent.note(place(handle(`${i}.pdf`)), { name: `${i}.pdf`, size: 1 });
    }
    expect(names()).toHaveLength(MOST_UNPINNED + 1);
    expect(names()[0]).toBe("first.pdf");
    expect(names()).not.toContain("1.pdf");
    expect(names()).toContain("2.pdf");
    vi.useRealTimers();
  });

  it("opens a file again once the browser allows it", async () => {
    const { recent } = setUp();
    await recent.setEnabled(true);
    const a = handle("a.pdf");
    await recent.note(place(a), { name: "a.pdf", size: 1 });
    const id = recent.state.files[0]?.id ?? "";
    expect((await recent.open(id)).place).toEqual({ kind: "handle", handle: a });
    a.permission = "denied";
    await expect(recent.open(id)).rejects.toThrow("needs your permission");
  });

  it("says a file is gone, and marks it until it's opened again", async () => {
    const { recent } = setUp();
    await recent.setEnabled(true);
    const a = handle("a.pdf");
    await recent.note(place(a), { name: "a.pdf", size: 1 });
    a.gone = true;
    await expect(recent.open(recent.state.files[0]?.id ?? "")).rejects.toThrow(
      "a.pdf isn't where it was",
    );
    expect(recent.state.files[0]?.missing).toBe(true);
    await recent.note(place(a), { name: "a.pdf", size: 1 });
    expect(recent.state.files[0]?.missing).toBe(false);
  });
});

it("isn't offered where files can't be opened again", async () => {
  const recent = new RecentFiles(async () => null);
  await recent.refresh();
  expect(recent.state.status).toBe("unavailable");
});

describe("when a file was opened", () => {
  const now = new Date(2026, 11, 31, 9, 0).getTime();
  it.each([
    [new Date(2026, 11, 31, 8, 5), "Today, 08:05"],
    [new Date(2026, 11, 30, 23, 59), "Yesterday"],
    [new Date(2026, 11, 3), "3 Dec"],
    [new Date(2025, 11, 31), "31 Dec 2025"],
  ])("%s", (opened, label) => {
    expect(openedLabel(opened.getTime(), now, "en-GB")).toBe(label);
  });
});
