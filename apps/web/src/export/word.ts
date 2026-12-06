// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * PDF to Word (.docx) or OpenDocument text (.odt), in beta. Only the desktop app can: it has
 * MuPDF's Word writer built in (apps/desktop/src-tauri/src/word), which the engine the web app
 * uses doesn't include. The chosen pages are copied into a new PDF (as they are now, with any
 * unsaved changes and without a password), sent to the app's own native side, and the
 * document comes back to be saved where the user chose. Nothing goes over the network. The
 * web app doesn't offer it: it would need a server, and nothing is uploaded.
 */

import { exportStem } from "@pdfoctopus/core";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { FileKind } from "../saveFile";

export type WordFormat = "docx" | "odt";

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
  "Text you can edit in Word, LibreOffice or Google Docs. Beta: tables and complex layouts " +
  "may come through as plain text or only approximately, so check the result.";
export const WORD_BROWSER_NOTE =
  "Only in the PDFoctopus desktop app for now: it converts on your computer, and the web " +
  "app doesn't upload your files.";

/** Whether this app can make Word documents: the desktop app only. */
export function canExportWord(): boolean {
  return isTauri();
}

/** "Report.pdf" → "Report.docx". */
export function wordFileName(fileName: string, format: WordFormat): string {
  return `${exportStem(fileName)}.${WORD_KINDS[format].extension}`;
}

export class WordExportError extends Error {
  constructor(
    /** WordError::code in apps/desktop/src-tauri/src/word/mod.rs, e.g. "cancelled". */
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "WordExportError";
  }
}

/** The desktop app's error (`{ code, message }`), or anything else thrown, as one error. */
export function wordError(err: unknown): WordExportError {
  if (err instanceof WordExportError) return err;
  if (
    typeof err === "object" &&
    err !== null &&
    typeof (err as { code?: unknown }).code === "string" &&
    typeof (err as { message?: unknown }).message === "string"
  ) {
    const { code, message } = err as { code: string; message: string };
    return new WordExportError(code, message);
  }
  const detail = err instanceof Error ? err.message : String(err);
  return new WordExportError("failed", `The Word document couldn't be made: ${detail}`);
}

const cancelled = () => new WordExportError("cancelled", "The export was stopped.");

/**
 * Converts a PDF (its bytes, which are sent as they are) to a Word or OpenDocument file with
 * the desktop app. Throws a WordExportError.
 */
export async function convertToWord(
  pdf: Uint8Array,
  format: WordFormat,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (!canExportWord()) throw new WordExportError("not-supported", WORD_BROWSER_NOTE);
  if (signal?.aborted) throw cancelled();
  try {
    const document = await invoke<ArrayBuffer>("convert_to_word", pdf, {
      headers: { "x-word-format": format },
    });
    // Stopped too late to stop the conversion: the document is dropped.
    if (signal?.aborted) throw cancelled();
    return new Uint8Array(document);
  } catch (err) {
    throw wordError(err);
  }
}

/**
 * Asks the desktop app to stop the conversion running. False when none is running (yet): the
 * native side registers it a moment after the PDF arrives.
 */
export async function cancelWordConversion(): Promise<boolean> {
  try {
    return (await invoke<boolean>("cancel_word_conversion")) === true;
  } catch {
    return false;
  }
}

/** A conversion that can be stopped at any point. */
export interface WordConversion {
  result: Promise<Uint8Array>;
  /** Stops it: `result` then fails with the code "cancelled". */
  cancel(): void;
}

/** How often a cancel is sent again until the native side has the conversion to cancel. */
const CANCEL_RETRY_MS = 200;

export function startWordConversion(pdf: Uint8Array, format: WordFormat): WordConversion {
  const abort = new AbortController();
  let settled = false;
  const result = convertToWord(pdf, format, abort.signal).finally(() => {
    settled = true;
  });
  return {
    result,
    cancel() {
      if (abort.signal.aborted) return;
      abort.abort();
      // The PDF may still be on its way to the native side: keep asking until the
      // conversion is cancelled there, or over.
      const send = async () => {
        while (!settled && !(await cancelWordConversion())) {
          await new Promise((resolve) => setTimeout(resolve, CANCEL_RETRY_MS));
        }
      };
      void send();
    },
  };
}
