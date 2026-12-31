// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Opening a file in a session: PDFs as they are, Office files converted first, and recovered
// work taken over from the tab that left it.

import type { DocumentInfo } from "@pdfoctopus/core";
import { isTauri } from "@tauri-apps/api/core";
import { askUser } from "../askUser";
import type { ConsentRequest } from "../convertServer/ConsentDialog";
import type { Job } from "../jobs";
import type { OfficeApp } from "../office/convert";
import {
  conversionError,
  converterName,
  convertingMessage,
  describeOfficeFile,
  pdfNameFor,
  routeFile,
  startOfficeConversion,
} from "../office/convert";
import type { RecoveryRecord } from "../recovery/recoveryStore";
import { tabId } from "../recovery/recoveryTab";
import type { SaveTarget } from "../saveFile";
import { PageRenderer } from "../viewer/renderer";
import type { DocumentSession, FileStamp, OpenDocument } from "./documentSession";
import { countPages, formNotice } from "./messages";

export interface OpenRequest {
  file: File;
  /** The job the dock should show once it's open. */
  job?: Job;
  /** A PDF just made (New PDF, or converted), which isn't saved anywhere yet. */
  fresh?: boolean;
  /** What the message says a converted PDF came from. */
  convertedFrom?: string;
  /** Where the file is, when that's known (see `sameFile` in documentTabs.ts). */
  place?: SaveTarget;
  /** Recovered work being restored: opened as unsaved, under its original identity. */
  recovered?: RecoveryRecord;
}

let nextDocId = 1;

export function stampOf({ name, size, lastModified }: File): FileStamp {
  return { name, size, lastModified };
}

/** Whether a session can't take a file now: it's working, or asking about another file. */
function occupied(session: DocumentSession): boolean {
  return session.state.busy || session.state.consent !== undefined;
}

/** "Your changes will be lost": true when there are none, or the user agrees. */
export async function mayReplace(session: DocumentSession, question: string): Promise<boolean> {
  return (
    !session.unsaved ||
    askUser(
      `You have unsaved changes to ${session.doc?.fileName ?? "this PDF"}.\n\n` +
        `${question} Your changes will be lost.`,
    )
  );
}

/**
 * Open a file in this session, in place of the document it has. Resolves to whether it opened;
 * when it didn't, the session's message says why.
 */
export async function openFile(session: DocumentSession, request: OpenRequest): Promise<boolean> {
  // Read from the session, never from a render: a drop or the desktop app's startup file
  // would otherwise run alongside another open or a save.
  if (occupied(session)) {
    return false;
  }
  const { file } = request;
  const route = routeFile(file.name, file.type);
  if (route.kind === "refuse") {
    session.say(route.message);
    return false;
  }
  // Opening replaces the document and its undo history: never drop unsaved edits silently
  // (an answer still being typed in a form field counts).
  if (!(await mayReplace(session, `Open ${file.name} anyway?`)) || occupied(session)) {
    return false;
  }
  if (route.kind === "pdf") {
    return openPdf(session, request);
  }
  const converted = await convertOffice(session, file, route.app);
  return converted !== null && openPdf(session, { ...converted, job: request.job });
}

/** Asks, in the consent dialog, whether the file may be sent. Nothing is sent on "no". */
function askConsent(session: DocumentSession, request: ConsentRequest): Promise<boolean> {
  return new Promise((resolve) =>
    session.update({
      consent: {
        request,
        resolve(yes) {
          session.update({ consent: undefined });
          resolve(yes);
        },
      },
    }),
  );
}

/**
 * Convert a Word, Excel or PowerPoint file with Microsoft Office (desktop app) or, once the
 * user agrees, PDFoctopus's conversion server (web app). The PDF is a new, unsaved document
 * (so the first Save asks where to put it, and the original is never written to).
 */
