// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Export: pages as pictures, SVG, text or a web page, or as a Word document. The open file
// never changes.

import type { ExportedPage, ExportOptions, PdfWorkerClient } from "@pdfoctopus/core";
import {
  assembleExport,
  crc32,
  EXPORT_TYPES,
  exportFileName,
  filePerPage,
  isFatalEngineError,
  ZIP_TYPE,
} from "@pdfoctopus/core";
import { useRef } from "react";
import type { WordFormat } from "../export/word";
import { skippedPicturesNote, WORD_KINDS, wordFileName } from "../export/word";
import type { Destination, FileKind } from "../saveFile";
import { chooseDestination, writeToDestination } from "../saveFile";
import { countPages, messageOf } from "../session/messages";
import type { WorkspaceContext } from "./context";

/** The most an export collects before saving, in bytes. */
const MAX_EXPORT_BYTES = 1_500_000_000;

export function useExport({ session, dialogs }: WorkspaceContext) {
  /** Set by Stop: the export in progress (Word included) stops before its next page. */
  const stopped = useRef(false);

  /**
   * Choose where the file goes, then make and write it. An error keeps the dialog open and
   * shows there; `write` resolves to what to say, or null when it was stopped.
   */
  function run(
    action: string,
    name: string,
    kind: FileKind,
    write: (pdf: PdfWorkerClient, destination: Destination) => Promise<string | null>,
  ) {
    stopped.current = false;
    void session.run(action, async (pdf) => {
      // Asked first, while the browser still counts it as part of the click.
      const destination = await chooseDestination(name, undefined, kind);
      if (!destination) {
        return;
      }
      try {
        const message = await write(pdf, destination);
        if (message === null) {
          dialogs.change("export", { progress: undefined, error: undefined });
          session.say("Export stopped. Nothing was saved.");
          return;
        }
        dialogs.close("export");
        session.say(message);
      } catch (err) {
        if (isFatalEngineError(err)) {
          dialogs.close("export");
          throw err;
        }
        dialogs.change("export", { progress: undefined, error: messageOf(err) });
      }
    });
  }

  function exportPages(options: ExportOptions, pages: number[]) {
    const { doc } = session;
    if (!doc) {
      return;
    }
    const { fileName } = doc;
    const { pageCount } = doc.info;
    const zipped = filePerPage(options.format) && pages.length > 1;
    const kind = zipped ? ZIP_TYPE : EXPORT_TYPES[options.format];
    const name = exportFileName(fileName, options.format, pages, pageCount);
    run("export the pages", name, kind, async (pdf, destination) => {
      const exported: ExportedPage[] = [];
      let total = 0;
      for (const page of pages) {
        if (stopped.current) {
          return null;
        }
        dialogs.change("export", {
          progress: { done: exported.length, total: pages.length },
          error: undefined,
        });
        const bytes = await pdf.exportPage(page, options);
        total += bytes.byteLength;
        if (total > MAX_EXPORT_BYTES) {
          throw new Error(
            "That's too much to save at once (over 1.5 GB). Choose fewer pages or a lower " +
              "resolution.",
          );
        }
        // Each page's checksum now, while the next one is made, rather than all at the end.
        exported.push({ page, bytes, crc: zipped ? crc32(bytes) : undefined });
      }
      // Stop pressed while the last page was being made.
      if (stopped.current) {
        return null;
      }
      const file = assembleExport(fileName, options.format, exported, pageCount);
      const outcome = await writeToDestination(destination, file.bytes);
      return (
        `Exported ${countPages(pages.length)} as ${outcome.fileName ?? file.name}. ` +
        "The open file isn't changed."
      );
    });
  }

  /**
   * The chosen pages as a Word (.docx) or OpenDocument (.odt) file (export/word.ts), made by
   * the engine on this device a page at a time, as the pages are now. Stop works between
   * pages, until the file is being saved.
   */
  function exportWord(format: WordFormat, pages: number[]) {
    const { doc } = session;
    if (!doc) {
      return;
    }
    const total = pages.length;
    const progress = (done: number, saving?: boolean) =>
      dialogs.change("export", {
        progress: { done, total, word: true, ...(saving && { saving }) },
        error: undefined,
      });
    const name = wordFileName(doc.fileName, format);
    run("export to Word", name, WORD_KINDS[format], async (pdf, destination) => {
      progress(0);
      const result = await pdf.toWord(pages, format, {
        onPage: (done) => progress(done),
        shouldStop: () => stopped.current,
      });
      if (!result || stopped.current) {
        return null;
      }
      // From here on it's saved: Stop is disabled while the file is written.
      progress(total, true);
      const outcome = await writeToDestination(destination, result.bytes);
      return (
        `Exported ${countPages(total)} as ${outcome.fileName ?? "a Word document"}. ` +
        "It's a beta: check tables and complex layouts. The open file isn't changed." +
        skippedPicturesNote(result.skippedImages)
      );
    });
  }

  return {
    exportPages,
    exportWord,
    stop() {
      stopped.current = true;
    },
  };
}
