// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Crash recovery: a copy of the unsaved work, kept on this device only, so a crash, a closed
// tab or a killed app doesn't lose it. This file holds the rules (what's kept, for which
// document, how it's checked); where the bytes physically go is a `RecoveryBackend`
// (recoveryBackends.ts), so the rules can be tested with a plain in-memory one.
//
// A snapshot is the document's incremental save: the original file's bytes with the changes
// appended. It is never written to the user's own file, and never sent anywhere.

import { MAX_DOCUMENTS, MAX_SNAPSHOT_BYTES } from "./limits";

/** Where the bytes go. Names are plain file-like strings chosen by the store. */
export interface RecoveryBackend {
  /** Write (or replace) one entry. Must not leave a half-written entry if it fails. */
  put(name: string, bytes: Uint8Array): Promise<void>;
  /** The entry's bytes, or null when there is none. */
  get(name: string): Promise<Uint8Array | null>;
  /** The entry's size in bytes, or null when there is none (cheap: reads no content). */
  size(name: string): Promise<number | null>;
  /** Delete an entry. Deleting one that isn't there is fine. */
  remove(name: string): Promise<void>;
  /** Every entry's name. */
  names(): Promise<string[]>;
}

/** What the notice says about a snapshot. */
export interface RecoveryRecord {
  /**
   * Names this exact version of the snapshot (it changes with every write). Restore and
   * Discard act on the version the notice showed, and do nothing if this has moved on.
   */
  id: string;
  /** The document's identity (see documentKey). */
  key: string;
  fileName: string;
  /** When the snapshot was taken (milliseconds since 1970). */
  savedAt: number;
  /** How many edits had been made. */
  edits: number;
  pageCount: number;
  /**
   * The tab that owns it. A snapshot is one editing session's, so two tabs with the same file
   * open never share one; it is only offered once its tab is gone.
   */
  owner: string;
}

interface IndexEntry {
  /** `id` is not stored: it is `data`. */
  record: Omit<RecoveryRecord, "id">;
  /** The entry holding the snapshot's bytes. */
  data: string;
  bytes: number;
  /** SHA-256 of the snapshot's bytes, checked whenever it is read back. */
  sha256: string;
}

interface Index {
  version: 1;
  entries: IndexEntry[];
}

const INDEX = "index.json";
const DATA_PREFIX = "snapshot-";
/**
 * A marker file `deleted-<data name>`: the copy is to be deleted but couldn't be yet. A marked
 * entry is never offered, and is deleted by the next operation that works.
 */
const TOMBSTONE_PREFIX = "deleted-";

export { MAX_DOCUMENTS, MAX_SNAPSHOT_BYTES };

/** How much of the start and end of the file goes into its identity: 64 KiB each. */
const SAMPLE = 64 * 1024;

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
}

/**
 * Who a document is: its name, size and last-modified time, plus a hash of the first and last
 * 64 KiB of the ORIGINAL file (not of what's been edited since), so a different file that
 * happens to share a name isn't offered someone else's recovered work.
 */
export async function documentKey(
  file: { name: string; size: number; lastModified: number },
  original: Uint8Array,
): Promise<string> {
  const head = original.subarray(0, SAMPLE);
  const tail = original.subarray(Math.max(SAMPLE, original.length - SAMPLE));
  const samples = new Uint8Array(head.length + tail.length);
  samples.set(head, 0);
  samples.set(tail, head.length);
  const content = await sha256(samples);
  return sha256(
    new TextEncoder().encode(
      `${file.name}\0${file.size}\0${file.lastModified}\0${original.length}\0${content}`,
    ),
  );
}

export interface RecoveryStoreOptions {
  backend: RecoveryBackend;
  now?: () => number;
  maxDocuments?: number;
  maxBytes?: number;
  /**
   * Runs a task with every other tab's tasks held off. Defaults to a Web Lock shared by all
   * tabs of this site; where there are none, tabs are only serialised within themselves.
   */
  exclusive?: <T>(task: () => Promise<T>) => Promise<T>;
  /**
   * The tabs that are open right now, this one included (see recoveryTab.ts). A snapshot whose
   * tab is open is that tab's live work: not offered, not discarded, not evicted. Defaults to
   * none. May throw when it can't tell: the step is then skipped rather than guessed.
   */
  liveOwners?: () => Promise<ReadonlySet<string>>;
}

const LOCK_NAME = "pdfoctopus-recovery";

