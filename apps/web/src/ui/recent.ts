// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Recent files: the last few PDFs opened, listed on the start screen so one click opens them
// again. A browser can't reopen a file by its path, so a copy of each is kept in this
// browser's own storage (IndexedDB), on this device only. Nothing is sent anywhere. Clear on
// the start screen removes them all, and the copy is replaced when the file is saved.
//
// Everything here is best effort: private browsing, a full disk or a browser without
// IndexedDB just means no recent files, never an error in the way of opening one.

const DB = "pdfoctopus";
const STORE = "recent";
/** How many files the list keeps. */
export const RECENT_LIMIT = 5;
/** Bigger files aren't kept, so the list never fills the browser's storage. */
export const RECENT_MAX_BYTES = 50 * 1024 * 1024;

export interface RecentFile {
  /** The file's name, which is also its key: opening a file of the same name replaces it. */
  name: string;
  /** When it was last opened or saved (ms since 1970). */
  at: number;
  size: number;
}

interface Stored extends RecentFile {
  data: Blob;
}

let opening: Promise<IDBDatabase | null> | undefined;

function db(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  opening ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) {
          req.result.createObjectStore(STORE, { keyPath: "name" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}

function run<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T> | undefined,
): Promise<T | undefined> {
  return db().then(
    (d) =>
      new Promise((resolve) => {
        if (!d) return resolve(undefined);
        try {
          const tx = d.transaction(STORE, mode);
          const req = work(tx.objectStore(STORE));
          tx.oncomplete = () => resolve(req?.result);
          tx.onerror = () => resolve(undefined);
          tx.onabort = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      }),
  );
}

/** The recent files, newest first, without their contents. */
export async function listRecent(): Promise<RecentFile[]> {
  const all = ((await run("readonly", (s) => s.getAll())) ?? []) as Stored[];
  return all
    .sort((a, b) => b.at - a.at)
    .slice(0, RECENT_LIMIT)
    .map(({ name, at, size }) => ({ name, at, size }));
}

/** Keep a copy of a file opened or saved, and drop the oldest past the limit. */
export async function rememberRecent(name: string, data: Blob): Promise<void> {
  // Too big to keep: drop any older copy under that name, so Recent never opens a stale one.
  if (data.size === 0 || data.size > RECENT_MAX_BYTES) return forgetRecent(name);
  await run("readwrite", (s) => s.put({ name, at: Date.now(), size: data.size, data } as Stored));
  const all = ((await run("readonly", (s) => s.getAll())) ?? []) as Stored[];
  const old = all.sort((a, b) => b.at - a.at).slice(RECENT_LIMIT);
  for (const f of old) await run("readwrite", (s) => s.delete(f.name));
}

/** A recent file's copy, ready to open, or null if it's gone. */
export async function readRecent(name: string): Promise<File | null> {
  const f = (await run("readonly", (s) => s.get(name))) as Stored | undefined;
  return f ? new File([f.data], f.name, { type: "application/pdf" }) : null;
}

export async function forgetRecent(name: string): Promise<void> {
  await run("readwrite", (s) => s.delete(name));
}

export async function clearRecent(): Promise<void> {
  await run("readwrite", (s) => s.clear());
}

/** "Today", "Yesterday", or a short date in the reader's own language. */
export function whenOpened(at: number, now = Date.now()): string {
  const day = (t: number) => new Date(t).toDateString();
  if (day(at) === day(now)) return "Today";
  if (day(at) === day(now - 86_400_000)) return "Yesterday";
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
