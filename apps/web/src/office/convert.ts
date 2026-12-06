// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Word, Excel and PowerPoint files to PDF. In the desktop app on Windows, the Microsoft Office
 * installed on the PC converts them (apps/desktop/src-tauri/src/office): the file's bytes go
 * to the app's own native side, Office makes the PDF from a copy in a temporary folder, and the
 * PDF comes back to be opened as a new, unsaved document. Nothing goes over the network. In
 * the browser these files only get a message: nothing is uploaded.
 */

import { invoke, isTauri } from "@tauri-apps/api/core";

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

/** Asks the desktop app which Office apps are installed. Never starts any of them. */
export async function officeAvailability(): Promise<OfficeAvailability> {
  if (!isTauri()) return NO_OFFICE;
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
  | { kind: "pdf" }
  | { kind: "convert"; app: OfficeApp }
  | { kind: "refuse"; message: string };

/** `desktop`: running in the desktop app, where the native side converts or explains. */
export function routeFile(fileName: string, type: string, desktop: boolean): OpenRoute {
  if (isPdfName(fileName, type)) return { kind: "pdf" };
  const app = officeAppFor(fileName);
  if (!app) return { kind: "refuse", message: `${fileName} isn't a PDF.` };
  if (desktop) return { kind: "convert", app };
  return { kind: "refuse", message: browserOfficeMessage(fileName, app) };
}

export function browserOfficeMessage(fileName: string, app: OfficeApp): string {
  return (
    `${fileName} is a ${KINDS[app]}. Converting Word, Excel and PowerPoint files to PDF is ` +
    "coming to the web app. For now it needs the PDFoctopus desktop app for Windows, which " +
    "uses the Microsoft Office installed on your PC. Nothing was uploaded."
  );
}

export function convertingMessage(fileName: string, app: OfficeApp): string {
  return `Converting ${fileName} to PDF with ${OFFICE_APP_NAMES[app]}…`;
}

/** Codes the desktop app's errors carry (OfficeError::code in office/mod.rs). */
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
  if (err instanceof OfficeConversionError) return err;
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

/** Converts an Office file to PDF with the desktop app. Throws an OfficeConversionError. */
export async function convertOfficeFile(file: File): Promise<Uint8Array> {
  if (!isTauri()) {
    const app = officeAppFor(file.name) ?? "word";
    throw new OfficeConversionError("not-supported", browserOfficeMessage(file.name, app));
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    const pdf = await invoke<ArrayBuffer>("convert_office", bytes, {
      headers: { "x-file-name": encodeURIComponent(file.name) },
    });
    return new Uint8Array(pdf);
  } catch (err) {
    throw conversionError(err);
  }
}

/** Cancels the conversion running, if any; it then fails with the code "cancelled". */
export async function cancelOfficeConversion(): Promise<void> {
  try {
    await invoke("cancel_office_conversion");
  } catch {
    // Nothing running, or the app is gone: nothing to cancel.
  }
}
