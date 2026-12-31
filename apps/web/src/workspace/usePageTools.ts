// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Pages job: rotating, deleting, moving, inserting, extracting and splitting pages.

import type { RotationDelta } from "@pdfoctopus/core";
import { describePages, isFatalEngineError, PasswordRequiredError } from "@pdfoctopus/core";
import {
  chooseDestination,
  chooseFolder,
  derivedName,
  writeFiles,
  writeToDestination,
} from "../saveFile";
import { countPages, messageOf } from "../session/messages";
import type { ChosenPdf, InsertPosition } from "../ui/Dialogs";
import { clickSelection, EMPTY_SELECTION, moveTarget, selectRun } from "../viewer/selection";
import type { WorkspaceContext } from "./context";

/** Where pages go in, as an index in the document. */
function insertIndex(position: InsertPosition, page: number, count: number): number {
  return { start: 0, before: page, after: page + 1, end: count }[position];
}

export function usePageTools({ session, view, dialogs }: WorkspaceContext) {
  const { targets, applyEdit } = view;

  /** Said after pages of a digitally signed file were copied into new ones. */
  function signaturesStay(): string {
    const { signatures } = session.state;
    return signatures?.kind === "checked" && signatures.signatures.length > 0
      ? " Digital signatures only count in the original file, so they aren't copied."
      : "";
  }

  function rotate(degrees: RotationDelta) {
    void session.run("rotate the pages", async (pdf) => {
      const result = await pdf.rotatePages(targets, degrees);
      applyEdit(result, `Rotated ${countPages(targets.length)}.`);
    });
  }

  function remove() {
    void session.run("delete the pages", async (pdf) => {
      const result = await pdf.deletePages(targets);
      applyEdit(result, `Deleted ${countPages(targets.length)}. Undo with Ctrl+Z.`, {
        select: EMPTY_SELECTION,
        scrollTo: targets[0],
      });
    });
  }

  /** Move pages so the first of them is at index `to` (they keep their order). */
  function moveTo(pages: number[], to: number) {
    void session.run("move the pages", async (pdf) => {
      const result = await pdf.movePages(pages, to);
      applyEdit(result, `Moved ${countPages(pages.length)}.`, {
        select: selectRun(to, pages.length),
        scrollTo: to,
      });
    });
  }

  function dropBefore(pages: number[], before: number) {
    const to = moveTarget(pages, before);
    if (to !== null) {
      moveTo(pages, to);
    }
  }

  function insertBlank() {
    const at = (targets.at(-1) as number) + 1;
    void session.run("insert a page", async (pdf) => {
      const result = await pdf.insertBlankPages(at, 1);
      applyEdit(result, "Inserted a blank page.", { select: selectRun(at, 1), scrollTo: at });
    });
  }

  function extract() {
    const fileName = session.doc?.fileName ?? "document.pdf";
    void session.run("extract the pages", async (pdf) => {
      const destination = await chooseDestination(derivedName(fileName, describePages(targets)));
      if (!destination) {
        session.say("Not saved.");
        return;
      }
      const outcome = await writeToDestination(destination, await pdf.extractPages(targets));
      session.say(
        `Extracted ${countPages(targets.length)} into ${outcome.fileName ?? "a new PDF"}.${signaturesStay()}`,
      );
    });
  }

  function split(groups: number[][], names: string[]) {
    const fileName = session.doc?.fileName ?? "document.pdf";
    dialogs.close("split");
    void session.run("split the document", async (pdf) => {
      const folder = await chooseFolder();
      if (!folder) {
        session.say("Not saved.");
        return;
      }
      session.say(`Splitting into ${groups.length} files…`);
      const parts = await pdf.splitPages(groups);
      const result = await writeFiles(
        folder,
        parts.map((bytes, i) => ({
          bytes,
          name: derivedName(fileName, names[i] ?? `part-${i + 1}`),
        })),
      );
      session.say(
        `${result === "saved" ? "Saved" : "Downloaded"} ${parts.length} files.${signaturesStay()}`,
      );
    });
  }

  async function addFrom(files: ChosenPdf[], at: number, count: number): Promise<void> {
    const sources = await Promise.all(
      files.map(async (f) => ({
        bytes: new Uint8Array(await f.file.arrayBuffer()),
        password: f.password || undefined,
      })),
    );
    const result = await session.engine().insertPdfs(at, sources);
    const added = result.info.pageCount - count;
    dialogs.close("insert");
    const from = files.length === 1 ? files[0]?.file.name : `${files.length} files`;
    const leftOut =
      result.signaturesLeftOut > 0
        ? " Digital signatures only count in the original file, so they weren't copied."
        : "";
    applyEdit(result, `Added ${countPages(added)} from ${from}.${leftOut}`, {
      select: selectRun(at, added),
      scrollTo: at,
    });
  }

  /** Add pages from other PDFs. An error keeps the dialog open and shows there. */
  async function insertPdfs(files: ChosenPdf[], position: InsertPosition) {
    const { doc } = session;
    if (!doc) {
      return;
    }
    const count = doc.info.pageCount;
    const at = insertIndex(position, view.page, count);
    await session.exclusive(async () => {
      try {
        await addFrom(files, at, count);
      } catch (err) {
        if (isFatalEngineError(err)) {
          dialogs.close("insert");
          session.reportError("add the pages", err);
        } else if (err instanceof PasswordRequiredError) {
          dialogs.change("insert", {
            needsPasswords: true,
            error: "One of these files is password-protected. Enter its password and try again.",
          });
        } else {
          dialogs.change("insert", { error: `Could not add the pages: ${messageOf(err)}` });
        }
      }
    });
  }

  function clickThumbnail(index: number, modifiers: { toggle: boolean; range: boolean }) {
    view.setSelection((s) => clickSelection(s, index, modifiers));
    if (!modifiers.toggle && !modifiers.range) {
      view.goToPage(index);
    }
  }

  return {
    rotate,
    remove,
    moveTo,
    dropBefore,
    insertBlank,
    extract,
    split,
    insertPdfs,
    clickThumbnail,
    openInsert: () =>
      dialogs.open({
        kind: "insert",
        title: "Insert pages from a PDF",
        defaultPosition: "after",
      }),
    openMerge: () => dialogs.open({ kind: "insert", title: "Merge PDFs", defaultPosition: "end" }),
  };
}
