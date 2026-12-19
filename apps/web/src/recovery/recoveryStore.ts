// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Crash recovery: a copy of the unsaved work, kept on this device only, so a crash, a closed
// tab or a killed app doesn't lose it. This file holds the rules (what's kept, for which
// document, how it's checked); where the bytes physically go is a `RecoveryBackend`
// (recoveryBackends.ts), so the rules can be tested with a plain in-memory one.
//
// A snapshot is the document's incremental save: the original file's bytes with the changes
// appended. It is never written to the user's own file, and never sent anywhere.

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
  /** The document's identity (see documentKey). */
  key: string;
  fileName: string;
  /** When the snapshot was taken (milliseconds since 1970). */
  savedAt: number;
  /** How many edits had been made. */
  edits: number;
  pageCount: number;
  /** Identifies the tab that wrote it, so another tab's live work isn't offered as lost. */
  owner: string;
}

interface IndexEntry {
  record: RecoveryRecord;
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
 * How many documents keep a snapshot. The oldest is dropped beyond this, so the store can't
 * grow without end.
 */
export const MAX_DOCUMENTS = 5;

/**
 * The largest snapshot kept: 256 MiB. A bigger document isn't snapshotted at all (writing that
 * much after every edit would slow the device more than it helps), and the app says so.
 */
export const MAX_SNAPSHOT_BYTES = 256 * 1024 * 1024;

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
}

const LOCK_NAME = "pdfoctopus-recovery";

/** The default cross-tab lock: one holder at a time across all tabs, or none if unsupported. */
function webLockExclusive<T>(task: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks) return task();
  return locks.request(LOCK_NAME, task);
}

export type SnapshotOutcome = "saved" | "too-large";

export interface RecoveryStore {
  /** Keep a snapshot for a document, replacing its earlier one. */
  save(
    key: string,
    bytes: Uint8Array,
    info: { fileName: string; edits: number; pageCount: number; owner: string },
  ): Promise<SnapshotOutcome>;
  /** Snapshots that are still whole, newest first. */
  list(): Promise<RecoveryRecord[]>;
  /** One snapshot's note, if it is still whole. */
  record(key: string): Promise<RecoveryRecord | null>;
  /** The snapshot's bytes. A damaged one is deleted and gives null. */
  load(key: string): Promise<{ record: RecoveryRecord; bytes: Uint8Array } | null>;
  /** Delete a document's snapshot. */
  remove(key: string): Promise<void>;
  /** Delete everything. */
  clear(): Promise<void>;
}

