// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Saving by itself, for those who turn it on: a few seconds after a change, to the file the user
// has saved to (or, in the desktop app, opened). It never asks anything. Whatever a Save would
// ask about, or might surprise with, waits for the user's own Save:
// - a document that has no file yet, or one the browser would ask permission for again;
// - a rewrite of the whole file (redaction, a password, a damaged file);
// - a signed file, as a change shows in its signatures.

import { IncrementalSaveError } from "@pdfoctopus/core";
import type { SaveTarget } from "../saveFile";
import { writeToDestination } from "../saveFile";
import type { DocumentSession } from "./documentSession";
import { messageOf } from "./messages";
import { Observable } from "./observable";
import { noteSaved } from "./saved";

const KEY = "pdfoctopus.autosave";
/** How long after the last change. Long enough not to save each letter typed. */
export const AUTOSAVE_DELAY_MS = 3000;

function browserStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Whether to save by itself: one setting for all documents, remembered on this device. */
export class AutosaveSetting extends Observable<{ on: boolean }> {
  constructor(
    private readonly store: Pick<Storage, "getItem" | "setItem"> | null = browserStorage(),
  ) {
    super({ on: store?.getItem(KEY) === "on" });
  }

  toggle(): void {
    const on = !this.state.on;
    this.set({ on });
    try {
      this.store?.setItem(KEY, on ? "on" : "off");
    } catch {
      // Not remembered: it's off again next time.
    }
  }
}

/** Whether the file can be written to without the browser asking. */
async function writable(target: SaveTarget): Promise<boolean> {
  return (
    target.kind === "path" ||
    (await target.handle.queryPermission({ mode: "readwrite" })) === "granted"
  );
}

/** One document's automatic saves. */
export class Autosave {
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The document (by id) that automatic saving gave up on, until the user saves it. */
  private gaveUpOn: number | undefined;
  private seenVersion = 0;
  private writing: Promise<void> = Promise.resolve();
  private readonly unfollow: (() => void)[];

  constructor(private readonly session: DocumentSession) {
    const { autosave } = session.host;
    this.unfollow = [
      session.subscribe(() => {
        const { editVersion } = session.state;
        if (editVersion !== this.seenVersion) {
          this.seenVersion = editVersion;
          this.soon();
        }
      }),
      autosave.subscribe(() => this.soon()),
    ];
  }

  /** Stop for good. One being written still finishes, so the file isn't left half done. */
  stop(): void {
    clearTimeout(this.timer);
    for (const unfollow of this.unfollow) {
      unfollow();
    }
  }

  /** Resolves once nothing is being written, for another save to the same file. */
  settled(): Promise<void> {
    return this.writing;
  }

  /** The user saved: whatever stopped automatic saves may be over. */
  savedByUser(): void {
    this.gaveUpOn = undefined;
  }

  private soon(): void {
    clearTimeout(this.timer);
    if (this.session.host.autosave.state.on) {
      this.timer = setTimeout(() => {
        this.writing = this.writing.then(() => this.save());
      }, AUTOSAVE_DELAY_MS);
    }
  }

  /** The document, if it can be saved without the user. */
  private async saveable() {
    const { session } = this;
    // Whether it's signed is only known once that has been looked at.
    await session.signaturesLooked;
    const { doc, dirty, signatures } = session.state;
    if (!(doc?.saveTarget && dirty) || signatures || doc.id === this.gaveUpOn) {
      return null;
    }
    if (doc.info.redacted || doc.info.security.pending !== "none") {
      return null;
    }
    return (await writable(doc.saveTarget)) ? { ...doc, saveTarget: doc.saveTarget } : null;
  }

  private async save(): Promise<void> {
    const { session } = this;
    const { busy, drafts } = session.state;
    if (busy || drafts.adding || drafts.form || drafts.text) {
      this.soon(); // Not in the middle of something.
      return;
    }
    const doc = await this.saveable().catch(() => null);
    const pdf = session.currentEngine;
    if (!(doc && pdf)) {
      return;
    }
    try {
      const { editVersion } = session.state;
      const bytes = await pdf.save(true);
      // Closed, or something else has started since: later, if there's still something to save.
      if (session.doc?.id !== doc.id || session.state.busy) {
        this.soon();
        return;
      }
      const size = bytes.byteLength;
      const outcome = await writeToDestination(
        { kind: "target", target: doc.saveTarget, fileName: doc.fileName },
        bytes,
      );
      await noteSaved(session, { doc, editVersion, outcome, bytes: size, byUser: false });
    } catch (err) {
      if (session.doc?.id !== doc.id) {
        return; // The engine stopped, or it was closed: that has been said already.
      }
      this.gaveUpOn = doc.id;
      session.alert(
        err instanceof IncrementalSaveError
          ? "This file can't be saved by itself: it was damaged, so saving makes a rebuilt copy. Press Save when you're ready."
          : `Couldn't save ${doc.fileName} by itself: ${messageOf(err)}. Your changes are still here. Press Save to try again.`,
      );
    }
  }
}
