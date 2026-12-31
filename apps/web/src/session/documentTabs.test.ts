// SPDX-License-Identifier: AGPL-3.0-or-later

import { beforeEach, describe, expect, it, vi } from "vitest";
import { askUser } from "../askUser";
import { RecentFiles } from "../recent/recentFiles";
import type { RecoveryBackend } from "../recovery/recoveryStore";
import { createRecoveryStore } from "../recovery/recoveryStore";
import { tabId } from "../recovery/recoveryTab";
import type { DocumentSession } from "./documentSession";
import { DocumentTabs } from "./documentTabs";
import { RecoveryOffers } from "./recoveryOffers";
import { saveDocument } from "./saving";

const written: { path: string; bytes: number[] }[] = [];
let saveAsPath: string | null = null;
let changedOutside = false;

vi.mock("../saveFile", async (original) => ({
  ...(await original<typeof import("../saveFile")>()),
  chooseDestination: async (_name: string, target?: { path: string }) => {
    const path = target?.path ?? saveAsPath;
    return (
      path && {
        kind: "target",
        target: { kind: "path", ...target, path },
        fileName: path.slice(1),
      }
    );
  },
  writeToDestination: async (
    { target, fileName }: { target: { path: string; seen?: object }; fileName: string },
    bytes: Uint8Array,
  ) => {
    if (changedOutside && target.seen) {
      throw new (await original<typeof import("../saveFile")>()).FileChangedError();
    }
    written.push({ path: target.path, bytes: [...bytes] });
    return { result: "saved", target, fileName };
  },
}));

vi.mock("../askUser", () => ({ askUser: vi.fn(async () => true) }));

// An engine that "opens" anything, except files whose first byte says otherwise.
const DAMAGED = 1;
const LOCKED = 2;
const REPAIRED = 3;
const engines: { fail(err: Error): void; terminated: boolean }[] = [];

vi.mock("@pdfoctopus/core", async (original) => {
  const core = await original<typeof import("@pdfoctopus/core")>();
  class FakeEngine {
    crashed = false;
    troubled = false;
    bloated = false;
    terminated = false;
    constructor(private readonly options: { onFatalError?: (err: Error) => void }) {
      engines.push(this);
    }
    fail(err: Error) {
      this.crashed = true;
      this.options.onFatalError?.(err);
    }
    async init() {}
    terminate() {
      this.terminated = true;
    }
    private first = 0;
    async open(bytes: Uint8Array) {
      this.first = bytes[0] ?? 0;
      if (bytes[0] === DAMAGED) {
        throw new Error("not a PDF");
      }
      if (bytes[0] === LOCKED) {
        return { needsPassword: true };
      }
      return {
        pageCount: 1,
        pages: [{ width: 100, height: 100 }],
        labels: [null],
        metadata: {},
        redactionMarks: 0,
        redacted: false,
        form: { fields: 0, xfa: false },
        security: { encrypted: false, pending: "none" },
      };
    }
    async save(incremental: boolean) {
      if (incremental && this.first === REPAIRED) {
        throw new core.IncrementalSaveError("repaired");
      }
      return new Uint8Array([incremental ? 1 : 0]);
    }
    async signatures() {
      return { signatures: [] };
    }
  }
  return { ...core, PdfWorkerClient: FakeEngine };
});

function memoryBackend(): RecoveryBackend {
  const files = new Map<string, Uint8Array>();
  return {
    put: async (name, bytes) => void files.set(name, bytes.slice()),
    get: async (name) => files.get(name)?.slice() ?? null,
    size: async (name) => files.get(name)?.length ?? null,
    remove: async (name) => void files.delete(name),
    names: async () => [...files.keys()],
  };
}

function pdf(name: string, firstByte = 0, lastModified = 1): File {
  return new File([new Uint8Array([firstByte, 9, 9])], name, {
    type: "application/pdf",
    lastModified,
  });
}

function setUp() {
  const store = createRecoveryStore({
    backend: memoryBackend(),
    liveOwners: async () => new Set([tabId]),
  });
  const recovery = new RecoveryOffers(async () => store);
  const noted: string[] = [];
  const recent = new RecentFiles(async () => ({
    read: async () => ({ enabled: true, files: [] }),
    note: async (_place, file) => void noted.push(file.name),
    open: async () => ({ file: pdf("recent.pdf") }),
    pin: async () => {},
    remove: async () => {},
    clear: async () => {},
    setEnabled: async () => {},
  }));
  const tabs = new DocumentTabs(recovery, recent);
  tabs.active.start();
  const names = () => tabs.state.tabs.map((t) => t.doc?.fileName);
  const front = () => tabs.active.doc?.fileName;
  return { store, recovery, tabs, names, front, noted };
}