async function convertOffice(
  session: DocumentSession,
  file: File,
  app: OfficeApp,
): Promise<OpenRequest | null> {
  const server = !isTauri();
  if (
    server &&
    !(await askConsent(session, { what: describeOfficeFile(file.name, app), result: "a PDF" }))
  ) {
    session.say("Not converted. Nothing was sent.");
    return null;
  }
  const pdf = await session.exclusive(async () => {
    session.update({ converting: { fileName: file.name, app, server } });
    session.say(convertingMessage(file.name, app, server));
    try {
      session.conversion = startOfficeConversion(file);
      return await session.conversion.result;
    } catch (err) {
      const error = conversionError(err);
      if (error.code === "cancelled") {
        session.say("Conversion cancelled.");
      } else {
        session.alert(error.message);
      }
      return null;
    } finally {
      session.conversion = null;
      session.update({ converting: undefined });
    }
  });
  if (!pdf) {
    return null;
  }
  return {
    file: new File([pdf as BlobPart], pdfNameFor(file.name), { type: "application/pdf" }),
    fresh: true,
    convertedFrom: `Converted ${file.name} with ${converterName(app, server)}`,
  };
}

/**
 * Take recovered work over for this browser tab, before anything is opened, so two tabs can't
 * both restore it. It also replaces this tab's own earlier copy of the same document.
 */
async function claim(session: DocumentSession, record: RecoveryRecord): Promise<boolean> {
  // A snapshot of the current document already being written would replace the claimed
  // copy (same document, same tab) once it lands: it finishes first. Any other snapshot is
  // called off (one waiting for the busy flag is dropped when it wakes, not waited for).
  await session.snapshots.cancel();
  const store = await session.recovery.store();
  if ((await store?.claim(record, tabId).catch(() => "changed")) === "claimed") {
    return true;
  }
  session.alert(
    `The recovered changes to ${record.fileName} were restored in another tab or changed, so nothing was restored.`,
  );
  void session.recovery.refresh();
  return false;
}

/**
 * The document being replaced is let go (the user agreed, or it had no changes), so its
 * recovery copy (this tab's own only) goes too.
 */
export async function forgetReplaced(session: DocumentSession, nextKey?: string) {
  const replaced = session.doc?.recoveryKey;
  if (!replaced || !session.state.dirty || replaced === nextKey) {
    void session.snapshots.cancel();
    return;
  }
  // Confirmed gone (or marked for deletion) before the next document is shown.
  if (!(await session.snapshots.forget(replaced))) {
    session.alert(
      "The recovery copy of the previous document could not be deleted yet; it will be tried again.",
    );
  }
}

/**
 * Who this document is, for its recovery copy. Worked out before it opens: opening hands the
 * bytes to the worker, leaving none here.
 */
async function keyOf(file: File, bytes: Uint8Array): Promise<string | undefined> {
  try {
    const { documentKey } = await import("../recovery/recoveryStore");
    const { name, size, lastModified } = file;
    return await documentKey({ name, size, lastModified }, bytes);
  } catch {
    return undefined;
  }
}

/** The key for this document's own copies: another one's (the same file, open twice) stay apart. */
function unusedKey(session: DocumentSession, key: string | undefined): string | undefined {
  if (key === undefined) {
    return undefined;
  }
  let unused = key;
  for (let n = 2; session.host.keyInUse(unused, session); n++) {
    unused = `${key}#${n}`;
  }
  return unused;
}

async function openPdf(session: DocumentSession, request: OpenRequest): Promise<boolean> {
  const { recovered } = request;
  if (recovered) {
    // An edit that started meanwhile finishes first (and notes its snapshot). Rechecked after
    // each wait: something queued may take the flag between `untilIdle` resolving and this
    // code resuming. The final check and `exclusive` are one step.
    do {
      await session.untilIdle();
    } while (session.state.busy);
  }
  const opened = await session.exclusive(async () => {
    if (recovered && !(await claim(session, recovered))) {
      return false;
    }
    session.say(`Opening ${request.file.name}…`);
    await forgetReplaced(session, recovered?.key);
    try {
      return await readInto(session, request);
    } catch (err) {
      session.reportError("open this file", err);
      return false;
    }
  });
  return opened === true;
}

/** The file's details once it's unlocked; "failed" when that was already reported. */
function unlock(session: DocumentSession, fileName: string) {
  return new Promise<DocumentInfo | null | "failed">((resolve) =>
    session.update({ passwordPrompt: { fileName, resolve } }),
  );
}

