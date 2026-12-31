// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Web app: the recent files, kept in this browser (IndexedDB) once the user turns the list on.
// A browser never tells a page where a file is. It gives a handle that opens the same file
// again, usually after asking the user.

import type { FileHandle } from "../saveFile";
import type { RecentBackend, RecentEntry } from "./recentFiles";

/** As many as the desktop app keeps (files/recent_list.rs), besides the pinned ones. */
export const MOST_UNPINNED = 20;
const ENABLED_KEY = "pdfoctopus.recent-files";

export interface StoredFile extends RecentEntry {
  handle: FileHandle;
}

/** The stored files, in no order. */
export interface HandleStore {
  all(): Promise<StoredFile[]>;
  put(file: StoredFile): Promise<void>;
  delete(ids: readonly string[]): Promise<void>;
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** One database connection for each use, so no window holds another's up. */
export function indexedDbStore(): HandleStore {
  const use = async <T>(
    mode: IDBTransactionMode,
    job: (files: IDBObjectStore) => Promise<T>,
  ): Promise<T> => {
    const opening = indexedDB.open("pdfoctopus-recent-files", 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore("files", { keyPath: "id" });
    const db = await done(opening);
    try {
      const transaction = db.transaction("files", mode);
      const finished = new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
      });
      const [result] = await Promise.all([job(transaction.objectStore("files")), finished]);
      return result;
    } finally {
      db.close();
    }
  };
  return {
    all: () => use("readonly", (files) => done(files.getAll() as IDBRequest<StoredFile[]>)),
    put: (file) => use("readwrite", async (files) => void (await done(files.put(file)))),
    delete: (ids) =>
      use("readwrite", async (files) => {
        await Promise.all(ids.map((id) => done(files.delete(id))));
      }),
  };
}

function isGone(err: unknown): boolean {
  return err instanceof DOMException && err.name === "NotFoundError";
}

/** The file, once the user lets the page read it. */
async function readable(handle: FileHandle): Promise<boolean> {
  const mode = { mode: "read" } as const;
  return (
    (await handle.queryPermission(mode)) === "granted" ||
    (await handle.requestPermission(mode)) === "granted"
  );
}

export function webRecent(
  store: HandleStore = indexedDbStore(),
  settings: Pick<Storage, "getItem" | "setItem" | "removeItem"> = localStorage,
): RecentBackend {
  const isOn = () => settings.getItem(ENABLED_KEY) === "on";
  const clear = async () => store.delete((await store.all()).map((file) => file.id));
  const change = async (id: string, edit: Partial<StoredFile>) => {
    const file = (await store.all()).find((known) => known.id === id);
    if (file) {
      await store.put({ ...file, ...edit });
    }
  };

  return {
    async read() {
      return isOn()
        ? { enabled: true, files: (await store.all()).map(({ handle: _, ...entry }) => entry) }
        : { enabled: false, files: [] };
    },

    async note(place, { name, size }) {
      if (!isOn() || place.kind !== "handle") {
        return;
      }
      const { handle } = place;
      const files = await store.all();
      const same = await Promise.all(files.map((file) => handle.isSameEntry(file.handle)));
      const known = files.find((_, i) => same[i]);
      await store.put({
        id: known?.id ?? crypto.randomUUID(),
        name,
        size,
        opened: Date.now(),
        pinned: known?.pinned ?? false,
        missing: false,
        handle,
      });
      const tooMany = files
        .filter((file) => !file.pinned && file !== known)
        .sort((a, b) => b.opened - a.opened)
        .slice(known?.pinned ? MOST_UNPINNED : MOST_UNPINNED - 1);
      await store.delete(tooMany.map((file) => file.id));
    },

    async open(id) {
      const stored = (await store.all()).find((file) => file.id === id);
      if (!stored) {
        throw new Error("That file isn't in the list any more.");
      }
      const { handle, name } = stored;
      try {
        if (!(await readable(handle))) {
          throw new Error(`${name} wasn't opened: the browser needs your permission to read it.`);
        }
        return { file: await handle.getFile(), place: { kind: "handle", handle } };
      } catch (err) {
        if (!isGone(err)) {
          throw err;
        }
        await change(id, { missing: true });
        throw new Error(`${name} isn't where it was. It may have been moved, renamed or deleted.`);
      }
    },

    pin: (id, pinned) => change(id, { pinned }),
    remove: (id) => store.delete([id]),
    clear,

    async setEnabled(enabled) {
      if (enabled) {
        settings.setItem(ENABLED_KEY, "on");
      } else {
        settings.removeItem(ENABLED_KEY);
        await clear();
      }
    },
  };
}