/** Pretend the document was changed and a recovery copy of it was kept. */
async function editAndKeep(
  session: DocumentSession,
  store: ReturnType<typeof setUp>["store"],
): Promise<string> {
  const key = session.doc?.recoveryKey ?? "";
  session.update({ dirty: true });
  await store.save(key, new Uint8Array([0, 5]), {
    fileName: session.doc?.fileName ?? "",
    edits: 1,
    pageCount: 1,
    owner: tabId,
  });
  return key;
}

let dialogIsOpen = false;

beforeEach(() => {
  engines.length = 0;
  written.length = 0;
  saveAsPath = null;
  changedOutside = false;
  dialogIsOpen = false;
  vi.mocked(askUser).mockReset().mockResolvedValue(true);
  vi.stubGlobal("document", { querySelector: () => (dialogIsOpen ? {} : null) });
});

describe("opening files in tabs", () => {
  it("uses the start screen's tab first, then a new tab for each", async () => {
    const { tabs, names, front } = setUp();
    const [first] = tabs.state.tabs;
    expect(await tabs.open({ file: pdf("a.pdf") })).toBe(true);
    expect(tabs.active).toBe(first);
    await tabs.open({ file: pdf("b.pdf") });
    expect(names()).toEqual(["a.pdf", "b.pdf"]);
    expect(front()).toBe("b.pdf");
    expect(engines).toHaveLength(2); // An engine each: a crash takes only one document down.
  });

  it("opens several in the order they were chosen, the first in front", async () => {
    const { tabs, names, front } = setUp();
    await tabs.openAll(["a", "b", "c"].map((name) => ({ file: pdf(`${name}.pdf`) })));
    expect(names()).toEqual(["a.pdf", "b.pdf", "c.pdf"]);
    expect(front()).toBe("a.pdf");
  });

  it("asks before opening a lot of files", async () => {
    const { tabs, names } = setUp();
    vi.mocked(askUser).mockResolvedValue(false);
    await tabs.openAll(Array.from({ length: 11 }, (_, i) => ({ file: pdf(`${i}.pdf`) })));
    expect(askUser).toHaveBeenCalledOnce();
    expect(names()).toEqual([undefined]);
  });

  it("brings a file that's already open to the front", async () => {
    const { tabs, names, front } = setUp();
    await tabs.open({ file: pdf("a.pdf") });
    await tabs.open({ file: pdf("b.pdf") });
    await tabs.open({ file: pdf("a.pdf") });
    expect(names()).toEqual(["a.pdf", "b.pdf"]);
    expect(front()).toBe("a.pdf");
    expect(tabs.active.state.message.text).toBe("a.pdf is already open.");
  });

  it("opens a file chosen twice at once in one tab", async () => {
    const { tabs, names } = setUp();
    await tabs.openAll([{ file: pdf("a.pdf") }, { file: pdf("a.pdf") }]);
    expect(names()).toEqual(["a.pdf"]);
  });

  it("opens a file again if it changed since", async () => {
    const { tabs, names } = setUp();
    await tabs.open({ file: pdf("a.pdf", 0, 1) });
    await tabs.open({ file: pdf("a.pdf", 0, 2) });
    expect(names()).toEqual(["a.pdf", "a.pdf"]);
  });

  it("goes back, saying why, when a file can't be opened", async () => {
    const { tabs, names, front } = setUp();
    await tabs.open({ file: pdf("a.pdf") });
    expect(await tabs.open({ file: pdf("bad.pdf", DAMAGED) })).toBe(false);
    expect(names()).toEqual(["a.pdf"]);
    expect(front()).toBe("a.pdf");
    expect(tabs.active.state.message).toEqual({
      text: "Could not open this file: not a PDF",
      alert: true,
    });
    expect(engines[1]?.terminated).toBe(true);
  });

  it("says a kind of file can't be opened without making a tab for it", async () => {
    const { tabs } = setUp();
    await tabs.open({ file: pdf("a.pdf") });
    expect(await tabs.open({ file: new File(["x"], "x.zip") })).toBe(false);
    expect(tabs.state.tabs).toHaveLength(1);
    expect(tabs.active.state.message.text).not.toBe("");
  });

  it("opens behind a dialog without taking it away", async () => {
    const { tabs, names, front } = setUp();
    await tabs.open({ file: pdf("a.pdf") });
    dialogIsOpen = true;
    await tabs.open({ file: pdf("b.pdf") });
    expect(names()).toEqual(["a.pdf", "b.pdf"]);
    expect(front()).toBe("a.pdf");
  });
});