/** The default cross-tab lock: one holder at a time across all tabs, or none if unsupported. */
function webLockExclusive<T>(task: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks) {
    return task();
  }
  return locks.request(LOCK_NAME, task);
}

export type SnapshotOutcome = "saved" | "too-large";

export type ReadResult =
  | { status: "ok"; record: RecoveryRecord; bytes: Uint8Array }
  /** Another tab replaced or deleted it since it was shown. */
  | { status: "changed" }
  /** Its bytes were cut short or altered (it is deleted now). */
  | { status: "damaged" };

export interface RecoveryStore {
  /**
   * Keep this owner's snapshot of a document, replacing that owner's earlier one (and no one
   * else's). Beyond the limit, the oldest snapshots of tabs that are gone are dropped.
   */
  save(
    key: string,
    bytes: Uint8Array,
    info: { fileName: string; edits: number; pageCount: number; owner: string },
  ): Promise<SnapshotOutcome>;
  /** Every snapshot that is still whole, newest first, whoever owns it. */
  list(): Promise<RecoveryRecord[]>;
  /**
   * What to offer: whole snapshots whose tab is gone, the newest one per document (only for
   * `key` when given), newest first.
   */
  offers(key?: string): Promise<RecoveryRecord[]>;
  /** The bytes of exactly this version, as shown. Nothing is changed. */
  read(record: RecoveryRecord): Promise<ReadResult>;
  /**
   * Restore's first step: make this exact version `owner`'s, so it is protected from now on
   * (until a Save or an explicit discard). "changed" when it isn't that version any more, or
   * another open tab holds it (a tab may claim again what it already holds).
   */
  claim(record: RecoveryRecord, owner: string): Promise<"claimed" | "changed">;
  /** Discard exactly this version, only while its tab is gone. */
  discard(record: RecoveryRecord): Promise<"discarded" | "changed" | "in-use">;
  /**
   * Delete this owner's snapshot of a document (nobody else's). True once the copy is
   * confirmed gone or marked for deletion, so it can't be offered again.
   */
  remove(key: string, owner: string): Promise<boolean>;
  /** Delete everything. */
  clear(): Promise<void>;
}

function isIndex(value: unknown): value is Index {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const entries = (value as Index).entries;
  return (
    (value as Index).version === 1 &&
    Array.isArray(entries) &&
    entries.every(
      (e) =>
        typeof e?.data === "string" &&
        e.data.startsWith(DATA_PREFIX) &&
        typeof e.bytes === "number" &&
        typeof e.sha256 === "string" &&
        typeof e.record?.key === "string" &&
        typeof e.record.fileName === "string" &&
        typeof e.record.savedAt === "number" &&
        typeof e.record.edits === "number" &&
        typeof e.record.pageCount === "number" &&
        typeof e.record.owner === "string",
    )
  );
}

/** A name no other store instance can pick, even with the same clock. */
function uniqueSuffix(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
}

/** Try twice: a one-off failure shouldn't leave a copy behind that was meant to go. */
async function attempt(task: () => Promise<unknown>): Promise<boolean> {
  for (let i = 0; i < 2; i++) {
    try {
      await task();
      return true;
    } catch {
      // Tried again below.
    }
  }
  return false;
}

type Verdict =
  | { state: "whole"; bytes: Uint8Array }
  /** Read fine and wrong, or definitely not there. The only case that justifies deleting. */
  | { state: "corrupt" }
  /** The read itself failed: says nothing about the snapshot, so it is left alone. */
  | { state: "unreadable" };

