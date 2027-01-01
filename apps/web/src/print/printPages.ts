// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Printing pages of an open PDF. How to use it:
//
// 1. A "Print" item under More, "Print" in Find an action, and Ctrl+P (⌘P on a Mac, with
//    preventDefault, or the browser prints the app's own window) open <PrintDialog>.
// 2. Its onPrint gives the pages. Call `printPages` with the client of the document they're
//    from, show `onProgress` in the dialog, and abort the signal from its onStop.
// 3. When it resolves, close the dialog, and show `printMessage(result)` if there is one.
//    Errors are readable, and can be shown in the dialog like an export's; a fatal engine error
//    is thrown as it is.
//
// Nothing here remembers a document: everything comes in with the call. Pages are drawn by the
// engine with unsaved changes, annotations, form answers and signatures, on white.

import type { PageSize, PrintPage } from "@pdfoctopus/core";
import { isTauri } from "@tauri-apps/api/core";
import { PrintFrame } from "./printFrame";
import { layoutFor } from "./printLayout";
import { MAX_JOB_BYTES, printDpi } from "./printPlan";

/** The part of PdfWorkerClient printing needs. */
export interface PrintClient {
  printPage(page: number, dpi: number): Promise<PrintPage>;
}

export interface PrintJob {
  client: PrintClient;
  /** The pages to print (0-based), in order. */
  pages: readonly number[];
  /** The size of every page of the document (DocumentInfo.pages). */
  sizes: readonly PageSize[];
  /** What the print is called in the print window and the printer's queue. */
  fileName: string;
  signal?: AbortSignal;
  /** How many pages are ready. */
  onProgress?(done: number, total: number): void;
}

/** "stopped": the signal was aborted. "not-opened": nothing says a print window opened. */
export type PrintResult = "opened" | "stopped" | "not-opened";

/** Make the pages ready, then open the browser's or the system's print window. */
export async function printPages(job: PrintJob): Promise<PrintResult> {
  const { client, pages, sizes, signal, onProgress } = job;
  if (pages.length === 0) {
    throw new Error("Choose at least one page.");
  }
  if (signal?.aborted) {
    return "stopped";
  }
  const layout = layoutFor(navigator.userAgent, isTauri());
  const dpi = printDpi(
    pages.flatMap((page) => sizes[page] ?? []),
    layout,
  );
  const frame = await PrintFrame.open(job.fileName, layout);
  try {
    let bytes = 0;
    for (const [done, page] of pages.entries()) {
      onProgress?.(done, pages.length);
      const printed = await client.printPage(page, dpi);
      if (signal?.aborted) {
        frame.discard();
        return "stopped";
      }
      bytes += printed.bytes.byteLength;
      if (bytes > MAX_JOB_BYTES) {
        throw new Error("That's too much to print at once. Choose fewer pages.");
      }
      await frame.add(printed);
    }
    onProgress?.(pages.length, pages.length);
    // Stop pressed while the last page was loading.
    if (signal?.aborted) {
      frame.discard();
      return "stopped";
    }
  } catch (err) {
    frame.discard();
    throw err;
  }
  return (await frame.print()) ? "opened" : "not-opened";
}

/** What to tell the user after printing, if anything: the print window says the rest. */
export function printMessage(result: PrintResult): string | null {
  if (result === "stopped") {
    return "Printing stopped. Nothing was sent to the printer.";
  }
  return result === "not-opened"
    ? "The print window didn't open here. Save the PDF and print it from another app."
    : null;
}