describe("closing tabs", () => {
  it("goes back to the tab that was in front before", async () => {
    const { tabs, names, front } = setUp();
    await tabs.openAll(["a", "b", "c"].map((name) => ({ file: pdf(`${name}.pdf`) })));
    const [a, , c] = tabs.state.tabs;
    tabs.activate(c as DocumentSession);
    await tabs.close(c as DocumentSession);
    expect(front()).toBe("a.pdf");
    await tabs.close(a as DocumentSession);
    expect(names()).toEqual(["b.pdf"]);
    expect(front()).toBe("b.pdf");
  });

  it("closes a tab behind without leaving the one in front", async () => {
    const { tabs, names, front } = setUp();
    await tabs.openAll(["a", "b"].map((name) => ({ file: pdf(`${name}.pdf`) })));
    await tabs.close(tabs.state.tabs[1] as DocumentSession);
    expect(names()).toEqual(["a.pdf"]);
    expect(front()).toBe("a.pdf");
  });

  it("shows the start screen after the last one, on a fresh engine", async () => {
    const { tabs, names } = setUp();
    await tabs.open({ file: pdf("a.pdf") });
    tabs.active.pickJob("sign");
    await tabs.close(tabs.active);
    expect(names()).toEqual([undefined]);
    expect(tabs.active.tabNumber).toBe(1);
    expect(tabs.active.state.job).toBe("sign");
    expect(engines.map((e) => e.terminated)).toEqual([true, false]);
    // With nothing open there's nothing to close.
    const start = tabs.active;
    await tabs.close(start);
    expect(tabs.active).toBe(start);
  });

  it("asks about unsaved changes, and keeps the tab on no", async () => {
    const { tabs, front, store } = setUp();
    await tabs.openAll(["a", "b"].map((name) => ({ file: pdf(`${name}.pdf`) })));
    const [, b] = tabs.state.tabs as [DocumentSession, DocumentSession];
    await editAndKeep(b, store);
    expect(tabs.state.unsaved).toBe(true);
    vi.mocked(askUser).mockResolvedValueOnce(false);
    await tabs.close(b);
    expect(vi.mocked(askUser).mock.lastCall?.[0]).toContain("unsaved changes to b.pdf");
    expect(tabs.state.tabs).toHaveLength(2);
    expect(front()).toBe("b.pdf"); // So it's clear what the question is about.
    expect(await store.list()).toHaveLength(1);

    await tabs.close(b);
    expect(tabs.state.tabs).toHaveLength(1);
    expect(tabs.state.unsaved).toBe(false);
    expect(await store.list()).toHaveLength(0);
  });

  it("doesn't close a busy tab", async () => {
    const { tabs, names } = setUp();
    await tabs.open({ file: pdf("a.pdf") });
    let finish = () => {};
    const task = tabs.active.run("work", () => new Promise((resolve) => (finish = resolve)));
    await tabs.close(tabs.active);
    expect(names()).toEqual(["a.pdf"]);
    expect(tabs.active.state.message.text).toMatch(/^Wait for the current task/);
    finish();
    await task;
  });

  it("gives a closed tab's number to the next one", async () => {
    const { tabs } = setUp();
    await tabs.openAll(["a", "b", "c"].map((name) => ({ file: pdf(`${name}.pdf`) })));
    await tabs.close(tabs.state.tabs[1] as DocumentSession);
    await tabs.open({ file: pdf("d.pdf") });
    expect(tabs.state.tabs.map((t) => t.tabNumber)).toEqual([1, 3, 2]);
  });
});

describe("moving between tabs", () => {
  it("goes round at both ends", async () => {
    const { tabs, front } = setUp();
    await tabs.openAll(["a", "b", "c"].map((name) => ({ file: pdf(`${name}.pdf`) })));
    tabs.step(-1);
    expect(front()).toBe("c.pdf");
    tabs.step(1);
    expect(front()).toBe("a.pdf");
  });

  it("has one start screen at most", async () => {
    const { tabs } = setUp();
    await tabs.open({ file: pdf("a.pdf") });
    tabs.addEmpty();
    const start = tabs.active;
    tabs.step(1);
    tabs.addEmpty();
    expect(tabs.active).toBe(start);
    expect(tabs.state.tabs).toHaveLength(2);
  });
});