export function createRecoveryStore(options: RecoveryStoreOptions): RecoveryStore {
  const { backend } = options;
  const now = options.now ?? Date.now;
  const maxDocuments = options.maxDocuments ?? MAX_DOCUMENTS;
  const maxBytes = options.maxBytes ?? MAX_SNAPSHOT_BYTES;
  const exclusive = options.exclusive ?? webLockExclusive;
  const liveOwners = options.liveOwners ?? (async () => new Set<string>());
  /** What this instance wrote (owner+key -> data name), to delete it even if the index can't be read. */
  const written = new Map<string, string>();
  const slot = (key: string, owner: string) => `${owner}\0${key}`;

  // One change at a time, in the order asked: a delete after a write must win, and two
  // read-modify-writes of the index mustn't cross. Every tab shares the one index file, so the
  // whole read, write and cleanup also holds a lock across tabs; otherwise two tabs could each
  // read the index, add their own entry and overwrite the other's.
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(
      () => exclusive(task),
      () => exclusive(task),
    );
    queue = run.catch(() => undefined);
    return run;
  }

  /**
   * The index, with entries marked for deletion left out. "Not there" and "damaged" give an
   * empty one; a read that FAILS throws, so no step carries on (and deletes or overwrites)
   * on the strength of something it couldn't read.
   */
  async function readIndex(): Promise<{ index: Index; marked: string[] }> {
    const raw = await backend.get(INDEX);
    let index: Index = { version: 1, entries: [] };
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(new TextDecoder().decode(raw));
        if (isIndex(parsed)) {
          index = parsed;
        }
      } catch {
        // Bytes that read fine but aren't an index: treated as empty.
      }
    }
    const marked = (await backend.names()).filter((n) => n.startsWith(TOMBSTONE_PREFIX));
    const gone = new Set(marked.map((n) => n.slice(TOMBSTONE_PREFIX.length)));
    index.entries = index.entries.filter((e) => !gone.has(e.data));
    return { index, marked };
  }

  async function writeIndex(index: Index): Promise<void> {
    await backend.put(INDEX, new TextEncoder().encode(JSON.stringify(index)));
  }

  /** Finish deletions that were marked earlier: the bytes first, then the marker. */
  async function settleMarked(marked: string[]): Promise<void> {
    for (const marker of marked) {
      if (await attempt(() => backend.remove(marker.slice(TOMBSTONE_PREFIX.length)))) {
        await attempt(() => backend.remove(marker));
      }
    }
  }

  /**
   * Delete data entries no index entry points to (left by a crash between the two steps).
   * Only ones older than a minute: another tab may have just written one and not yet switched
   * the index to it.
   */
  async function sweep(index: Index): Promise<void> {
    const used = new Set(index.entries.map((e) => e.data));
    for (const name of await backend.names()) {
      if (!name.startsWith(DATA_PREFIX) || used.has(name)) {
        continue;
      }
      const made = Number.parseInt(name.slice(DATA_PREFIX.length).split("-")[0] ?? "", 36);
      if (!Number.isFinite(made) || now() - made > 60_000) {
        await backend.remove(name);
      }
    }
  }

  const byNewest = (a: IndexEntry, b: IndexEntry) => b.record.savedAt - a.record.savedAt;
  const toRecord = (e: IndexEntry): RecoveryRecord => ({ ...e.record, id: e.data });
  const matches = (e: IndexEntry, r: RecoveryRecord) =>
    e.data === r.id && e.record.key === r.key && e.record.owner === r.owner;

  /** Reads the entry's bytes and checks them. */
  async function verify(e: IndexEntry): Promise<Verdict> {
    try {
      const size = await backend.size(e.data);
      if (size === null || size !== e.bytes) {
        return { state: "corrupt" };
      }
      const bytes = await backend.get(e.data);
      if (!bytes || bytes.length !== e.bytes || (await sha256(bytes)) !== e.sha256) {
        return { state: "corrupt" };
      }
      return { state: "whole", bytes };
    } catch {
      return { state: "unreadable" };
    }
  }

  /** Delete entries that are confirmed corrupt: out of the index first, then their bytes. */
  async function dropCorrupt(index: Index, bad: IndexEntry[]): Promise<void> {
    if (bad.length === 0) {
      return;
    }
    index.entries = index.entries.filter((e) => !bad.includes(e));
    await writeIndex(index);
    for (const e of bad) {
      await attempt(() => backend.remove(e.data));
    }
  }

  /** The entries that are whole. Confirmed-corrupt ones are deleted; unreadable ones are skipped. */
  async function wholeOnes(index: Index, from: IndexEntry[]): Promise<IndexEntry[]> {
    const whole: IndexEntry[] = [];
    const bad: IndexEntry[] = [];
    // One at a time, so only one snapshot's bytes are in memory at once. Hashing is async
    // (off the main thread), so the page stays responsive while this runs.
    for (const e of from) {
      const verdict = await verify(e);
      if (verdict.state === "whole") {
        whole.push(e);
      } else if (verdict.state === "corrupt") {
        bad.push(e);
      }
    }
    await dropCorrupt(index, bad);
    return whole;
  }

  return {
    save(key, bytes, info) {
      if (bytes.length > maxBytes) {
        return Promise.resolve("too-large");
      }
      return serial(async () => {
        const digest = await sha256(bytes);
        const { index, marked } = await readIndex();
        // Written under a new, unique name first. Only then does the index switch to it, so
        // a crash at any point leaves either the old snapshot or the new one whole.
        const data = `${DATA_PREFIX}${now().toString(36)}-${uniqueSuffix()}.pdf`;
        await backend.put(data, bytes);
        const own = (e: IndexEntry) => e.record.key === key && e.record.owner === info.owner;
        const previous = index.entries.filter(own);
        const kept = index.entries.filter((e) => !own(e));
        kept.push({
          record: { key, savedAt: now(), ...info },
          data,
          bytes: bytes.length,
          sha256: digest,
        });
        kept.sort(byNewest);
        // Over the limit: the oldest of the tabs that are gone go first. Work of an open tab
        // is never evicted (if it can't be told who is open, nothing is).
        const evicted: IndexEntry[] = [];
        try {
          const live = new Set(await liveOwners());
          live.add(info.owner);
          for (let i = kept.length - 1; i >= 0 && kept.length > maxDocuments; i--) {
            const e = kept[i] as IndexEntry;
            if (live.has(e.record.owner)) {
              continue;
            }
            kept.splice(i, 1);
            evicted.push(e);
          }
        } catch {
          // Can't tell who is open: keep everything for now.
        }
        index.entries = kept;
        await writeIndex(index);
        written.set(slot(key, info.owner), data);
        for (const old of [...previous, ...evicted]) {
          await attempt(() => backend.remove(old.data));
        }
        await settleMarked(marked);
        await sweep(index);
        return "saved" as const;
      });
    },

    list() {
      return serial(async () => {
        const { index, marked } = await readIndex();
        const whole = await wholeOnes(index, index.entries);
        await settleMarked(marked);
        return [...whole].sort(byNewest).map(toRecord);
      });
    },

    offers(key) {
      return serial(async () => {
        const { index } = await readIndex();
        const live = await liveOwners();
        const candidates = index.entries.filter(
          (e) => !live.has(e.record.owner) && (key === undefined || e.record.key === key),
        );
        const groups = new Map<string, IndexEntry[]>();
        for (const e of [...candidates].sort(byNewest)) {
          groups.set(e.record.key, [...(groups.get(e.record.key) ?? []), e]);
        }
        // The newest of each document. One found damaged is deleted and the next newest takes
        // its place; one that can't be read is skipped, and so is the document this time.
        const offered: IndexEntry[] = [];
        for (const group of groups.values()) {
          for (const e of group) {
            const verdict = await verify(e);
            if (verdict.state === "whole") {
              offered.push(e);
            }
            if (verdict.state === "corrupt") {
              await dropCorrupt(index, [e]);
            }
            if (verdict.state !== "corrupt") {
              break;
            }
          }
        }
        return offered.sort(byNewest).map(toRecord);
      });
    },

    read(record) {
      return serial(async () => {
        const { index } = await readIndex();
        const entry = index.entries.find((e) => matches(e, record));
        if (!entry) {
          return { status: "changed" } as const;
        }
        const verdict = await verify(entry);
        if (verdict.state === "whole") {
          return { status: "ok", record: toRecord(entry), bytes: verdict.bytes } as const;
        }
        if (verdict.state === "unreadable") {
          throw new Error("The recovery copy can't be read.");
        }
        await dropCorrupt(index, [entry]);
        return { status: "damaged" } as const;
      });
    },

    claim(record, owner) {
      return serial(async () => {
        const { index } = await readIndex();
        const entry = index.entries.find((e) => matches(e, record));
        if (!entry) {
          return "changed" as const;
        }
        // Another live tab has it; a tab may claim again what it already holds.
        if (entry.record.owner !== owner && (await liveOwners()).has(entry.record.owner)) {
          return "changed" as const;
        }
        // `read` just checked the bytes; the size is enough to catch it vanishing since.
        if ((await backend.size(entry.data)) !== entry.bytes) {
          return "changed" as const;
        }
        // This owner's own earlier snapshot of the same document is replaced by it.
        const replaced = index.entries.filter(
          (e) => e !== entry && e.record.key === record.key && e.record.owner === owner,
        );
        index.entries = index.entries.filter((e) => !replaced.includes(e));
        entry.record.owner = owner;
        await writeIndex(index);
        written.set(slot(record.key, owner), entry.data);
        for (const old of replaced) {
          await attempt(() => backend.remove(old.data));
        }
        return "claimed" as const;
      });
    },

    discard(record) {
      return serial(async () => {
        const { index } = await readIndex();
        const entry = index.entries.find((e) => matches(e, record));
        if (!entry) {
          return "changed" as const;
        }
        if ((await liveOwners()).has(entry.record.owner)) {
          return "in-use" as const;
        }
        index.entries = index.entries.filter((e) => e !== entry);
        await writeIndex(index);
        if (!(await attempt(() => backend.remove(entry.data)))) {
          await attempt(() => backend.put(TOMBSTONE_PREFIX + entry.data, new Uint8Array(0)));
        }
        return "discarded" as const;
      });
    },

    remove(key, owner) {
      return serial(async () => {
        let index: Index | undefined;
        let marked: string[] = [];
        try {
          ({ index, marked } = await readIndex());
        } catch {
          // Can't read the index: what this instance wrote itself can still be deleted below.
        }
        const mine = new Set<string>();
        for (const e of index?.entries ?? []) {
          if (e.record.key === key && e.record.owner === owner) {
            mine.add(e.data);
          }
        }
        const remembered = written.get(slot(key, owner));
        if (remembered) {
          mine.add(remembered);
        }
        let gone = true;
        // The bytes go first: with them gone the copy can't be offered, whatever happens to
        // the index. If they can't be deleted, a marker says so (and is kept until they are).
        for (const data of mine) {
          if (await attempt(() => backend.remove(data))) {
            continue;
          }
          if (!(await attempt(() => backend.put(TOMBSTONE_PREFIX + data, new Uint8Array(0))))) {
            gone = false;
          }
        }
        if (index) {
          index.entries = index.entries.filter((e) => !mine.has(e.data));
          if (await attempt(() => writeIndex(index as Index))) {
            await settleMarked(marked);
            await sweep(index);
          }
        } else if (mine.size === 0) {
          gone = false;
        }
        if (gone) {
          written.delete(slot(key, owner));
        }
        return gone;
      });
    },

    clear() {
      return serial(async () => {
        await writeIndex({ version: 1, entries: [] });
        for (const name of await backend.names()) {
          if (name !== INDEX) {
            await backend.remove(name);
          }
        }
        written.clear();
      });
    },
  };
}

