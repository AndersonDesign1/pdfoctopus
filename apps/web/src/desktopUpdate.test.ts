// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test, vi } from "vitest";
import type { AvailableUpdate, UpdaterBackend, UpdateState } from "./desktopUpdate";
import {
  releaseNoteBlocks,
  savedUpdateChecks,
  saveUpdateChecks,
  tauriUpdater,
  UpdateController,
  updateAnnouncement,
  updateMessage,
  whyNotNow,
} from "./desktopUpdate";

const invoke = vi.hoisted(() => vi.fn());
const isTauri = vi.hoisted(() => vi.fn(() => false));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke,
  isTauri,
}));

function memory() {
  const items = new Map<string, string>();
  return {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
  };
}

const nothing = { unsaved: false, adding: false, busy: false };

function fakeUpdate(overrides: Partial<AvailableUpdate> = {}): AvailableUpdate {
  return {
    version: "1.2.0",
    currentVersion: "1.1.0",
    download: vi.fn(async (onProgress) => {
      onProgress(0, 1000);
      onProgress(400, 1000);
      onProgress(1000, 1000);
    }),
    install: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    ...overrides,
  };
}

function setup(backend: Partial<UpdaterBackend> = {}, store = memory()) {
  const full: UpdaterBackend = {
    configured: vi.fn(async () => true),
    check: vi.fn(async () => null),
    ...backend,
  };
  const states: UpdateState[] = [];
  const controller = new UpdateController(full, (s) => states.push(s), store);
  return { controller, backend: full, states, store };
}

describe("the start-up choice", () => {
  test("is 'ask' until answered, then remembered", () => {
    const store = memory();
    expect(savedUpdateChecks(store)).toBe("ask");
    saveUpdateChecks("on", store);
    expect(savedUpdateChecks(store)).toBe("on");
    saveUpdateChecks("off", store);
    expect(savedUpdateChecks(store)).toBe("off");
  });

  test("anything else stored, or storage that throws, means 'ask' (so nothing is looked for)", () => {
    const store = memory();
    store.setItem("pdfoctopus.updateChecks", "yes please");
    expect(savedUpdateChecks(store)).toBe("ask");
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(savedUpdateChecks(broken)).toBe("ask");
    expect(() => saveUpdateChecks("on", broken)).not.toThrow();
    expect(savedUpdateChecks(null)).toBe("ask");
  });
});

