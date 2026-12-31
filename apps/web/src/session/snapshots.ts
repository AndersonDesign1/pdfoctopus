// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One document's recovery copies: keeps a local copy of the unsaved work after a pause, in the
// background, so a crash or a closed tab doesn't lose it. Nothing is written to the user's file,
// and nothing is sent anywhere. The rules for what may be kept are in recovery/.

import { MAX_SNAPSHOT_BYTES } from "../recovery/limits";
import type { RecoveryController } from "../recovery/recoveryController";
import { createRecoveryController, snapshotBlocker } from "../recovery/recoveryController";
import { tabId } from "../recovery/recoveryTab";
import type { DocumentSession, OpenDocument } from "./documentSession";

export class Snapshots {
  private readonly controller: RecoveryController;
  /** The documents the user has been told are too big, by key: said once each. */
  private readonly tooLargeTold = new Set<string>();
  /** The edits made to the open document since it was opened (for the copy's note). */
  private edits = 0;

  constructor(private readonly session: DocumentSession) {
    this.controller = createRecoveryController({
      store: () => session.recovery.store(),
      owner: tabId,
      // A save while another task runs (applying redactions) would rewrite the file.
      whenIdle: () => session.untilIdle(),
      onTooLarge: (tracked) => {
        if (this.tooLargeTold.has(tracked.key)) {
          return;
        }
        this.tooLargeTold.add(tracked.key);
        session.say(
          `${tracked.fileName} is too big to keep a recovery copy of (over ${MAX_SNAPSHOT_BYTES / 1024 / 1024} MiB), so unsaved changes would be lost if the app closes. Save often.`,
        );
      },
    });
  }

  /** Another document is open now, `edits` changes into its life (restored work has some). */
  startCounting(edits = 0): void {
    this.edits = edits;
  }

  /** Stop any copy about to be taken, and wait for one being written. */
  cancel(): Promise<void> {
    return this.controller.cancel();
  }

  /** Delete the kept copy: true once it's gone, or marked so it's never offered. */
  forget(key: string | undefined): Promise<boolean> {
    return this.controller.forget(key);
  }

  /** The document changed (or is unsaved from the start): keep a copy after a pause. */
  note(doc: OpenDocument, countsAsEdit = true): void {
    const key = doc.recoveryKey;
    if (!key) {
      return;
    }
    if (snapshotBlocker(doc.info) !== null) {
      // An earlier edit's copy may still be waiting; it would now save a document that
      // can only be saved by a full rewrite (and drop its undo history). Call it off.
      void this.controller.cancel();
      return;
    }
    if (countsAsEdit) {
      this.edits++;
    }
    this.controller.noteEdit(
      { key, fileName: doc.fileName, pageCount: doc.info.pageCount, edits: this.edits },
      () => this.bytesOf(doc.id),
    );
  }

  private async bytesOf(id: number): Promise<Uint8Array> {
    const { session } = this;
    // Not `engine()`: that would start a new one if this one had crashed.
    const pdf = session.currentEngine;
    if (!pdf || session.doc?.id !== id) {
      throw new Error("document changed");
    }
    // The state now, not when this was scheduled: redacting or a password change since
    // then makes the save a rewrite.
    if (snapshotBlocker(session.doc.info) !== null) {
      throw new Error("document blocked");
    }
    const bytes = await pdf.save(true);
    if (session.doc?.id !== id) {
      throw new Error("document changed");
    }
    return bytes;
  }
}
