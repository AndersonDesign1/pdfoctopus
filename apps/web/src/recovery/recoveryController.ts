// SPDX-License-Identifier: AGPL-3.0-or-later
//
// When to take a recovery snapshot, and when to throw it away. The App tells this controller
// about each edit; it waits for a quiet second (so a burst of edits makes one snapshot), asks
// for the document's bytes, and hands them to the store. Nothing here waits on the screen:
// every step runs in the background, and a failure just means no snapshot this time.

import type { DocumentInfo } from "@pdfoctopus/core";
import type { RecoveryStore, SnapshotOutcome } from "./recoveryStore";

/** A pause after the last edit before the snapshot is taken. */
export const SNAPSHOT_DELAY_MS = 1000;

/** The document being tracked. */
export interface TrackedDocument {
  /** Its identity (see documentKey). */
  key: string;
  fileName: string;
  pageCount: number;
  /** How many edits were made since it was opened. */
  edits: number;
}

/**
 * Why a document isn't snapshotted, or null when it can be:
 * - A password-protected file: its snapshot would hold the file's encrypted bytes, and
 *   restoring would need a password prompt in a new place. Not done yet, so nothing of it is
 *   kept (the app never stores a password or a decrypted copy).
 * - Applied redactions: the save rewrites the whole file and drops the undo history, which a
 *   background snapshot mustn't do to the user.
 * - A password about to be added or removed: that is a rewrite too.
 */
export function snapshotBlocker(info: DocumentInfo): string | null {
  if (info.security.encrypted) {
    return "password-protected";
  }
  if (info.redacted) {
    return "redacted";
  }
  if (info.security.pending !== "none") {
    return "password-change";
  }
  return null;
}

export interface RecoveryController {
  /** An edit was made: take a snapshot after a pause. `takeBytes` reads the document now. */
  noteEdit(doc: TrackedDocument, takeBytes: () => Promise<Uint8Array>): void;
  /**
   * Stop any pending snapshot and delete this tab's kept one for the document (saved,
   * discarded, replaced). True once the copy is confirmed gone (or marked for deletion, so it
   * can't be offered); false if it could not be.
   */
  forget(key: string | undefined): Promise<boolean>;
  /**
   * Stop any pending snapshot without deleting anything (another document took over).
   * Resolves once a snapshot already past `whenIdle` (reading bytes or being written) has
   * finished, so nothing this controller started can still land in the store afterwards.
   * Snapshots still waiting in `whenIdle` are not waited for (they are dropped when they wake),
   * so this never waits on the caller's own busy flag.
   */
  cancel(): Promise<void>;
}

export interface RecoveryControllerOptions {
  /** The store, once it has opened; null where this device can't keep snapshots. */
  store: () => Promise<RecoveryStore | null>;
  /** Tells this tab's snapshots from another tab's. */
  owner: string;
  delay?: number;
  /**
   * Resolves once nothing else is using the document (another task, a save). Awaited before
   * the bytes are read, because a save while, say, redactions are being applied rewrites the
   * file and drops the undo history.
   */
  whenIdle?: () => Promise<void>;
  /** A snapshot was too big to keep. */
  onTooLarge?: (doc: TrackedDocument) => void;
}

export function createRecoveryController(options: RecoveryControllerOptions): RecoveryController {
  const delay = options.delay ?? SNAPSHOT_DELAY_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Bumped by every forget or cancel, so a snapshot already underway is dropped. */
  let generation = 0;
  /** Bumped by every edit, so a snapshot that waited is dropped for the newer one. */
  let latest = 0;
  /** Snapshots past `whenIdle` (reading the bytes or writing them), until they finish. */
  const writing = new Set<Promise<void>>();

  async function write(
    store: RecoveryStore,
    doc: TrackedDocument,
    takeBytes: () => Promise<Uint8Array>,
    started: number,
  ): Promise<void> {
    // `takeBytes` looks at the document again now: it may be another one, or blocked.
    const bytes = await takeBytes();
    // Saved, discarded or replaced while the bytes were being read: don't bring it back.
    if (started !== generation) {
      return;
    }
    const outcome: SnapshotOutcome = await store.save(doc.key, bytes, {
      fileName: doc.fileName,
      edits: doc.edits,
      pageCount: doc.pageCount,
      owner: options.owner,
    });
    if (outcome === "too-large") {
      options.onTooLarge?.(doc);
    }
  }

  async function run(
    doc: TrackedDocument,
    takeBytes: () => Promise<Uint8Array>,
    started: number,
    token: number,
  ): Promise<void> {
    try {
      const store = await options.store();
      if (!store || started !== generation) {
        return;
      }
      await options.whenIdle?.();
      // Called off, or a newer edit has its own snapshot coming, while this one waited.
      if (started !== generation || token !== latest) {
        return;
      }
      // Registered in the same step as the check above, so a cancel either drops this
      // snapshot or waits for it: never neither.
      const job = write(store, doc, takeBytes, started);
      writing.add(job);
      try {
        await job;
      } finally {
        writing.delete(job);
      }
    } catch {
      // No snapshot this time (a full disk, a file that can't be saved incrementally, a
      // busy engine). The next edit tries again, and the app carries on as before.
    }
  }

  return {
    noteEdit(doc, takeBytes) {
      clearTimeout(timer);
      const started = generation;
      const token = ++latest;
      timer = setTimeout(() => void run(doc, takeBytes, started, token), delay);
    },
    async forget(key) {
      clearTimeout(timer);
      generation++;
      if (!key) {
        return true;
      }
      try {
        return (await (await options.store())?.remove(key, options.owner)) ?? true;
      } catch {
        return false;
      }
    },
    async cancel() {
      clearTimeout(timer);
      generation++;
      await Promise.all(writing);
    },
  };
}