describe("recovered work and tabs", () => {
  it("offers back what was kept of a document whose engine stopped", async () => {
    const { tabs, recovery, store, front } = setUp();
    await tabs.openAll(["a", "b"].map((name) => ({ file: pdf(`${name}.pdf`) })));
    await editAndKeep(tabs.active, store);
    engines[0]?.fail(new Error("crash"));
    expect(tabs.active.doc).toBeUndefined();
    await vi.waitFor(() => expect(recovery.state.records).toHaveLength(1));
    // The other document is as it was.
    expect(tabs.state.tabs[1]?.doc?.fileName).toBe("b.pdf");

    const [record] = recovery.state.records;
    await tabs.restore(record as NonNullable<typeof record>);
    expect(front()).toBe("a.pdf");
    expect(tabs.active.unsaved).toBe(true);
    expect(recovery.state.records).toHaveLength(0);
  });

  it("can discard what was kept after a crash", async () => {
    const { tabs, recovery, store } = setUp();
    await tabs.open({ file: pdf("a.pdf") });
    await editAndKeep(tabs.active, store);
    engines[0]?.fail(new Error("crash"));
    await vi.waitFor(() => expect(recovery.state.records).toHaveLength(1));
    const [record] = recovery.state.records;
    expect(await recovery.discard(record as NonNullable<typeof record>)).toMatch(/^Discarded/);
    expect(await store.list()).toHaveLength(0);
    expect(recovery.state.records).toHaveLength(0);
  });

  it("keeps the copies of the same file, open twice, apart", async () => {
    const { tabs, store, recovery } = setUp();
    await tabs.open({ file: pdf("a.pdf") });
    const key = await editAndKeep(tabs.active, store);
    engines[0]?.fail(new Error("crash"));
    await vi.waitFor(() => expect(recovery.state.records).toHaveLength(1));
    // Opened again rather than restored: its own copies mustn't replace the one on offer.
    await tabs.open({ file: pdf("a.pdf") });
    expect(tabs.active.doc?.recoveryKey).toBe(`${key}#2`);
    expect(recovery.state.records).toHaveLength(1);
  });
});

describe("saving a file opened in the desktop app", () => {
  const place = (path: string) => ({ kind: "path" as const, path });

  it("adds the changes to the file itself, without asking", async () => {
    const { tabs, noted } = setUp();
    await tabs.open({ file: pdf("a.pdf"), place: place("/a.pdf") });
    await saveDocument(tabs.active);
    expect(written).toEqual([{ path: "/a.pdf", bytes: [1] }]);
    await vi.waitFor(() => expect(noted).toEqual(["a.pdf", "a.pdf"]));
  });

  it("asks where to put it when redacting has made it a different file", async () => {
    const { tabs } = setUp();
    await tabs.open({ file: pdf("a.pdf"), place: place("/a.pdf") });
    const doc = tabs.active.doc as NonNullable<typeof tabs.active.doc>;
    tabs.active.showDocument({ ...doc, info: { ...doc.info, redacted: true } });
    await saveDocument(tabs.active); // Cancelled.
    expect(written).toEqual([]);
    saveAsPath = "/b.pdf";
    await saveDocument(tabs.active);
    expect(written.map((w) => w.path)).toEqual(["/b.pdf"]);
    // Once it's saved somewhere, that's its file.
    saveAsPath = null;
    await saveDocument(tabs.active);
    expect(written.map((w) => w.path)).toEqual(["/b.pdf", "/b.pdf"]);
  });

  it("asks where to put the rebuilt copy of a damaged file", async () => {
    const { tabs } = setUp();
    await tabs.open({ file: pdf("a.pdf", REPAIRED), place: place("/a.pdf") });
    saveAsPath = "/copy.pdf";
    await saveDocument(tabs.active);
    expect(askUser).toHaveBeenCalledOnce();
    expect(written).toEqual([{ path: "/copy.pdf", bytes: [0] }]);
  });

  it("asks before replacing what another program saved meanwhile", async () => {
    const { tabs } = setUp();
    const seen = { size: 3, modified: 1 };
    await tabs.open({ file: pdf("a.pdf"), place: { ...place("/a.pdf"), seen } });
    tabs.active.update({ dirty: true });
    changedOutside = true;
    vi.mocked(askUser).mockResolvedValueOnce(false);
    await saveDocument(tabs.active);
    expect(written).toEqual([]);
    expect(tabs.active.state.dirty).toBe(true);
    expect(tabs.active.state.message.text).toBe("Not saved. Use Save as to keep both versions.");
    await saveDocument(tabs.active);
    expect(askUser).toHaveBeenCalledTimes(2);
    expect(written.map((w) => w.path)).toEqual(["/a.pdf"]);
    expect(tabs.active.state.dirty).toBe(false);
  });

  it("knows a file by its place, even after it was saved", async () => {
    const { tabs } = setUp();
    await tabs.open({ file: pdf("a.pdf", 0, 1), place: place("/a.pdf") });
    await saveDocument(tabs.active);
    await tabs.open({ file: pdf("a.pdf", 0, 2), place: place("/a.pdf") });
    expect(tabs.state.tabs).toHaveLength(1);
  });
});