describe("at start", () => {
  test("a build without a real updater key does nothing at all", async () => {
    const { controller, backend, states, store } = setup({ configured: async () => false });
    saveUpdateChecks("on", store);
    await controller.start();
    expect(controller.available).toBe(false);
    expect(backend.check).not.toHaveBeenCalled();
    expect(states).toEqual([]);
    await controller.checkNow();
    expect(backend.check).not.toHaveBeenCalled();
  });

  test("says it can update as soon as it knows, before the check at start finishes", async () => {
    const store = memory();
    saveUpdateChecks("on", store);
    let answer: (update: AvailableUpdate | null) => void = () => {};
    const seen: boolean[] = [];
    const backend: UpdaterBackend = {
      configured: async () => true,
      check: () => new Promise((resolve) => (answer = resolve)),
    };
    const controller: UpdateController = new UpdateController(
      backend,
      () => seen.push(controller.available),
      store,
    );
    const started = controller.start();
    await vi.waitFor(() => expect(controller.state.kind).toBe("checking"));
    expect(seen[0]).toBe(true);
    answer(null);
    await started;
  });

  test("a failing configuration question counts as not set up", async () => {
    const { controller, backend } = setup({
      configured: async () => {
        throw new Error("not the desktop app");
      },
    });
    await controller.start();
    expect(controller.available).toBe(false);
    expect(backend.check).not.toHaveBeenCalled();
  });

  test("the first time, it asks and doesn't look", async () => {
    const { controller, backend } = setup();
    await controller.start();
    expect(controller.state).toEqual({ kind: "ask" });
    expect(backend.check).not.toHaveBeenCalled();
  });

  test("answering no remembers it and doesn't look, now or at the next start", async () => {
    const { controller, backend, store } = setup();
    await controller.start();
    await controller.choose(false);
    expect(controller.state).toEqual({ kind: "idle" });
    expect(savedUpdateChecks(store)).toBe("off");
    const next = setup({ check: backend.check }, store);
    await next.controller.start();
    expect(next.controller.state).toEqual({ kind: "idle" });
    expect(backend.check).not.toHaveBeenCalled();
  });

  test("answering yes looks straight away, and at the next start", async () => {
    const update = fakeUpdate();
    const { controller, backend, store } = setup({ check: vi.fn(async () => update) });
    await controller.start();
    await controller.choose(true);
    expect(backend.check).toHaveBeenCalledTimes(1);
    expect(controller.state).toEqual({ kind: "available", update });
    const next = setup({ check: backend.check }, store);
    await next.controller.start();
    expect(backend.check).toHaveBeenCalledTimes(2);
  });

  test("with nothing newer, or a failed check, it says nothing", async () => {
    const store = memory();
    saveUpdateChecks("on", store);
    const quiet = setup({}, store);
    await quiet.controller.start();
    expect(quiet.controller.state).toEqual({ kind: "idle" });
    expect(updateMessage(quiet.states[0] as UpdateState)).toBe("");

    const offline = setup(
      {
        check: async () => {
          throw new Error("error sending request");
        },
      },
      store,
    );
    await offline.controller.start();
    expect(offline.controller.state).toEqual({ kind: "idle" });
  });

  test("changing the footer checkbox doesn't look by itself", async () => {
    const store = memory();
    saveUpdateChecks("off", store);
    const { controller, backend } = setup({}, store);
    await controller.start();
    await controller.choose(true);
    expect(savedUpdateChecks(store)).toBe("on");
    expect(backend.check).not.toHaveBeenCalled();
  });
});

describe("checking by hand", () => {
  test("works even when checks at start are off, and says when it's up to date", async () => {
    const store = memory();
    saveUpdateChecks("off", store);
    const { controller, states } = setup({}, store);
    await controller.start();
    states.length = 0;
    await controller.checkNow();
    expect(states.map((s) => s.kind)).toEqual(["checking", "latest"]);
    expect(updateMessage(states[0] as UpdateState)).toBe("Looking for updates…");
    expect(updateMessage(controller.state)).toBe("PDFoctopus is up to date.");
  });

  test("says why it failed", async () => {
    const { controller } = setup({
      check: async () => {
        throw new Error("error sending request");
      },
    });
    await controller.start();
    await controller.checkNow();
    expect(updateMessage(controller.state)).toBe(
      "Couldn't look for updates: error sending request",
    );
  });

  test("frees an update found earlier when looking again", async () => {
    const first = fakeUpdate();
    const second = fakeUpdate({ version: "1.3.0" });
    const check = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const { controller } = setup({ check });
    await controller.start();
    await controller.checkNow();
    await controller.checkNow();
    expect(first.close).toHaveBeenCalled();
    expect(controller.state).toEqual({ kind: "available", update: second });
  });

  test("frees an update found earlier when the next check fails", async () => {
    const first = fakeUpdate();
    const check = vi
      .fn()
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(new Error("error sending request"));
    const { controller } = setup({ check });
    await controller.start();
    await controller.checkNow();
    await controller.checkNow();
    expect(controller.state.kind).toBe("failed");
    expect(first.close).toHaveBeenCalledTimes(1);
    await controller.dismiss();
    expect(first.close).toHaveBeenCalledTimes(1);
  });
});

