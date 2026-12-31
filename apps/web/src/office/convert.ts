// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Word, Excel and PowerPoint files to PDF. In the desktop app on Windows, the Microsoft Office
 * installed on the PC converts them (apps/desktop/src-tauri/src/office): the file's bytes go
 * to the app's own native side, Office makes the PDF from a copy in a temporary folder, and the
 * PDF comes back to be opened as a new, unsaved document. Nothing goes over the network. In
 * the browser, only once the user agrees in the consent dialog, the file is sent to
 * PDFoctopus's conversion server (services/convert, LibreOffice); its name is never sent.
 */

import { LIMITS } from "@pdfoctopus/convert-api";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { convertOnServer, ServerConvertError } from "../convertServer/client";

export type OfficeApp = "word" | "excel" | "powerpoint";

/**
 * Which Office app converts which kind of file. Keep in step with EXTENSIONS in
 * apps/desktop/src-tauri/src/office/mod.rs (convert.test.ts compares the two).
 */
export const OFFICE_EXTENSIONS: Readonly<Record<string, OfficeApp>> = {
  doc: "word",
  docx: "word",
  docm: "word",
  rtf: "word",
  odt: "word",
  xls: "excel",
  xlsx: "excel",
  xlsm: "excel",
  xlsb: "excel",
  ods: "excel",
  ppt: "powerpoint",
  pptx: "powerpoint",
  pptm: "powerpoint",
  pps: "powerpoint",
  ppsx: "powerpoint",
  odp: "powerpoint",
};

export const OFFICE_APP_NAMES: Readonly<Record<OfficeApp, string>> = {
  word: "Microsoft Word",
  excel: "Microsoft Excel",
  powerpoint: "Microsoft PowerPoint",
};

const KINDS: Readonly<Record<OfficeApp, string>> = {
  word: "Word document",
  excel: "Excel workbook",
  powerpoint: "PowerPoint presentation",
};

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot < 0 ? "" : fileName.slice(dot + 1).toLowerCase();
}

/** The Office app that converts a file with this name, if any. */
export function officeAppFor(fileName: string): OfficeApp | null {
  return Object.hasOwn(OFFICE_EXTENSIONS, extensionOf(fileName))
    ? (OFFICE_EXTENSIONS[extensionOf(fileName)] ?? null)
    : null;
}

export function isPdfName(fileName: string, type = ""): boolean {
  return type === "application/pdf" || fileName.toLowerCase().endsWith(".pdf");
}

/** "Report.docx" → "Report.pdf". */
export function pdfNameFor(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  return `${stem || "document"}.pdf`;
}

/** Which Office apps can convert on this PC (all false outside the desktop app on Windows). */
export interface OfficeAvailability {
  supported: boolean;
  word: boolean;
  excel: boolean;
  powerpoint: boolean;
}

export const NO_OFFICE: OfficeAvailability = {
  supported: false,
  word: false,
  excel: false,
  powerpoint: false,
};

/** What the browser can open: every Office type, converted on the server after consent. */
export const SERVER_OFFICE: OfficeAvailability = {
  supported: true,
  word: true,
  excel: true,
  powerpoint: true,
};

/** Asks the desktop app which Office apps are installed. Never starts any of them. */
export async function officeAvailability(): Promise<OfficeAvailability> {
  if (!isTauri()) {
    return NO_OFFICE;
  }
  try {
    return { ...NO_OFFICE, ...(await invoke<OfficeAvailability>("office_apps")) };
  } catch {
    return NO_OFFICE;
  }
}

/** Whether any Office app can convert here. */
export function canConvertOffice(apps: OfficeAvailability): boolean {
  return apps.supported && (apps.word || apps.excel || apps.powerpoint);
}

/** The Open dialog's file types: PDFs, and the Office files this PC can convert. */
export function acceptList(apps: OfficeAvailability): string {
  const office = apps.supported
    ? Object.entries(OFFICE_EXTENSIONS)
        .filter(([, app]) => apps[app])
        .map(([ext]) => `.${ext}`)
    : [];
  return ["application/pdf", ".pdf", ...office].join(",");
}

/** What the drop overlay says. */
export function dropHint(apps: OfficeAvailability, picture: boolean): string {
  const what = canConvertOffice(apps) ? "a PDF, or a Word, Excel or PowerPoint file," : "a PDF";
  return picture
    ? `Drop ${what} to open it, or a picture to put it on the page`
    : `Drop ${what} to open it`;
}

/** What opening a file means: open it, convert it first, or tell the user why not. */
export type OpenRoute =
  { kind: "pdf" } | { kind: "convert"; app: OfficeApp } | { kind: "refuse"; message: string };

/**
 * The desktop app's native side converts (or explains why not); in the browser the
 * conversion server does, once the user agrees (session/opening.ts asks first).
 */
export function routeFile(fileName: string, type: string): OpenRoute {
  if (isPdfName(fileName, type)) {
    return { kind: "pdf" };
  }
  const app = officeAppFor(fileName);
  if (!app) {
    return { kind: "refuse", message: `${fileName} isn't a PDF.` };
  }
  return { kind: "convert", app };
}

/** What the file is, for the consent dialog: "Deck.pptx (a PowerPoint presentation)". */
export function describeOfficeFile(fileName: string, app: OfficeApp): string {
  return `${fileName} (a ${KINDS[app]})`;
}

