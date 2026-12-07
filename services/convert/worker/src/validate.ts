// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Checking a conversion request before anything reaches a conversion server: the route, the
 * kind of file asked for, its size (from `Content-Length` before reading, and again while
 * reading, so a missing or wrong length can't get past it), and that the bytes look like what
 * they claim to be. The file is only ever held in memory here.
 */

import { isOfficeType, LIMITS, ROUTES, type WordFormat } from "@pdfoctopus/convert-api";

export type Job = { kind: "office"; type: string } | { kind: "word"; format: WordFormat };

export type Problem = { reason: "unsupported" | "too_large"; message: string };

/** The job a URL asks for, or why it can't be done. */
export function jobFor(url: URL): Job | Problem {
  if (url.pathname === ROUTES.officeToPdf) {
    const type = (url.searchParams.get("type") ?? "").toLowerCase();
    if (!isOfficeType(type)) {
      return {
        reason: "unsupported",
        message: `Word, Excel, PowerPoint and OpenDocument files can be converted; "${type.slice(0, 16)}" can't.`,
      };
    }
    return { kind: "office", type };
  }
  if (url.pathname === ROUTES.pdfToWord) {
    const format = url.searchParams.get("format") ?? "docx";
    if (format !== "docx" && format !== "odt") {
      return { reason: "unsupported", message: "PDFs can be converted to docx or odt." };
    }
    return { kind: "word", format };
  }
  return { reason: "unsupported", message: "There's no such conversion." };
}

export function tooLarge(maxBytes = LIMITS.maxFileBytes): Problem {
  return {
    reason: "too_large",
    message: `Files up to ${Math.round(maxBytes / (1024 * 1024))} MB can be converted.`,
  };
}

/** Refuses a declared `Content-Length` over the limit before the body is read. */
export function checkDeclaredLength(
  headers: Headers,
  maxBytes = LIMITS.maxFileBytes,
): Problem | null {
  const declared = headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) return tooLarge(maxBytes);
  return null;
}

/**
 * Reads the body into memory, stopping as soon as it's over `maxBytes` (whatever
 * `Content-Length` said). Null for a body that's too large.
 */
export async function readBody(
  body: ReadableStream<Uint8Array> | null,
  maxBytes = LIMITS.maxFileBytes,
): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

const ZIP = [0x50, 0x4b, 0x03, 0x04];
const CFB = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const RTF = [...new TextEncoder().encode("{\\rtf")];
const PDF = [...new TextEncoder().encode("%PDF-")];

function startsWith(bytes: Uint8Array, magic: number[], at = 0): boolean {
  return magic.every((b, i) => bytes[at + i] === b);
}

/** Whether the bytes look like the job's kind of file (a first check; the converter decides). */
export function looksRight(job: Job, bytes: Uint8Array): boolean {
  if (job.kind === "word") {
    // Readers accept "%PDF-" anywhere in the first kilobyte, after junk some tools add.
    const head = bytes.subarray(0, 1024);
    for (let i = 0; i + PDF.length <= head.length; i++) {
      if (startsWith(head, PDF, i)) return true;
    }
    return false;
  }
  // An Office file is a ZIP (2007+ and OpenDocument), a Compound File (97-2003, and any
  // password-protected 2007+ file) or RTF, whatever its extension says: Word opens RTF saved
  // as .doc, and a renamed file is still converted by its content.
  return startsWith(bytes, ZIP) || startsWith(bytes, CFB) || startsWith(bytes, RTF);
}