function isIndex(value: unknown): value is Index {
  if (typeof value !== "object" || value === null) return false;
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

export function createRecoveryStore(options: RecoveryStoreOptions): RecoveryStore {
  const { backend } = options;
  const now = options.now ?? Date.now;
  const maxDocuments = options.maxDocuments ?? MAX_DOCUMENTS;
  const maxBytes = options.maxBytes ?? MAX_SNAPSHOT_BYTES;
  const exclusive = options.exclusive ?? webLockExclusive;
  let counter = 0;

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

  async function readIndex(): Promise<Index> {
    try {
      const raw = await backend.get(INDEX);
      if (!raw) return { version: 1, entries: [] };
      const parsed: unknown = JSON.parse(new TextDecoder().decode(raw));
      if (isIndex(parsed)) return parsed;
    } catch {
      // Unreadable: treated as empty below, and its orphans are cleaned up on the next write.
    }
    return { version: 1, entries: [] };
  }

  async function writeIndex(index: Index): Promise<void> {
    await backend.put(INDEX, new TextEncoder().encode(JSON.stringify(index)));
  }

  /**
   * Delete data entries no index entry points to (left by a crash between the two steps).
   * Only ones older than a minute: another tab may have just written one and not yet switched
   * the index to it.
   */
  async function sweep(index: Index): Promise<void> {
    const used = new Set(index.entries.map((e) => e.data));
    for (const name of await backend.names()) {
      if (!name.startsWith(DATA_PREFIX) || used.has(name)) continue;
      const written = Number.parseInt(name.slice(DATA_PREFIX.length).split("-")[0] ?? "", 36);
      if (!Number.isFinite(written) || now() - written > 60_000) await backend.remove(name);
    }
  }

  const byNewest = (a: IndexEntry, b: IndexEntry) => b.record.savedAt - a.record.savedAt;

  /** True when the entry's bytes are all there and unchanged. */
  async function isWhole(e: IndexEntry): Promise<boolean> {
    try {
      if ((await backend.size(e.data)) !== e.bytes) return false;
      const bytes = await backend.get(e.data);
      return !!bytes && bytes.length === e.bytes && (await sha256(bytes)) === e.sha256;
    } catch {
      return false;
    }
  }

  async function drop(index: Index, key: string): Promise<void> {
    const gone = index.entries.filter((e) => e.record.key === key);
    index.entries = index.entries.filter((e) => e.record.key !== key);
    await writeIndex(index);
    for (const e of gone) await backend.remove(e.data);
  }

  return {
    save(key, bytes, info) {
      if (bytes.length > maxBytes) return Promise.resolve("too-large");
      return serial(async () => {
        const digest = await sha256(bytes);
        const index = await readIndex();
        // Write the new bytes under a new name first. Only then does the index switch to
        // them, so a crash at any point leaves either the old snapshot or the new one whole.
        const data = `${DATA_PREFIX}${now().toString(36)}-${(counter++).toString(36)}-${key.slice(0, 12)}.pdf`;
        await backend.put(data, bytes);
        const previous = index.entries.filter((e) => e.record.key === key);
        const kept = index.entries.filter((e) => e.record.key !== key);
        const entry: IndexEntry = {
          record: { key, savedAt: now(), ...info },
          data,
          bytes: bytes.length,
          sha256: digest,
        };
        kept.push(entry);
        kept.sort(byNewest);
        const evicted = kept.splice(maxDocuments);
        index.entries = kept;
        await writeIndex(index);
        for (const old of [...previous, ...evicted]) await backend.remove(old.data);
        await sweep(index);
        return "saved" as const;
      });
    },

    list() {
      return serial(async () => {
        const index = await readIndex();
        const whole: IndexEntry[] = [];
        const damaged: IndexEntry[] = [];
        // One at a time, so only one snapshot's bytes are in memory at once. Hashing is async
        // (off the main thread), so the page stays responsive while this runs.
        for (const e of index.entries) {
          if (await isWhole(e)) whole.push(e);
          else damaged.push(e);
        }
        if (damaged.length > 0) {
          // Cut short or changed: not offered, and not kept.
          index.entries = whole;
          await writeIndex(index);
          for (const e of damaged) await backend.remove(e.data);
        }
        return [...whole].sort(byNewest).map((e) => e.record);
      });
    },

    record(key) {
      return serial(async () => {
        const index = await readIndex();
        const entry = index.entries.find((e) => e.record.key === key);
        if (!entry) return null;
        if (await isWhole(entry)) return entry.record;
        await drop(index, key);
        return null;
      });
    },

    load(key) {
      return serial(async () => {
        const index = await readIndex();
        const entry = index.entries.find((e) => e.record.key === key);
        if (!entry) return null;
        const bytes = await backend.get(entry.data);
        if (bytes && bytes.length === entry.bytes && (await sha256(bytes)) === entry.sha256) {
          return { record: entry.record, bytes };
        }
        // Cut short or changed: never offered, and not kept.
        await drop(index, key);
        return null;
      });
    },

    remove(key) {
      return serial(async () => {
        const index = await readIndex();
        if (index.entries.some((e) => e.record.key === key)) await drop(index, key);
        await sweep(index);
      });
    },

    clear() {
      return serial(async () => {
        await writeIndex({ version: 1, entries: [] });
        for (const name of await backend.names()) {
          if (name !== INDEX) await backend.remove(name);
        }
      });
    },
  };
}