/** Who converts: Microsoft Office on this PC, or (`server`) PDFoctopus's conversion server. */
export function converterName(app: OfficeApp, server: boolean): string {
  return server ? "PDFoctopus's conversion server" : OFFICE_APP_NAMES[app];
}

export function convertingMessage(fileName: string, app: OfficeApp, server = false): string {
  return `Converting ${fileName} to PDF with ${converterName(app, server)}…`;
}

/** Codes the desktop app's errors carry (OfficeError::code in office/error.rs). */
export type ConversionErrorCode =
  | "not-supported"
  | "unknown-type"
  | "too-large"
  | "busy"
  | "not-installed"
  | "in-use"
  | "password"
  | "corrupt"
  | "timeout"
  | "cancelled"
  | "failed";

export class OfficeConversionError extends Error {
  constructor(
    readonly code: ConversionErrorCode | string,
    message: string,
  ) {
    super(message);
    this.name = "OfficeConversionError";
  }
}

/** The desktop app's error (`{ code, message }`), or anything else thrown, as one error. */
export function conversionError(err: unknown): OfficeConversionError {
  if (err instanceof OfficeConversionError) {
    return err;
  }
  if (
    typeof err === "object" &&
    err !== null &&
    typeof (err as { code?: unknown }).code === "string" &&
    typeof (err as { message?: unknown }).message === "string"
  ) {
    const { code, message } = err as { code: string; message: string };
    return new OfficeConversionError(code, message);
  }
  const detail = err instanceof Error ? err.message : String(err);
  return new OfficeConversionError("failed", `The file couldn't be converted: ${detail}`);
}

const cancelled = () => new OfficeConversionError("cancelled", "The conversion was cancelled.");

/** Sends an Office file to the conversion server (the browser, after consent). */
async function convertOnTheServer(file: File, signal?: AbortSignal): Promise<Uint8Array> {
  const type = extensionOf(file.name);
  if (!officeAppFor(file.name)) {
    throw new OfficeConversionError("unknown-type", `${file.name} isn't an Office file.`);
  }
  // Refused before the file is read into memory, let alone sent.
  if (file.size > LIMITS.maxFileBytes) {
    throw new OfficeConversionError(
      "too_large",
      `The conversion server takes files up to ${LIMITS.maxFileBytes / (1024 * 1024)} MB. Nothing was sent.`,
    );
  }
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return (await convertOnServer({ kind: "office", type }, bytes, signal)).bytes;
  } catch (err) {
    if (err instanceof ServerConvertError) {
      throw new OfficeConversionError(err.code, err.message);
    }
    throw conversionError(err);
  }
}

/**
 * Converts an Office file to PDF: with the desktop app, or in the browser with the conversion
 * server (call it there only once the user has agreed). Throws an OfficeConversionError.
 */
export async function convertOfficeFile(file: File, signal?: AbortSignal): Promise<Uint8Array> {
  if (signal?.aborted) {
    throw cancelled();
  }
  if (!isTauri()) {
    return convertOnTheServer(file, signal);
  }
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    // Cancelled while the file was being read: Office is never started.
    if (signal?.aborted) {
      throw cancelled();
    }
    const pdf = await invoke<ArrayBuffer>("convert_office", bytes, {
      headers: { "x-file-name": encodeURIComponent(file.name) },
    });
    // Cancelled too late to stop Office: the PDF is dropped.
    if (signal?.aborted) {
      throw cancelled();
    }
    return new Uint8Array(pdf);
  } catch (err) {
    throw conversionError(err);
  }
}

/**
 * Asks the desktop app to cancel the conversion running. False when none is running (yet):
 * the native side registers it a moment after the file arrives.
 */
export async function cancelOfficeConversion(): Promise<boolean> {
  try {
    return (await invoke<boolean>("cancel_office_conversion")) === true;
  } catch {
    // The app is gone: nothing to cancel.
    return false;
  }
}

/** A conversion that can be cancelled at any point, before Office has even started. */
export interface OfficeConversion {
  result: Promise<Uint8Array>;
  /** Stops it: `result` then fails with the code "cancelled". */
  cancel(): void;
}

/** How often a cancel is sent again until the native side has the conversion to cancel. */
const CANCEL_RETRY_MS = 200;

export function startOfficeConversion(file: File): OfficeConversion {
  const abort = new AbortController();
  let settled = false;
  const result = convertOfficeFile(file, abort.signal).finally(() => {
    settled = true;
  });
  return {
    result,
    cancel() {
      if (abort.signal.aborted) {
        return;
      }
      abort.abort();
      // In the browser, aborting stops the upload, or the wait for the answer. A conversion
      // the server has already started is ended by the Worker when the request goes away, and
      // still counts (PRIVACY.md); its file is never shown.
      if (!isTauri()) {
        return;
      }
      // The file may still be on its way to the native side, which registers the conversion
      // only once it has it: keep asking until it's cancelled there, or over.
      const send = async () => {
        while (!settled && !(await cancelOfficeConversion())) {
          await new Promise((resolve) => setTimeout(resolve, CANCEL_RETRY_MS));
        }
      };
      void send();
    },
  };
}