describe("installing", () => {
  async function offered(update = fakeUpdate()) {
    const s = setup({ check: async () => update });
    await s.controller.start();
    await s.controller.checkNow();
    return { ...s, update };
  }

  test("is offered with both versions, and only downloads when asked", async () => {
    const { controller, update } = await offered();
    expect(updateMessage(controller.state)).toBe("PDFoctopus 1.2.0 is available (you have 1.1.0).");
    expect(update.download).not.toHaveBeenCalled();
    expect(update.install).not.toHaveBeenCalled();
  });

  test("shows progress, then that the app will restart", async () => {
    const { controller, states } = await offered();
    states.length = 0;
    expect(await controller.install(() => nothing)).toBeNull();
    expect(states.map(updateMessage)).toEqual([
      "Downloading PDFoctopus 1.2.0…",
      "Downloading PDFoctopus 1.2.0… 0%",
      "Downloading PDFoctopus 1.2.0… 40%",
      "Downloading PDFoctopus 1.2.0… 100%",
      "Installing PDFoctopus 1.2.0. PDFoctopus will close and start again.",
    ]);
  });

  test("asks again before installing: edits made during the download aren't lost", async () => {
    const { controller, update } = await offered();
    let work = nothing;
    // The user starts editing while the update downloads.
    vi.mocked(update.download).mockImplementationOnce(async (onProgress) => {
      onProgress(500, 1000);
      work = { ...nothing, unsaved: true };
      onProgress(1000, 1000);
    });
    expect(await controller.install(() => work)).toBe(
      "Save your changes first: installing the update now would lose them.",
    );
    expect(update.install).not.toHaveBeenCalled();
    expect(updateMessage(controller.state)).toBe(
      "PDFoctopus 1.2.0 has been downloaded. Save your changes first: installing the update now would lose them.",
    );
    // "Install now" still refuses while the changes aren't saved, and doesn't download again.
    work = { ...nothing, adding: true };
    expect(await controller.install(() => work)).toMatch(/Finish or cancel/);
    expect(update.install).not.toHaveBeenCalled();
    // Saved: "Install now" installs what was downloaded.
    work = nothing;
    expect(await controller.install(() => work)).toBeNull();
    expect(update.download).toHaveBeenCalledTimes(1);
    expect(update.install).toHaveBeenCalledTimes(1);
  });

  test("'Not now' after the download frees it", async () => {
    const { controller, update } = await offered();
    let work = nothing;
    vi.mocked(update.download).mockImplementationOnce(async () => {
      work = { ...nothing, busy: true };
    });
    await controller.install(() => work);
    expect(controller.state.kind).toBe("downloaded");
    await controller.dismiss();
    expect(update.close).toHaveBeenCalledTimes(1);
    expect(update.install).not.toHaveBeenCalled();
    expect(controller.state).toEqual({ kind: "idle" });
  });

  test("shows megabytes when the size isn't known", () => {
    expect(
      updateMessage({ kind: "downloading", version: "1.2.0", done: 3_400_000, total: undefined }),
    ).toBe("Downloading PDFoctopus 1.2.0… 3.4 MB");
  });

  test("refuses while work would be lost, and leaves the offer up", async () => {
    const { controller, update } = await offered();
    expect(await controller.install(() => ({ ...nothing, unsaved: true }))).toBe(
      "Save your changes first: installing the update now would lose them.",
    );
    expect(await controller.install(() => ({ ...nothing, adding: true }))).toBe(
      "Finish or cancel what you're adding first: installing the update now would lose it.",
    );
    expect(await controller.install(() => ({ ...nothing, busy: true }))).toBe(
      "Wait for the current task to finish, then install the update.",
    );
    expect(update.install).not.toHaveBeenCalled();
    expect(controller.state.kind).toBe("available");
  });

  test("a bad signature says so, and frees the update", async () => {
    const { controller, update } = await offered(
      fakeUpdate({
        install: vi.fn(async () => {
          throw new Error("The signature verification failed");
        }),
      }),
    );
    await controller.install(() => nothing);
    expect(updateMessage(controller.state)).toBe(
      "The update couldn't be installed: The signature verification failed. Nothing was changed.",
    );
    expect(update.close).toHaveBeenCalledTimes(1);
  });

  test("a failed download says so, and frees the update", async () => {
    const { controller, update } = await offered(
      fakeUpdate({
        download: vi.fn(async () => {
          throw new Error("error decoding response body");
        }),
      }),
    );
    await controller.install(() => nothing);
    expect(updateMessage(controller.state)).toBe(
      "The update couldn't be installed: error decoding response body. Nothing was changed.",
    );
    expect(update.install).not.toHaveBeenCalled();
    expect(update.close).toHaveBeenCalledTimes(1);
  });

  test("'Not now' frees the update and hides the notice", async () => {
    const { controller, update } = await offered();
    await controller.dismiss();
    expect(update.close).toHaveBeenCalled();
    expect(controller.state).toEqual({ kind: "idle" });
  });
});

