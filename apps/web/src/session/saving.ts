// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Saving a session's document. A save adds the changes to the end of the original file, unless
// the user agreed to a rewrite (redacting, a password, or a damaged file).

import type { PdfWorkerClient } from "@pdfoctopus/core";
import { IncrementalSaveError } from "@pdfoctopus/core";
import { askUser } from "../askUser";
import type { SaveOutcome } from "../saveFile";
import { chooseDestination, writeToDestination } from "../saveFile";
import { UNAPPLIED_TEXT } from "../textedit/TextEditLayer";
import type { DocumentSession, OpenDocument } from "./documentSession";
import { NO_HISTORY } from "./documentSession";

/**
 * Save the document. "Save" writes back to where it was last saved when the platform
 * allows it; the first save, and "Save as", ask where to save.
 */
export async function saveDocument(session: DocumentSession, saveAs = false): Promise<void> {
  // Leaving a form field to press Save starts putting its text in: wait for that.
  if (session.state.busy) {
    await session.taskDone();
  }
  if (session.state.busy || !session.doc) {
    return;
  }
  // Applying a text edit can ask a question first, so it isn't done as part of saving.
  if (session.state.drafts.text) {
    session.say(UNAPPLIED_TEXT);
    return;
  }
  await session.exclusive(async () => {
    try {
      await chooseAndSave(session, saveAs);
    } catch (err) {
      session.reportError("save this file", err);
    }
  });
}

/** The file's bytes, or null when they need a rewrite the user doesn't want. */
async function bytesToSave(
  pdf: PdfWorkerClient,
  rewrite: boolean,
): Promise<{ bytes: Uint8Array; rebuilt: boolean } | null> {
  try {
    return { bytes: await pdf.save(!rewrite), rebuilt: false };
  } catch (err) {
    if (!(err instanceof IncrementalSaveError)) {
      throw err;
    }
  }
  // Never rewrite a file silently: it can change how it looks and breaks signatures.
  const agreed = await askUser(
    "This PDF was damaged and had to be repaired, so your changes can't simply be " +
      "added to the end of the original file.\n\nSave a rebuilt copy instead? It " +
      "should look the same, but any digital signatures in it will no longer be valid.",
  );
  return agreed ? { bytes: await pdf.save(false), rebuilt: true } : null;
}

type PasswordChange = OpenDocument["info"]["security"]["pending"];

function savedMessage(
  { result, fileName }: SaveOutcome,
  { doc, redacted, password }: { doc: OpenDocument; redacted: boolean; password: PasswordChange },
): string {
  const done = `${result === "saved" ? "Saved" : "Downloaded"} ${fileName ?? doc.fileName}.`;
  if (redacted) {
    // Not "the redacted content is gone": an undone redaction is back, and saved.
    return `${done} The whole file was rewritten, as it is after redacting.`;
  }
  if (password === "protect") {
    return `${done} It's protected now (the whole file was rewritten).`;
  }
  if (password === "remove") {
    return `${done} It has no password now (the whole file was rewritten).`;
  }
  return done;
}

async function chooseAndSave(session: DocumentSession, saveAs: boolean): Promise<void> {
  const pdf = session.engine();
  const { doc } = session;
  if (!doc) {
    return;
  }
  // After redacting, the whole file is rewritten (agreed to when applying), so nothing
  // removed is left in the original bytes. Adding or removing a password rewrites it too (the
  // engine sees to that).
  const { redacted } = doc.info;
  const password = doc.info.security.pending;
  const rewrite = redacted || password !== "none";
  const ask = saveAs || (rewrite && doc.originalUntouched);
  // Ask where to save first, while the browser still counts this as part of the click.
  let destination = await chooseDestination(doc.fileName, ask ? undefined : doc.saveTarget);
  if (!destination) {
    session.say("Not saved.");
    return;
  }
  // Text still being typed in a form field (Ctrl+S) goes in first, as its own step.
  await session.commitFormDraft?.(pdf);
  session.say("Saving…");
  const made = await bytesToSave(pdf, redacted);
  if (made?.rebuilt && doc.originalUntouched && !ask) {
    // "A rebuilt copy" is what was agreed to.
    destination = await chooseDestination(doc.fileName);
  }
  if (!(made && destination)) {
    session.say("Not saved.");
    return;
  }
  const { bytes } = made;
  const savedBytes = bytes.byteLength;
  const outcome = await writeToDestination(destination, bytes);
  const current = session.doc;
  if (current?.id === doc.id) {
    session.showDocument({
      ...current,
      fileName: outcome.fileName ?? current.fileName,
      fileSize: savedBytes,
      // What was opened may be out of date, or another file.
      openedFrom: undefined,
      // A "Save as" that fell back to a download leaves no file to write to again:
      // forget the old one, so the next Save asks instead of overwriting it.
      originalUntouched: false,
      saveTarget: outcome.target ?? (saveAs ? undefined : current.saveTarget),
    });
  }
  if (outcome.target) {
    session.host.savedTo(outcome.target, {
      name: outcome.fileName ?? doc.fileName,
      size: savedBytes,
    });
  }
  session.update({ dirty: false });
  // Saved: the recovery copy has done its job.
  const forgotten = session.snapshots.forget(doc.recoveryKey);
  // Its notice would offer a copy that no longer exists.
  session.recovery.withdraw((r) => r.key === doc.recoveryKey);
  // The engine drops the history after saving a redacted file, so it can't be undone.
  if (redacted) {
    session.update({ history: NO_HISTORY });
  }
  session.say(savedMessage(outcome, { doc, redacted, password }));
  // The old bytes (maybe without the password or the redactions just saved) must not
  // linger: wait until they are confirmed deleted, or marked so they are never offered.
  if (!(await forgotten)) {
    session.alert(
      "The recovery copy of this document could not be deleted yet. It will not be offered again, and is deleted as soon as possible.",
    );
  }
}
