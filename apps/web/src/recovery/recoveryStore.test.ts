// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRecoveryController, snapshotBlocker } from "./recoveryController";
import {
  createRecoveryStore,
  documentKey,
  type RecoveryBackend,
  type RecoveryStore,
} from "./recoveryStore";

/** An in-memory backend that can be told to fail, like a full disk or a crash. */
function fakeBackend() {
  const files = new Map<string, Uint8Array>();
  let failing: RegExp | undefined;
  const backend: RecoveryBackend & {
    files: Map<string, Uint8Array>;
    failPut: (name: RegExp | undefined) => void;
  } = {
    files,
    failPut(name) {
      failing = name;
    },
    async put(name, bytes) {
      if (failing?.test(name)) throw new Error("disk full");
      files.set(name, bytes.slice());
    },
    async get(name) {
      return files.get(name)?.slice() ?? null;
    },
    async size(name) {
      return files.get(name)?.length ?? null;
    },
    async remove(name) {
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
    tail[tail.length - 10] = (tail[tail.length - 10] ?? 0) ^ 1;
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
  beforeEach(() => {
    backend = fakeBackend();
    clock = 1_000_000;
    store = createRecoveryStore({ backend, now: () => clock++ });
  });

  it("gives back what was kept, with its note", async () => {
    expect(await store.save("k1", bytes(1, 2, 3), info())).toBe("saved");
    const loaded = await store.load("k1");
    expect([...(loaded?.bytes ?? [])]).toEqual([1, 2, 3]);
    expect(loaded?.record).toMatchObject({ key: "k1", fileName: "a.pdf", edits: 2, pageCount: 3 });
    expect((await store.list()).map((r) => r.key)).toEqual(["k1"]);
  });

  it("replaces a document's earlier snapshot and leaves no old bytes behind", async () => {
    await store.save("k1", bytes(1), info());
    await store.save("k1", bytes(2, 2), info());
    expect([...((await store.load("k1"))?.bytes ?? [])]).toEqual([2, 2]);
    expect(dataNames(backend)).toHaveLength(1);
  });

  it("offers nothing for a document it holds no snapshot for (identity mismatch)", async () => {
    await store.save("k1", bytes(1), info());
    expect(await store.load("someone-else")).toBeNull();
    expect(await store.record("someone-else")).toBeNull();
  });

  it("deletes a corrupt snapshot instead of offering it", async () => {
    await store.save("k1", bytes(1, 2, 3, 4), info());
    const [name] = dataNames(backend);
    // Same length, one byte changed: only the hash can tell.
    backend.files.set(name as string, bytes(1, 2, 3, 5));
    expect(await store.load("k1")).toBeNull();
    expect(await store.list()).toEqual([]);
    expect(dataNames(backend)).toEqual([]);
  });

  it("doesn't list a snapshot that was cut short", async () => {
    await store.save("k1", bytes(1, 2, 3, 4), info());
    const [name] = dataNames(backend);
    backend.files.set(name as string, bytes(1, 2));
    expect(await store.list()).toEqual([]);
    expect(await store.load("k1")).toBeNull();
  });

  it("checks the bytes' hash before listing, not just their length", async () => {
    await store.save("k1", bytes(1, 2, 3, 4), info());
    await store.save("k2", bytes(5, 6), info("b.pdf"));
    const names = dataNames(backend);
    const damaged = names.find((n) => n.endsWith("-k1.pdf")) as string;
    backend.files.set(damaged, bytes(1, 2, 3, 9));
    expect((await store.list()).map((r) => r.key)).toEqual(["k2"]);
    // Gone from the store for good, bytes included.
    expect(backend.files.has(damaged)).toBe(false);
    expect(await store.load("k1")).toBeNull();
  });

  it("doesn't give out a note for a snapshot whose bytes changed", async () => {
    await store.save("k1", bytes(1, 2, 3, 4), info());
    backend.files.set(dataNames(backend)[0] as string, bytes(4, 3, 2, 1));
    expect(await store.record("k1")).toBeNull();
    expect(dataNames(backend)).toEqual([]);
  });

  it("ignores a damaged index", async () => {
    await store.save("k1", bytes(1), info());
    backend.files.set("index.json", new TextEncoder().encode("{not json"));
    expect(await store.list()).toEqual([]);
    expect(await store.load("k1")).toBeNull();
  });

  it("keeps the earlier snapshot when writing the new one fails part-way", async () => {
    await store.save("k1", bytes(1), info());
    backend.failPut(/^snapshot-/);
    await expect(store.save("k1", bytes(9, 9), info())).rejects.toThrow();
    backend.failPut(undefined);
    expect([...((await store.load("k1"))?.bytes ?? [])]).toEqual([1]);
    backend.failPut(/^index/);
    await expect(store.save("k1", bytes(7, 7, 7), info())).rejects.toThrow();
    backend.failPut(undefined);
    // The index never switched to the new bytes, so the old snapshot is still the whole one.
    expect([...((await store.load("k1"))?.bytes ?? [])]).toEqual([1]);
  });

  it("cleans up bytes a crash left without an index entry, once they are old", async () => {
    backend.files.set("snapshot-0-0-orphan.pdf", bytes(1));
    await store.save("k1", bytes(1), info());
    expect(dataNames(backend)).toHaveLength(1);
    expect(backend.files.has("snapshot-0-0-orphan.pdf")).toBe(false);
  });

  it("leaves very recent unlisted bytes alone (another tab may be mid-write)", async () => {
    const recent = `snapshot-${clock.toString(36)}-0-other.pdf`;
    backend.files.set(recent, bytes(1));
    await store.save("k1", bytes(1), info());
    expect(backend.files.has(recent)).toBe(true);
  });

  it("keeps only the most recent documents", async () => {
    for (let i = 1; i <= 7; i++) await store.save(`k${i}`, bytes(i), info(`${i}.pdf`));
    const keys = (await store.list()).map((r) => r.key);
    expect(keys).toEqual(["k7", "k6", "k5", "k4", "k3"]);
    expect(dataNames(backend)).toHaveLength(5);
  });

  it("skips a snapshot over the size limit", async () => {
    const small = createRecoveryStore({ backend, maxBytes: 3 });
    expect(await small.save("k1", bytes(1, 2, 3, 4), info())).toBe("too-large");
    expect(await small.list()).toEqual([]);
    expect(backend.files.size).toBe(0);
  });

  it("removes one snapshot, or all", async () => {
    await store.save("k1", bytes(1), info());
    await store.save("k2", bytes(2), info());
    await store.remove("k1");
    expect((await store.list()).map((r) => r.key)).toEqual(["k2"]);
    await store.clear();
    expect(await store.list()).toEqual([]);
    expect(dataNames(backend)).toEqual([]);
  });
});

describe("two tabs sharing one backend", () => {
  /** A backend that lets other work run between steps, as two real tabs would. */
  function slow(backend: RecoveryBackend): RecoveryBackend {
    const tick = () => new Promise<void>((r) => setTimeout(r, 1));
    return {
      put: async (n, b) => (await tick(), backend.put(n, b)),
      get: async (n) => (await tick(), backend.get(n)),
      size: (n) => backend.size(n),
      remove: async (n) => (await tick(), backend.remove(n)),
      names: async () => (await tick(), backend.names()),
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
