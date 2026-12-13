// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * PDF to Word (.docx) or OpenDocument text (.odt), in beta, with MuPDF's Word writer, which
 * the engine the web app uses doesn't include. The chosen pages are copied into a new PDF (as
 * they are now, with any unsaved changes and without a password), then, only after the user
 * agrees in the consent dialog, sent to PDFoctopus's conversion server (services/convert,
 * running crates/convert). The document comes back to be saved where the user chose.
 *
 * Not in the desktop app for now: it made Word documents with a second, native copy of MuPDF
 * that added megabytes to the installer. It comes back once the app's own engine can write
 * them.
 */

import { exportStem } from "@pdfoctopus/core";
import { isTauri } from "@tauri-apps/api/core";
import { convertOnServer, ServerConvertError } from "../convertServer/client";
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
  "Text you can edit in a word processor. Beta: tables and complex layouts " +
  "may come through as plain text or only approximately, so check the result.";
export const WORD_BROWSER_NOTE =
  "Made on PDFoctopus's conversion server: you'll be asked before the pages are sent.";
/** Why the desktop app doesn't offer it (see the top of this file). */
export const WORD_DESKTOP_NOTE =
  "Not in the desktop app yet: it's coming back, made on your computer. " +
  "For now, the web app can make Word documents on PDFoctopus's conversion server.";

/** Whether this app can make Word documents: in a browser, on the conversion server. */
export function canExportWord(): boolean {
  return !isTauri();
}

/** Whether Word documents are made on the conversion server, after consent: always, for now. */
export function wordOnServer(): boolean {
  return true;
}

/** "Report.pdf" → "Report.docx". */
export function wordFileName(fileName: string, format: WordFormat): string {
  return `${exportStem(fileName)}.${WORD_KINDS[format].extension}`;
}

export class WordExportError extends Error {
  constructor(
    /** The conversion server's reason, e.g. "busy", or "cancelled" when stopped. */
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "WordExportError";
  }
}

/** An error with a code (`{ code, message }`), or anything else thrown, as one error. */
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
 * the conversion server: call it only once the user has agreed to send the pages. Throws a
 * WordExportError.
 */
export async function convertToWord(
  pdf: Uint8Array,
  format: WordFormat,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (signal?.aborted) throw cancelled();
  try {
    return (await convertOnServer({ kind: "word", format }, pdf, signal)).bytes;
  } catch (err) {
    if (err instanceof ServerConvertError) throw new WordExportError(err.code, err.message);
    throw wordError(err);
  }
}

/** A conversion that can be stopped at any point. */
export interface WordConversion {
  result: Promise<Uint8Array>;
  /** Stops it: `result` then fails with the code "cancelled". */
  cancel(): void;
}

export function startWordConversion(pdf: Uint8Array, format: WordFormat): WordConversion {
  const abort = new AbortController();
  return {
    result: convertToWord(pdf, format, abort.signal),
    // Aborting the upload is enough: the server stops when the request goes.
    cancel: () => abort.abort(),
  };
}
