// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Where recovery snapshots physically live: the browser's Origin Private File System (a
// private folder only this app can see; fast for big files), or IndexedDB where that isn't
// available. Both are on this device only, and are emptied by clearing the site's data.

import type { RecoveryBackend } from "./recoveryStore";

const FOLDER = "pdfoctopus-recovery";

interface OpfsFile {
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: BufferSource): Promise<void>; close(): Promise<void> }>;
}
interface OpfsDirectory {
  getFileHandle(name: string, options?: { create: boolean }): Promise<OpfsFile>;
  getDirectoryHandle(name: string, options?: { create: boolean }): Promise<OpfsDirectory>;
  removeEntry(name: string): Promise<void>;
  keys(): AsyncIterable<string>;
}

function isNotFound(err: unknown): boolean {
  return err instanceof DOMException && err.name === "NotFoundError";
}

/** The OPFS folder, or null when this browser can't write files there. */
async function openOpfs(): Promise<RecoveryBackend | null> {
  const storage = navigator.storage as { getDirectory?: () => Promise<OpfsDirectory> };
  if (!storage?.getDirectory) {
    return null;
  }
  try {
    const root = await storage.getDirectory();
    const dir = await root.getDirectoryHandle(FOLDER, { create: true });
    const backend: RecoveryBackend = {
      async put(name, bytes) {
        // createWritable writes to a temporary copy and swaps it in when closed, so a crash
        // while writing leaves the earlier file (or none), never half of the new one.
        const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
        await writable.write(bytes as BufferSource);
        await writable.close();
      },
      async get(name) {
        try {
          const file = await (await dir.getFileHandle(name)).getFile();
          return new Uint8Array(await file.arrayBuffer());
        } catch (err) {
          if (isNotFound(err)) {
            return null;
          }
          throw err;
        }
      },
      async size(name) {
        try {
          return (await (await dir.getFileHandle(name)).getFile()).size;
        } catch (err) {
          if (isNotFound(err)) {
            return null;
          }
          throw err;
        }
      },
      async remove(name) {
        try {
          await dir.removeEntry(name);
        } catch (err) {
          if (!isNotFound(err)) {
            throw err;
          }
        }
      },
      async names() {
        const names: string[] = [];
        for await (const name of dir.keys()) {
          names.push(name);
        }
        return names;
      },
    };
    // Some browsers (Safari) have the folder but can't write to it from the page: find out now.
    await backend.put("probe", new Uint8Array([1]));
    await backend.remove("probe");
    return backend;
  } catch {
    return null;
  }
}

const DB_NAME = "pdfoctopus-recovery";
const STORE = "entries";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** IndexedDB: each entry is one record, and a write is one transaction (all or nothing). */
async function openIndexedDb(): Promise<RecoveryBackend | null> {
  if (typeof indexedDB === "undefined") {
    return null;
  }
  try {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open(DB_NAME, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const store = (mode: IDBTransactionMode) => db.transaction(STORE, mode).objectStore(STORE);
    return {
      async put(name, bytes) {
        // A Blob rather than raw bytes: browsers keep those out of memory.
        const tx = db.transaction(STORE, "readwrite");
        tx.objectStore(STORE).put(new Blob([bytes as BlobPart]), name);
        await new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
      },
      async get(name) {
        const blob = (await request(store("readonly").get(name))) as Blob | undefined;
        return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
      },
      async size(name) {
        const blob = (await request(store("readonly").get(name))) as Blob | undefined;
        return blob ? blob.size : null;
      },
      async remove(name) {
        await request(store("readwrite").delete(name));
      },
      async names() {
        return (await request(store("readonly").getAllKeys())).map(String);
      },
    };
  } catch {
    return null;
  }
}

/** True when this browser already has a recovery database (so looking won't create one). */
async function indexedDbHasCopies(): Promise<boolean> {
  try {
    const dbs = await indexedDB.databases?.();
    return !!dbs?.some((d) => d.name === DB_NAME);
  } catch {
    return false;
  }
}

/**
 * The places to look, best first: the file system folder, or IndexedDB where that isn't
 * available. When the folder is used and an earlier start left a database behind, that is
 * listed too, so a copy kept there is still offered, restored and removed. Empty when this
 * device can't keep snapshots at all.
 */
export async function openRecoveryBackends(): Promise<RecoveryBackend[]> {
  const opfs = await openOpfs();
  if (!opfs) {
    const idb = await openIndexedDb();
    return idb ? [idb] : [];
  }
  const idb = (await indexedDbHasCopies()) ? await openIndexedDb() : null;
  return idb ? [opfs, idb] : [opfs];
}
