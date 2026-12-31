// SPDX-License-Identifier: AGPL-3.0-or-later

import type { SaveOutcome } from "../saveFile";
import type { DocumentSession, OpenDocument } from "./documentSession";

export interface Saved {
  /** The document as it was when the save started. */
  doc: OpenDocument;
  /** Its `editVersion` when the bytes were made. */
  editVersion: number;
  outcome: SaveOutcome;
  bytes: number;
  /** The user's own Save (as), not an automatic one. */
  byUser: boolean;
}

/**
 * The document was written: it's saved, unless it changed meanwhile, and its recovery copy has
 * done its job. Resolves once that copy is gone, or marked so it's never offered.
 */
export async function noteSaved(session: DocumentSession, saved: Saved): Promise<void> {
  const { doc, outcome, bytes, byUser } = saved;
  const current = session.doc;
  if (current?.id === doc.id) {
    session.showDocument({
      ...current,
      fileName: outcome.fileName ?? current.fileName,
      fileSize: bytes,
      savedAt: Date.now(),
      // What was opened may be out of date, or another file.
      openedFrom: undefined,
      originalUntouched: byUser ? false : current.originalUntouched,
      // A download leaves no file to write to again: forget the old one, so the next Save asks
      // instead of overwriting it.
      saveTarget: outcome.target,
    });
  }
  if (byUser && outcome.target) {
    session.host.savedTo(outcome.target, { name: outcome.fileName ?? doc.fileName, size: bytes });
  }
  if (session.state.editVersion !== saved.editVersion) {
    return; // There's more to save.
  }
  session.update({ dirty: false });
  const forgotten = session.snapshots.forget(doc.recoveryKey);
  // Its notice would offer a copy that no longer exists.
  session.recovery.withdraw((r) => r.key === doc.recoveryKey);
  // The old bytes (maybe without the password or the redactions just saved) must not linger.
  if (!(await forgotten)) {
    session.alert(
      "The recovery copy of this document could not be deleted yet. It will not be offered again, and is deleted as soon as possible.",
    );
  }
}