/**
 * One store over several (the primary, and any older place a copy may still be in, such as
 * IndexedDB after the browser began offering the file system). New snapshots go to the first.
 */
export function combineStores(stores: RecoveryStore[]): RecoveryStore {
  const [primary, ...others] = stores as [RecoveryStore, ...RecoveryStore[]];
  if (others.length === 0) {
    return primary;
  }
  /** The first store that knows the version answers; "changed" only if none does. */
  async function firstKnown<T extends { status?: string } | string>(
    ask: (s: RecoveryStore) => Promise<T>,
    unknown: T,
  ): Promise<T> {
    for (const s of stores) {
      const r = await ask(s);
      if (r !== "changed" && (r as { status?: string }).status !== "changed") {
        return r;
      }
    }
    return unknown;
  }
  const newestFirst = (a: RecoveryRecord, b: RecoveryRecord) => b.savedAt - a.savedAt;
  return {
    async save(key, bytes, info) {
      const outcome = await primary.save(key, bytes, info);
      // A copy of this tab's in an older place is superseded.
      if (outcome === "saved") {
        await Promise.all(others.map((s) => s.remove(key, info.owner).catch(() => false)));
      }
      return outcome;
    },
    async list() {
      const all = await Promise.all(stores.map((s) => s.list().catch(() => [])));
      return all.flat().sort(newestFirst);
    },
    async offers(key) {
      const all = await Promise.all(
        stores.map((s, i) => s.offers(key).catch((err) => (i === 0 ? Promise.reject(err) : []))),
      );
      const newest = new Map<string, RecoveryRecord>();
      for (const r of all.flat().sort(newestFirst)) {
        if (!newest.has(r.key)) {
          newest.set(r.key, r);
        }
      }
      return [...newest.values()];
    },
    read: (record) => firstKnown((s) => s.read(record), { status: "changed" } as ReadResult),
    claim: (record, owner) => firstKnown((s) => s.claim(record, owner), "changed" as const),
    discard: (record) => firstKnown((s) => s.discard(record), "changed" as const),
    async remove(key, owner) {
      const all = await Promise.all(stores.map((s) => s.remove(key, owner).catch(() => false)));
      return all.every(Boolean);
    },
    async clear() {
      await Promise.all(stores.map((s) => s.clear()));
    },
  };
}
