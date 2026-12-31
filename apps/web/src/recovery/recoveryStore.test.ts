// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRecoveryController, snapshotBlocker } from "./recoveryController";
import type { RecoveryBackend, RecoveryRecord, RecoveryStore } from "./recoveryStore";
import { combineStores, createRecoveryStore, documentKey } from "./recoveryStore";

/** An in-memory backend that can be told to fail, like a full disk or a crash. */
function fakeBackend() {
  const files = new Map<string, Uint8Array>();
  let failing: RegExp | undefined;
  let failingGet: RegExp | undefined;
  let failingRemove: RegExp | undefined;
  const backend: RecoveryBackend & {
    files: Map<string, Uint8Array>;
    failPut: (name: RegExp | undefined) => void;
    failGet: (name: RegExp | undefined) => void;
    failRemove: (name: RegExp | undefined) => void;
  } = {
    files,
    failPut(name) {
      failing = name;
    },
    failGet(name) {
      failingGet = name;
    },
    failRemove(name) {
      failingRemove = name;
    },
    async put(name, bytes) {
      if (failing?.test(name)) {
        throw new Error("disk full");
      }
      files.set(name, bytes.slice());
    },
    async get(name) {
      if (failingGet?.test(name)) {
        throw new Error("I/O error");
      }
      return files.get(name)?.slice() ?? null;
    },
    async size(name) {
      if (failingGet?.test(name)) {
        throw new Error("I/O error");
      }
      return files.get(name)?.length ?? null;
    },
    async remove(name) {
      if (failingRemove?.test(name)) {
        throw new Error("I/O error");
      }
      files.delete(name);
    },
    async names() {
      return [...files.keys()];
    },
  };
  return backend;
}

const info = (fileName = "a.pdf") => ({ fileName, edits: 2, pageCount: 3, owner: "tab-1" });
const bytes = (...values: number[]) => new Uint8Array(values);
const dataNames = (b: { files: Map<string, Uint8Array> }) =>
  [...b.files.keys()].filter((n) => n.startsWith("snapshot-"));

