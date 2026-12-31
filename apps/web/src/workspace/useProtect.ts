// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Protect job: applying redactions, and passwords and permissions. (Marking what to redact
// is the Redact tool's, or the find box's: useFind.ts.)

import type { PasswordSpec, PdfWorkerClient } from "@pdfoctopus/core";
import { isFatalEngineError } from "@pdfoctopus/core";
import { redactionAppliedMessage } from "../redactionMessages";
import { countPages, messageOf } from "../session/messages";
import type { WorkspaceContext } from "./context";

export function useProtect({ session, view, dialogs }: WorkspaceContext) {
  const { applyEdit } = view;

  function applyRedactions() {
    dialogs.close("redact");
    void session.run("apply the redactions", async (pdf) => {
      const result = await pdf.applyRedactions();
      applyEdit(
        result,
        redactionAppliedMessage(countPages(result.pages), result.annotationsRemoved),
      );
    });
  }

  /** Run a change from the password dialog: an error keeps the dialog open and shows there. */
  function runFromDialog(action: string, task: (pdf: PdfWorkerClient) => Promise<void>) {
    void session.run(action, async (pdf) => {
      try {
        await task(pdf);
      } catch (err) {
        if (isFatalEngineError(err)) {
          throw err;
        }
        dialogs.change("password", { error: messageOf(err) });
      }
    });
  }

  function setPassword(spec: PasswordSpec) {
    runFromDialog("set the password", async (pdf) => {
      const result = await pdf.setPassword(spec);
      dialogs.close("password");
      applyEdit(
        result,
        `${spec.openPassword ? "Password set" : "Limits set"}: the file is protected when you ` +
          "save it, which rewrites the whole file. Undo with Ctrl+Z.",
      );
    });
  }

  function removePassword() {
    runFromDialog("remove the password", async (pdf) => {
      const result = await pdf.removePassword();
      dialogs.close("password");
      applyEdit(
        result,
        result.info.security.pending === "remove"
          ? "The password is removed when you save, which rewrites the whole file. Undo with Ctrl+Z."
          : "The file won't get a password when you save. Undo with Ctrl+Z.",
      );
    });
  }

  function unlock(password: string) {
    runFromDialog("unlock the permissions", async (pdf) => {
      const info = await pdf.unlockPermissions(password);
      if (!info) {
        dialogs.change("password", { error: "That isn't the permissions password." });
        return;
      }
      if (session.doc) {
        session.showDocument({ ...session.doc, info });
      }
      dialogs.change("password", { error: undefined });
      session.say("Permissions unlocked: the password and limits can be changed.");
    });
  }

  return { applyRedactions, setPassword, removePassword, unlock };
}
