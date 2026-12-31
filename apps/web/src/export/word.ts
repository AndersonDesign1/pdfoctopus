// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * PDF to Word (.docx) or OpenDocument text (.odt), in beta, made on this device by the PDF
 * engine itself (packages/core/src/word.ts, with MuPDF's own DOCX/ODT writer), a page at a
 * time, in the web app and the desktop app alike. Nothing is uploaded. The chosen pages are
 * converted as they are now, with any unsaved changes and without a password.
 */

import type { WordFormat } from "@pdfoctopus/core";
import { exportStem } from "@pdfoctopus/core";
import type { FileKind } from "../saveFile";

export type { WordFormat };

export const WORD_KINDS: Readonly<Record<WordFormat, FileKind>> = {
  docx: {
    label: "Word document",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    extension: "docx",
  },
  odt: {
    label: "OpenDocument text",
    mime: "application/vnd.oasis.opendocument.text",
    extension: "odt",
  },
};

/** What the export offers, and the note that goes with it. */
export const WORD_LABEL = "Word document (beta)";
export const WORD_NOTE =
  "Text you can edit in a word processor, made on this device. Beta: tables and complex " +
  "layouts may come through as plain text or only approximately, so check the result.";

/** "Report.pdf" → "Report.docx". */
export function wordFileName(fileName: string, format: WordFormat): string {
  return `${exportStem(fileName)}.${WORD_KINDS[format].extension}`;
}

/** What to add to the "Exported" message when pictures were left out. */
export function skippedPicturesNote(skipped: number): string {
  if (skipped === 0) {
    return "";
  }
  return skipped === 1
    ? " One picture couldn't be read and was left out."
    : ` ${skipped} pictures couldn't be read and were left out.`;
}