describe("whyNotNow", () => {
  test("keeps the web app's reload messages", () => {
    expect(whyNotNow({ ...nothing, unsaved: true }, "reload")).toBe(
      "Save your changes first: reloading now would lose them.",
    );
    expect(whyNotNow({ ...nothing, adding: true }, "reload")).toBe(
      "Finish or cancel what you're adding first: reloading now would lose it.",
    );
    expect(whyNotNow({ ...nothing, busy: true }, "reload")).toBe(
      "Wait for the current task to finish, then reload.",
    );
    expect(whyNotNow(nothing, "reload")).toBeNull();
  });
});

describe("the Tauri updater", () => {
  test("isn't set up outside the desktop app, and doesn't ask the native side", async () => {
    isTauri.mockReturnValue(false);
    expect(await tauriUpdater.configured()).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });

  test("asks the native side whether the updater key is real", async () => {
    isTauri.mockReturnValue(true);
    invoke.mockResolvedValueOnce(false);
    expect(await tauriUpdater.configured()).toBe(false);
    invoke.mockResolvedValueOnce(true);
    expect(await tauriUpdater.configured()).toBe(true);
    expect(invoke).toHaveBeenCalledWith("updates_configured");
  });
});

describe("the download's announcement", () => {
  test("is said once, without the progress (the bar shows that)", () => {
    const at = (done: number) =>
      updateAnnouncement({ kind: "downloading", version: "1.2.0", done, total: 1000 });
    expect(at(0)).toBe("Downloading PDFoctopus 1.2.0…");
    expect(at(400)).toBe(at(0));
    expect(updateAnnouncement({ kind: "latest" })).toBe("PDFoctopus is up to date.");
  });
});

describe("release notes", () => {
  test("become headings, list items and paragraphs of plain text", () => {
    const notes = [
      "Dry run: these are the Unreleased notes.",
      "",
      "### Added",
      "",
      "- **Viewer:** open and view PDFs; see [PHASES.md](./PHASES.md),",
      "  and `bun run check`.",
      "* Second item with a_snake_case name and *emphasis*",
      "1. Numbered",
      "",
      "## [1.2.0] - 2027-01-10",
      "A paragraph",
      "over two lines.",
    ].join("\n");
    expect(releaseNoteBlocks(notes)).toEqual([
      { kind: "paragraph", text: "Dry run: these are the Unreleased notes." },
      { kind: "heading", text: "Added" },
      {
        kind: "item",
        text: "Viewer: open and view PDFs; see PHASES.md, and bun run check.",
      },
      { kind: "item", text: "Second item with a_snake_case name and emphasis" },
      { kind: "item", text: "Numbered" },
      { kind: "heading", text: "[1.2.0] - 2027-01-10" },
      { kind: "paragraph", text: "A paragraph over two lines." },
    ]);
  });

  test("keep markup as text: nothing is HTML", () => {
    expect(releaseNoteBlocks("<img src=x onerror=alert(1)>")).toEqual([
      { kind: "paragraph", text: "<img src=x onerror=alert(1)>" },
    ]);
    expect(releaseNoteBlocks("\n\n")).toEqual([]);
  });
});