async function readInto(session: DocumentSession, request: OpenRequest): Promise<boolean> {
  const { file, recovered } = request;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const fileKey = await keyOf(file, bytes);
  const recoveryKey = recovered?.key ?? unusedKey(session, fileKey);
  // Opening replaces the worker's document, so the previous one is gone from here on
  // even if this file fails. Stop showing it, so nothing acts on the wrong document.
  session.dropDocument();
  // A fresh worker if the last file troubled this one (after the old document is gone).
  const pdf = session.engineForNewFile();
  const result = await pdf.open(bytes);
  const info = result.needsPassword ? await unlock(session, file.name) : result;
  session.update({ passwordPrompt: undefined });
  // On "failed" the error has already been reported: keep that message.
  if (info === "failed") {
    return false;
  }
  if (!info) {
    session.say("");
    return false;
  }
  const doc: OpenDocument = {
    id: nextDocId++,
    fileName: file.name,
    fileSize: file.size,
    info,
    renderer: new PageRenderer(pdf),
    recoveryKey,
    openedFrom: request.fresh || recovered ? undefined : stampOf(file),
    // On the desktop, Save writes to the file that was opened.
    saveTarget: request.place?.kind === "path" ? request.place : undefined,
    originalUntouched: request.place?.kind === "path",
  };
  session.showDocument(doc);
  if (request.job) {
    session.pickJob(request.job);
  }
  void session.checkSignatures();
  sayOpened(session, request, doc, fileKey);
  return true;
}

/** What the message says, and whether the document counts as unsaved from the start. */
function sayOpened(
  session: DocumentSession,
  request: OpenRequest,
  doc: OpenDocument,
  fileKey: string | undefined,
): void {
  const { recovered } = request;
  session.snapshots.startCounting(recovered?.edits);
  if (recovered) {
    // Unsaved, like any edited document: the first Save asks where to put it. The kept
    // copy (already this tab's: claimed above) stays until then, or until the changes are
    // discarded.
    session.update({ dirty: true });
    session.say(`Restored the unsaved changes to ${recovered.fileName}. Save it to keep them.`);
  } else if (request.fresh) {
    // Not saved anywhere yet: closing warns, and the first Save asks where to put it.
    session.update({ dirty: true });
    session.say(
      `${request.convertedFrom ?? "New PDF"}, ${countPages(doc.info.pageCount)}. ` +
        "It isn't saved yet: Save it to keep it.",
    );
    // Unsaved from the start, so it gets its first recovery copy without waiting for an edit.
    session.snapshots.note(doc, false);
  } else {
    session.say(formNotice(doc.info.form));
    if (fileKey) {
      // Did an earlier session of this same file leave unsaved work behind?
      void session.recovery.offerFor(fileKey);
    }
  }
}

/** Restore: open exactly the version the notice showed, as the working document, unsaved. */
export async function restoreRecovered(
  session: DocumentSession,
  record: RecoveryRecord,
): Promise<void> {
  if (occupied(session)) {
    return;
  }
  const { recovery } = session;
  const store = await recovery.store();
  const kept = await store?.read(record).catch(() => null);
  if (kept?.status !== "ok") {
    session.alert(
      kept?.status === "damaged"
        ? `The recovered copy of ${record.fileName} was damaged, so it was discarded.`
        : `The recovered changes to ${record.fileName} were changed or removed since they were shown, so nothing was restored.`,
    );
    await recovery.refresh();
    return;
  }
  // The kept bytes are the original file with the changes added on the end, so saving them
  // (and any later edits) is still an incremental update of the original.
  const file = new File([kept.bytes as BlobPart], record.fileName, { type: "application/pdf" });
  if (await openFile(session, { file, recovered: record })) {
    recovery.withdraw((r) => r.id === record.id);
    return;
  }
  // Not opened. If it was claimed it is this browser tab's now, so others won't offer it; keep
  // it offered here so Restore can be tried again.
  await recovery.offerLost(record.key);
}