describe("documentKey", () => {
  const file = { name: "a.pdf", size: 200_000, lastModified: 1000 };
  const original = new Uint8Array(200_000).map((_, i) => i % 251);

  it("is the same for the same file", async () => {
    expect(await documentKey(file, original)).toBe(await documentKey(file, original.slice()));
  });

  it("changes with the name, size, time or the start or end of the content", async () => {
    const base = await documentKey(file, original);
    expect(await documentKey({ ...file, name: "b.pdf" }, original)).not.toBe(base);
    expect(await documentKey({ ...file, size: 1 }, original)).not.toBe(base);
    expect(await documentKey({ ...file, lastModified: 2 }, original)).not.toBe(base);
    const head = original.slice();
    head[10] = (head[10] ?? 0) ^ 1;
    expect(await documentKey(file, head)).not.toBe(base);
    const tail = original.slice();
    tail[tail.length - 10] = (tail.at(-10) ?? 0) ^ 1;
    expect(await documentKey(file, tail)).not.toBe(base);
  });

  it("works for files shorter than the sampled parts", async () => {
    expect(await documentKey(file, bytes(1, 2, 3))).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("recovery store", () => {
  let backend: ReturnType<typeof fakeBackend>;
  let store: RecoveryStore;
  let clock: number;
  /** The tabs that are open right now. */
  let open: Set<string>;
  const make = (b = backend) =>
    createRecoveryStore({ backend: b, now: () => clock++, liveOwners: async () => open });
  beforeEach(() => {
    backend = fakeBackend();
    clock = 1_000_000;
    open = new Set();
    store = make();
  });
  /** The bytes of a tab's snapshot of a document, as Restore would read them. */
  async function bytesOf(key: string, owner = "tab-1") {
    const record = (await store.list()).find((r) => r.key === key && r.owner === owner);
    if (!record) {
      return null;
    }
    const read = await store.read(record);
    return read.status === "ok" ? [...read.bytes] : null;
  }

  it("gives back what was kept, with its note", async () => {
    expect(await store.save("k1", bytes(1, 2, 3), info())).toBe("saved");
    const [record] = await store.list();
    expect(record).toMatchObject({ key: "k1", fileName: "a.pdf", edits: 2, pageCount: 3 });
    const read = await store.read(record as RecoveryRecord);
    expect(read.status === "ok" && [...read.bytes]).toEqual([1, 2, 3]);
  });

  it("replaces a document's earlier snapshot and leaves no old bytes behind", async () => {
    await store.save("k1", bytes(1), info());
    await store.save("k1", bytes(2, 2), info());
    expect(await bytesOf("k1")).toEqual([2, 2]);
    expect(dataNames(backend)).toHaveLength(1);
  });

  it("offers nothing for a document it holds no snapshot for (identity mismatch)", async () => {
    await store.save("k1", bytes(1), info());
    expect(await store.offers("someone-else")).toEqual([]);
  });

  it("deletes a corrupt snapshot instead of offering it", async () => {
    await store.save("k1", bytes(1, 2, 3, 4), info());
    const [name] = dataNames(backend);
    // Same length, one byte changed: only the hash can tell.
    backend.files.set(name as string, bytes(1, 2, 3, 5));
    expect(await store.offers("k1")).toEqual([]);
    expect(await store.list()).toEqual([]);
    expect(dataNames(backend)).toEqual([]);
  });

  it("doesn't list a snapshot that was cut short", async () => {
    await store.save("k1", bytes(1, 2, 3, 4), info());
    const [name] = dataNames(backend);
    backend.files.set(name as string, bytes(1, 2));
    expect(await store.list()).toEqual([]);
  });

  it("checks the bytes' hash before listing, not just their length", async () => {
    await store.save("k1", bytes(1, 2, 3, 4), info());
    const damaged = dataNames(backend)[0] as string;
    await store.save("k2", bytes(5, 6), info("b.pdf"));
    backend.files.set(damaged, bytes(1, 2, 3, 9));
    expect((await store.list()).map((r) => r.key)).toEqual(["k2"]);
    // Gone from the store for good, bytes included.
    expect(backend.files.has(damaged)).toBe(false);
  });

  it("ignores a damaged index", async () => {
    await store.save("k1", bytes(1), info());
    backend.files.set("index.json", new TextEncoder().encode("{not json"));
    expect(await store.list()).toEqual([]);
  });

  it("keeps the earlier snapshot when writing the new one fails part-way", async () => {
    await store.save("k1", bytes(1), info());
    backend.failPut(/^snapshot-/);
    await expect(store.save("k1", bytes(9, 9), info())).rejects.toThrow();
    backend.failPut(undefined);
    expect(await bytesOf("k1")).toEqual([1]);
    backend.failPut(/^index/);
    await expect(store.save("k1", bytes(7, 7, 7), info())).rejects.toThrow();
    backend.failPut(undefined);
    // The index never switched to the new bytes, so the old snapshot is still the whole one.
    expect(await bytesOf("k1")).toEqual([1]);
  });

  it("cleans up bytes a crash left without an index entry, once they are old", async () => {
    backend.files.set("snapshot-0-orphan.pdf", bytes(1));
    await store.save("k1", bytes(1), info());
    expect(dataNames(backend)).toHaveLength(1);
    expect(backend.files.has("snapshot-0-orphan.pdf")).toBe(false);
  });

  it("leaves very recent unlisted bytes alone (another tab may be mid-write)", async () => {
    const recent = `snapshot-${clock.toString(36)}-other.pdf`;
    backend.files.set(recent, bytes(1));
    await store.save("k1", bytes(1), info());
    expect(backend.files.has(recent)).toBe(true);
  });

  // Changed from the shared-slot version: those snapshots all had one owner, which is now an
  // open tab and so is never evicted. Each belongs to a tab that is gone here.
  it("keeps only the most recent documents, dropping the oldest of tabs that are gone", async () => {
    for (let i = 1; i <= 7; i++) {
      await store.save(`k${i}`, bytes(i), { ...info(`${i}.pdf`), owner: `gone-${i}` });
    }
    const keys = (await store.list()).map((r) => r.key);
    expect(keys).toEqual(["k7", "k6", "k5", "k4", "k3"]);
    expect(dataNames(backend)).toHaveLength(5);
  });

  it("never evicts the snapshot of a tab that is still open", async () => {
    open = new Set(["live-1"]);
    await store.save("k1", bytes(1), { ...info(), owner: "live-1" });
    for (let i = 2; i <= 8; i++) {
      await store.save(`k${i}`, bytes(i), { ...info(), owner: `gone-${i}` });
    }
    const keys = (await store.list()).map((r) => r.key);
    expect(keys).toContain("k1");
    expect(keys).toHaveLength(5);
  });

  it("skips a snapshot over the size limit", async () => {
    const small = createRecoveryStore({ backend, maxBytes: 3 });
    expect(await small.save("k1", bytes(1, 2, 3, 4), info())).toBe("too-large");
    expect(await small.list()).toEqual([]);
    expect(backend.files.size).toBe(0);
  });

  it("removes one owner's snapshot, or all", async () => {
    await store.save("k1", bytes(1), info());
    await store.save("k2", bytes(2), info());
    expect(await store.remove("k1", "tab-1")).toBe(true);
    expect((await store.list()).map((r) => r.key)).toEqual(["k2"]);
    await store.clear();
    expect(await store.list()).toEqual([]);
    expect(dataNames(backend)).toEqual([]);
  });

  describe("one snapshot per editing session", () => {
    const tabA = { ...info(), owner: "tab-a" };
    const tabB = { ...info(), owner: "tab-b" };

    it("keeps two tabs' snapshots of the same PDF apart", async () => {
      await store.save("doc", bytes(1), tabA);
      await store.save("doc", bytes(2, 2), tabB);
      expect(await bytesOf("doc", "tab-a")).toEqual([1]);
      expect(await bytesOf("doc", "tab-b")).toEqual([2, 2]);
      expect(dataNames(backend)).toHaveLength(2);
      await store.save("doc", bytes(3), tabB);
      expect(await bytesOf("doc", "tab-a")).toEqual([1]);
    });

    it("lets tab B save or discard without touching tab A's snapshot", async () => {
      open = new Set(["tab-a", "tab-b"]);
      await store.save("doc", bytes(1), tabA);
      await store.save("doc", bytes(2), tabB);
      expect(await store.remove("doc", "tab-b")).toBe(true);
      expect(await bytesOf("doc", "tab-a")).toEqual([1]);
      expect(await bytesOf("doc", "tab-b")).toBeNull();
    });

    it("doesn't offer or discard a snapshot whose tab is open", async () => {
      open = new Set(["tab-a"]);
      await store.save("doc", bytes(1), tabA);
      expect(await store.offers("doc")).toEqual([]);
      expect(await store.offers()).toEqual([]);
      const [record] = await store.list();
      expect(await store.discard(record as RecoveryRecord)).toBe("in-use");
      expect(await bytesOf("doc", "tab-a")).toEqual([1]);
      // Once the tab is gone it is offered, and can be discarded.
      open = new Set();
      expect((await store.offers("doc")).map((r) => r.owner)).toEqual(["tab-a"]);
      expect(await store.discard(record as RecoveryRecord)).toBe("discarded");
      expect(await store.list()).toEqual([]);
      expect(dataNames(backend)).toEqual([]);
    });

    it("offers only the newest of several dead tabs' snapshots of one document", async () => {
      await store.save("doc", bytes(1), tabA);
      await store.save("doc", bytes(2), tabB);
      await store.save("other", bytes(3), { ...info("o.pdf"), owner: "tab-c" });
      const offered = await store.offers("doc");
      expect(offered.map((r) => r.owner)).toEqual(["tab-b"]);
      expect((await store.offers()).map((r) => r.key).sort()).toEqual(["doc", "other"]);
    });

    it("does nothing when the version shown has changed or vanished", async () => {
      await store.save("doc", bytes(1), tabA);
      const [shown] = await store.offers("doc");
      // The tab's snapshot is replaced (a newer one under the same owner) after it was shown.
      await store.save("doc", bytes(9, 9), tabA);
      expect((await store.read(shown as RecoveryRecord)).status).toBe("changed");
      expect(await store.claim(shown as RecoveryRecord, "tab-me")).toBe("changed");
      expect(await store.discard(shown as RecoveryRecord)).toBe("changed");
      // The newer snapshot is untouched and still belongs to its tab.
      expect(await bytesOf("doc", "tab-a")).toEqual([9, 9]);
      await store.remove("doc", "tab-a");
      expect((await store.read(shown as RecoveryRecord)).status).toBe("changed");
    });

    it("moves a restored snapshot to the restoring tab, which then protects it", async () => {
      await store.save("doc", bytes(1, 2), tabA);
      const [shown] = await store.offers("doc");
      expect(await store.claim(shown as RecoveryRecord, "tab-me")).toBe("claimed");
      open = new Set(["tab-me"]);
      expect(await bytesOf("doc", "tab-me")).toEqual([1, 2]);
      expect(await bytesOf("doc", "tab-a")).toBeNull();
      // It is the restoring tab's live work now: not offered again, and not discardable.
      expect(await store.offers("doc")).toEqual([]);
      const [mine] = await store.list();
      expect(await store.discard(mine as RecoveryRecord)).toBe("in-use");
      // Saving removes it.
      expect(await store.remove("doc", "tab-me")).toBe(true);
      expect(dataNames(backend)).toEqual([]);
    });

    it("lets only one of two tabs restore the same offered snapshot", async () => {
      await store.save("doc", bytes(1, 2), tabA);
      // Both tabs were shown (and read) the same version before either restored it.
      const [shownToMe] = await store.offers("doc");
      const [shownToOther] = await store.offers("doc");
      expect((await store.read(shownToMe as RecoveryRecord)).status).toBe("ok");
      expect((await store.read(shownToOther as RecoveryRecord)).status).toBe("ok");
      const [first, second] = await Promise.all([
        store.claim(shownToMe as RecoveryRecord, "tab-me"),
        store.claim(shownToOther as RecoveryRecord, "tab-other"),
      ]);
      expect([first, second]).toEqual(["claimed", "changed"]);
      open = new Set(["tab-me", "tab-other"]);
      // The winner's copy is kept whole; the loser restored nothing and removed nothing.
      expect(await bytesOf("doc", "tab-me")).toEqual([1, 2]);
      expect((await store.list()).map((r) => r.owner)).toEqual(["tab-me"]);
      // The winning tab can claim it again (a retry after its open failed).
      const [mine] = await store.list();
      expect(await store.claim(mine as RecoveryRecord, "tab-me")).toBe("claimed");
      expect(await store.claim(mine as RecoveryRecord, "tab-other")).toBe("changed");
      expect(await bytesOf("doc", "tab-me")).toEqual([1, 2]);
    });

    it("gives two store instances with the same clock different file names", async () => {
      const a = createRecoveryStore({ backend, now: () => 5 });
      const b = createRecoveryStore({ backend, now: () => 5 });
      await a.save("doc", bytes(1), tabA);
      await b.save("doc", bytes(2), tabB);
      expect(new Set(dataNames(backend)).size).toBe(2);
      expect((await a.list()).length).toBe(2);
    });
  });

  describe("a read that fails is not corruption", () => {
    it("leaves everything alone when the index can't be read", async () => {
      await store.save("k1", bytes(1), info());
      const before = new Map(backend.files);
      backend.failGet(/^index/);
      await expect(store.list()).rejects.toThrow();
      await expect(store.offers()).rejects.toThrow();
      await expect(store.save("k2", bytes(2), info("b.pdf"))).rejects.toThrow();
      backend.failGet(undefined);
      // Index untouched, and the earlier snapshot's bytes too (the new one's only written
      // after the index read succeeds, so there is none).
      expect(backend.files.get("index.json")).toEqual(before.get("index.json"));
      expect(await bytesOf("k1")).toEqual([1]);
      expect(dataNames(backend)).toHaveLength(1);
    });

    it("neither offers nor deletes a snapshot whose bytes can't be read", async () => {
      await store.save("k1", bytes(1, 2), info());
      backend.failGet(/^snapshot-/);
      expect(await store.list()).toEqual([]);
      expect(await store.offers("k1")).toEqual([]);
      backend.failGet(undefined);
      expect(await bytesOf("k1")).toEqual([1, 2]);
    });

    it("reports read as failed (not damaged) and keeps the snapshot", async () => {
      await store.save("k1", bytes(1, 2), info());
      const [record] = await store.list();
      backend.failGet(/^snapshot-/);
      await expect(store.read(record as RecoveryRecord)).rejects.toThrow();
      backend.failGet(undefined);
      expect((await store.read(record as RecoveryRecord)).status).toBe("ok");
    });
  });

  describe("removing a copy for good", () => {
    it("deletes the bytes first, so they are gone even if the index can't be written", async () => {
      await store.save("k1", bytes(1), info());
      backend.failPut(/^index/);
      expect(await store.remove("k1", "tab-1")).toBe(true);
      backend.failPut(undefined);
      expect(dataNames(backend)).toEqual([]);
      expect(await store.list()).toEqual([]);
    });

    it("retries once, then marks a copy it can't delete, which is never offered again", async () => {
      await store.save("k1", bytes(1), info());
      backend.failRemove(/^snapshot-/);
      expect(await store.remove("k1", "tab-1")).toBe(true);
      expect(await store.list()).toEqual([]);
      expect(await store.offers("k1")).toEqual([]);
      expect(dataNames(backend)).toHaveLength(1);
      // The next operation that works finishes the job.
      backend.failRemove(undefined);
      expect(await store.list()).toEqual([]);
      expect(dataNames(backend)).toEqual([]);
      expect([...backend.files.keys()].filter((n) => n.startsWith("deleted-"))).toEqual([]);
    });

    it("says so when it can neither delete nor mark", async () => {
      await store.save("k1", bytes(1), info());
      backend.failRemove(/^snapshot-/);
      backend.failPut(/^deleted-/);
      expect(await store.remove("k1", "tab-1")).toBe(false);
    });

    it("still deletes what it wrote when the index can't be read", async () => {
      await store.save("k1", bytes(1), info());
      backend.failGet(/^index/);
      expect(await store.remove("k1", "tab-1")).toBe(true);
      backend.failGet(undefined);
      expect(await store.list()).toEqual([]);
    });
  });

  describe("two places for copies", () => {
    it("offers, restores and removes a copy kept in the older place too", async () => {
      const old = fakeBackend();
      const oldStore = make(old);
      await oldStore.save("doc", bytes(4, 5), { ...info(), owner: "gone" });
      const both = combineStores([store, oldStore]);
      const [shown] = await both.offers("doc");
      expect(shown?.owner).toBe("gone");
      const read = await both.read(shown as RecoveryRecord);
      expect(read.status === "ok" && [...read.bytes]).toEqual([4, 5]);
      expect(await both.claim(shown as RecoveryRecord, "tab-me")).toBe("claimed");
      // This tab's next snapshot goes to the first place and supersedes the old one.
      await both.save("doc", bytes(6), { ...info(), owner: "tab-me" });
      expect(await oldStore.list()).toEqual([]);
      expect(dataNames(backend)).toHaveLength(1);
    });
  });
});

describe("two tabs sharing one backend", () => {
  /** A backend that lets other work run between steps, as two real tabs would. */
  function slow(backend: RecoveryBackend): RecoveryBackend {
    const tick = () => new Promise<void>((r) => setTimeout(r, 1));
    return {
      put: async (n, b) => {
        await tick();
        return backend.put(n, b);
      },
      get: async (n) => {
        await tick();
        return backend.get(n);
      },
      size: (n) => backend.size(n),
      remove: async (n) => {
        await tick();
        return backend.remove(n);
      },
      names: async () => {
        await tick();
        return backend.names();
      },
    };
  }
  /** A lock like navigator.locks: one holder at a time, across both stores. */
  function sharedLock() {
    let tail: Promise<unknown> = Promise.resolve();
    return <T>(task: () => Promise<T>): Promise<T> => {
      const run = tail.then(task, task);
      tail = run.catch(() => undefined);
      return run;
    };
  }

  it("loses nothing when both save at once, with the cross-tab lock", async () => {
    const shared = fakeBackend();
    const exclusive = sharedLock();
    const a = createRecoveryStore({ backend: slow(shared), exclusive });
    const b = createRecoveryStore({ backend: slow(shared), exclusive });
    await Promise.all([
      a.save("k1", bytes(1), info("a.pdf")),
      b.save("k2", bytes(2), info("b.pdf")),
    ]);
    expect((await a.list()).map((r) => r.key).sort()).toEqual(["k1", "k2"]);
  });

  it("would lose one without it (so the lock is what protects the index)", async () => {
    const shared = fakeBackend();
    const direct = <T>(task: () => Promise<T>) => task();
    const a = createRecoveryStore({ backend: slow(shared), exclusive: direct });
    const b = createRecoveryStore({ backend: slow(shared), exclusive: direct });
    await Promise.all([
      a.save("k1", bytes(1), info("a.pdf")),
      b.save("k2", bytes(2), info("b.pdf")),
    ]);
    expect((await a.list()).length).toBeLessThan(2);
  });
});

describe("recovery controller", () => {
  let backend: ReturnType<typeof fakeBackend>;
  let store: RecoveryStore;
  const doc = { key: "k1", fileName: "a.pdf", pageCount: 3, edits: 1 };
  const flush = async () => {
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(0);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    backend = fakeBackend();
    store = createRecoveryStore({ backend });
  });
  afterEach(() => vi.useRealTimers());

  const controller = (onTooLarge?: () => void) =>
    createRecoveryController({ store: async () => store, owner: "tab-1", onTooLarge });

  it("writes a snapshot after an edit, once, however many edits came together", async () => {
    const take = vi.fn(async () => bytes(1, 2, 3));
    const c = controller();
    c.noteEdit(doc, take);
    c.noteEdit({ ...doc, edits: 2 }, take);
    c.noteEdit({ ...doc, edits: 3 }, take);
    await vi.advanceTimersByTimeAsync(999);
    expect(take).not.toHaveBeenCalled();
    await flush();
    expect(take).toHaveBeenCalledTimes(1);
    expect((await store.list())[0]?.edits).toBe(3);
  });

  it("removes the snapshot once the document is saved", async () => {
    const c = controller();
    c.noteEdit(doc, async () => bytes(1));
    await flush();
    expect(await store.list()).toHaveLength(1);
    await c.forget("k1");
    expect(await store.list()).toEqual([]);
    expect(dataNames(backend)).toEqual([]);
  });

  it("doesn't bring a snapshot back when the save came while bytes were being read", async () => {
    const c = controller();
    let release: (b: Uint8Array) => void = () => {};
    c.noteEdit(doc, () => new Promise((resolve) => (release = resolve)));
    await vi.advanceTimersByTimeAsync(1000);
    await c.forget("k1");
    release(bytes(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(await store.list()).toEqual([]);
  });

  it("lets a snapshot being written finish before cancel resolves, so a claim after it is kept", async () => {
    // A dead tab's copy of the same document, about to be restored here.
    await store.save("k1", bytes(7), { fileName: "a.pdf", edits: 4, pageCount: 3, owner: "tab-0" });
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    const slow: RecoveryStore = {
      ...store,
      save: async (...args) => {
        await gate;
        return store.save(...args);
      },
    };
    const c = createRecoveryController({ store: async () => slow, owner: "tab-1" });
    c.noteEdit(doc, async () => bytes(1));
    await flush();
    // This tab's snapshot is being written when Restore begins.
    let cancelled = false;
    const cancelling = c.cancel().then(() => {
      cancelled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(cancelled).toBe(false);
    open();
    await cancelling;
    const dead = (await store.list()).find((r) => r.owner === "tab-0");
    expect(await store.claim(dead as RecoveryRecord, "tab-1")).toBe("claimed");
    await vi.advanceTimersByTimeAsync(2000);
    // Nothing landed after the claim: the restored version is this tab's only copy.
    const [mine, ...rest] = await store.list();
    expect(rest).toEqual([]);
    expect(mine?.owner).toBe("tab-1");
    const kept = await store.read(mine as RecoveryRecord);
    expect(kept.status === "ok" && [...kept.bytes]).toEqual([7]);
  });

  /** The app's busy flag and its wait, as App wires them. */
  function busyApp() {
    const app = { busy: false };
    const untilIdle = async () => {
      while (app.busy) {
        await new Promise((r) => setTimeout(r, 100));
      }
    };
    return { app, untilIdle };
  }

  it("keeps a claimed copy when an edit running as Restore began finishes during the claim", async () => {
    await store.save("k1", bytes(7), { fileName: "a.pdf", edits: 4, pageCount: 3, owner: "tab-0" });
    const { app, untilIdle } = busyApp();
    const take = vi.fn(async () => bytes(1));
    const c = createRecoveryController({
      store: async () => store,
      owner: "tab-1",
      whenIdle: untilIdle,
    });
    // An edit is running when Restore starts.
    app.busy = true;
    // Restore: wait for it, then take the busy flag in the same step, then cancel.
    const restoring = (async () => {
      await untilIdle();
      app.busy = true;
      await c.cancel();
      const dead = (await store.list()).find((r) => r.owner === "tab-0");
      return store.claim(dead as RecoveryRecord, "tab-1");
    })();
    await vi.advanceTimersByTimeAsync(300);
    // The edit finishes and notes its snapshot just before Restore takes the flag.
    c.noteEdit(doc, take);
    app.busy = false;
    await vi.advanceTimersByTimeAsync(300);
    expect(await restoring).toBe("claimed");
    // Opening takes a while; the snapshot's timer fires meanwhile and waits for the flag.
    await vi.advanceTimersByTimeAsync(3000);
    app.busy = false;
    await vi.advanceTimersByTimeAsync(3000);
    expect(take).not.toHaveBeenCalled();
    const [mine, ...rest] = await store.list();
    expect(rest).toEqual([]);
    expect(mine?.owner).toBe("tab-1");
    const kept = await store.read(mine as RecoveryRecord);
    expect(kept.status === "ok" && [...kept.bytes]).toEqual([7]);
  });

  it("doesn't wait, in cancel, for a snapshot that is waiting for the app to be idle", async () => {
    const { app, untilIdle } = busyApp();
    const take = vi.fn(async () => bytes(1));
    const c = createRecoveryController({
      store: async () => store,
      owner: "tab-1",
      whenIdle: untilIdle,
    });
    c.noteEdit(doc, take);
    app.busy = true;
    await flush();
    // The snapshot is waiting on the flag the caller holds: cancel must not wait for it.
    let cancelled = false;
    void c.cancel().then(() => {
      cancelled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(cancelled).toBe(true);
    app.busy = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(take).not.toHaveBeenCalled();
    expect(await store.list()).toEqual([]);
  });

  it("waits for the app's current task before reading the bytes", async () => {
    let busy = true;
    const take = vi.fn(async () => bytes(1));
    const c = createRecoveryController({
      store: async () => store,
      owner: "tab-1",
      whenIdle: async () => {
        while (busy) {
          await new Promise((r) => setTimeout(r, 100));
        }
      },
    });
    c.noteEdit(doc, take);
    await flush();
    await vi.advanceTimersByTimeAsync(2000);
    expect(take).not.toHaveBeenCalled();
    busy = false;
    await vi.advanceTimersByTimeAsync(200);
    expect(take).toHaveBeenCalledTimes(1);
    expect(await store.list()).toHaveLength(1);
  });

  it("doesn't read bytes for a snapshot called off while it waited for the task", async () => {
    let release: () => void = () => {};
    const take = vi.fn(async () => bytes(1));
    const c = createRecoveryController({
      store: async () => store,
      owner: "tab-1",
      whenIdle: () => new Promise<void>((r) => (release = r)),
    });
    c.noteEdit(doc, take);
    await flush();
    c.cancel();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(take).not.toHaveBeenCalled();
  });

  it("cancels a snapshot that hasn't started", async () => {
    const take = vi.fn(async () => bytes(1));
    const c = controller();
    c.noteEdit(doc, take);
    await c.forget("k1");
    await flush();
    expect(take).not.toHaveBeenCalled();
  });

  it("cancels a waiting snapshot when asked, keeping what is already stored", async () => {
    const c = controller();
    c.noteEdit(doc, async () => bytes(1));
    await flush();
    const take = vi.fn(async () => bytes(2));
    c.noteEdit({ ...doc, edits: 2 }, take);
    c.cancel();
    await flush();
    expect(take).not.toHaveBeenCalled();
    expect((await store.list())[0]?.edits).toBe(1);
  });

  it("carries on when the bytes can't be read", async () => {
    const c = controller();
    c.noteEdit(doc, async () => {
      throw new Error("can't be saved incrementally");
    });
    await flush();
    expect(await store.list()).toEqual([]);
  });

  it("says when a document is too big to keep", async () => {
    store = createRecoveryStore({ backend, maxBytes: 1 });
    const tooLarge = vi.fn();
    const c = controller(tooLarge);
    c.noteEdit(doc, async () => bytes(1, 2));
    await flush();
    expect(tooLarge).toHaveBeenCalledWith(doc);
  });
});

describe("snapshotBlocker", () => {
  const base = {
    redacted: false,
    security: { encrypted: false, pending: "none" },
  } as Parameters<typeof snapshotBlocker>[0];

  it("allows an ordinary document", () => {
    expect(snapshotBlocker(base)).toBeNull();
  });

  it("keeps nothing of a password-protected file, a redacted one or a pending password change", () => {
    expect(snapshotBlocker({ ...base, security: { ...base.security, encrypted: true } })).toBe(
      "password-protected",
    );
    expect(snapshotBlocker({ ...base, redacted: true })).toBe("redacted");
    expect(snapshotBlocker({ ...base, security: { ...base.security, pending: "protect" } })).toBe(
      "password-change",
    );
  });
});
