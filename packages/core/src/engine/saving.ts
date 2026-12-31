// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Saving, which only appends unless the file has to be rewritten, and smaller copies.

import * as mupdf from "mupdf";
import type { CompressSetting } from "../compress";
import { REBUILD_OPTIONS, shrinkImages, shrinksImages } from "../compress";
import { IncrementalSaveError } from "../errors";
import { encryptOptions } from "../security";
import type { EngineContext } from "./context";
import { securityInfo } from "./passwords";
import type { CompressResult } from "./types";

/**
 * Save the document. Incremental by default: the original bytes are kept as-is and
 * any changes are appended to the end of the file, so existing signatures stay valid.
 *
 * If the file can't be saved incrementally (for example, it was damaged and had to be
 * repaired), this throws. Callers must then ask the user and pass `incremental: false`
 * to rewrite the whole file; it is never done silently.
 */
export function save(
  ctx: EngineContext,
  { incremental = true }: { incremental?: boolean } = {},
): Uint8Array {
  const pdf = ctx.requireDoc().asPDF();
  if (!pdf) {
    throw new Error("Not a PDF document");
  }
  // After a redaction an incremental save would keep the removed content in the original
  // bytes at the start of the file, so the whole file is always rewritten. (The user agreed
  // to that when applying the redactions.)
  if (ctx.redacted) {
    incremental = false;
  }
  // Adding or removing a password rewrites the whole file too (agreed to when setting it).
  const change = ctx.securityChange;
  if (change) {
    incremental = false;
  }
  // Just signed, and not changed since: the signed file is the file. (An update with nothing
  // in it would be harmless, but there's no reason to add one.)
  if (incremental && ctx.signedFile && ctx.changes === 0) {
    return ctx.signedFile.slice();
  }
  if (incremental && !pdf.canBeSavedIncrementally()) {
    throw new IncrementalSaveError();
  }
  // "compress" deflates streams that are written uncompressed. MuPDF stores a stamp's image
  // as raw pixels, which would make a signed file several megabytes bigger. In an
  // incremental save it only applies to the objects being appended, never to the original.
  const security =
    change?.kind === "protect"
      ? `,${encryptOptions(change.spec)}`
      : change?.kind === "remove"
        ? ",encrypt=none"
        : "";
  const buffer = pdf.saveToBuffer(
    incremental ? "incremental,compress" : `garbage,compress${security}`,
  );
  let bytes: Uint8Array;
  try {
    bytes = buffer.asUint8Array().slice();
  } finally {
    buffer.destroy();
  }
  if (ctx.redacted) {
    // A redacted file has been written out: the redaction is final now. Undo would bring the
    // removed content back into the document, and the next save would write it out again.
    ctx.undoStack = [];
    ctx.redoStack = [];
  }
  if (incremental && ctx.base?.startxref != null) {
    // After a first save, MuPDF writes later updates as if the earlier one had been appended
    // to the original file, so their trailer points (/Prev) at a section that isn't there.
    // Each save is the original bytes plus one update, so point it back at the original's.
    bytes = fixUpdatePrev(bytes, ctx.base.length, ctx.base.startxref);
  }
  return bytes;
}

/**
 * The file as it would be saved now, for working out where its bytes go (sizeBreakdown.ts),
 * with the password to open it. A file that would be rewritten on saving (redactions, a
 * password change) comes as a rewritten, unprotected copy, which has no earlier versions.
 * Only the bytes are made here; the analysis runs elsewhere (see PdfWorkerClient.sizeBreakdown),
 * so a failure in it can't take this document down.
 */
export function sizeSource(ctx: EngineContext): { bytes: Uint8Array; password: string } {
  const pdf = ctx.requirePdf();
  if (ctx.redacted || ctx.securityChange || !pdf.canBeSavedIncrementally()) {
    const buffer = pdf.saveToBuffer("garbage,compress,encrypt=none");
    try {
      return { bytes: buffer.asUint8Array().slice(), password: "" };
    } finally {
      buffer.destroy();
    }
  }
  return { bytes: save(ctx), password: ctx.password ?? "" };
}

/**
 * A smaller copy of the document as it is now (with any edits): rebuilt, and with "balanced"
 * or "smallest", its pictures scaled down and saved as JPEG. The open document isn't
 * changed. A password set or removed in the Password dialog applies to the copy too. A file
 * with a password that isn't being changed can't be compressed: its passwords aren't known,
 * so the copy couldn't be protected the same way.
 *
 * A search for a target size makes several copies one request at a time;
 * it passes the `generation` it started on, so a different document opened in between is
 * refused rather than compressed.
 */
export function compressedCopy(
  ctx: EngineContext,
  preset: CompressSetting,
  generation?: number,
): CompressResult {
  const pdf = ctx.requirePdf();
  if (generation !== undefined && generation !== ctx.generation) {
    throw new Error("The document changed while it was being compressed");
  }
  shrinksImages(preset); // Only to check the setting: it throws if it isn't one.
  const security = securityInfo(ctx);
  if (security.encrypted && security.pending === "none") {
    throw new Error(
      "This file has a password. To compress it, remove its password or set a new one first " +
        "(Password).",
    );
  }
  if (!security.canChange) {
    throw new Error("Unlock the permissions with the permissions password first");
  }
  // A plain, unencrypted copy to work on, so the open document isn't touched. Its bytes are
  // copied out of MuPDF's memory, which moves as it grows (opening the copy grows it).
  const plain = pdf.saveToBuffer("encrypt=none");
  let copy: mupdf.Document | null = null;
  try {
    const bytes = plain.asUint8Array().slice();
    plain.destroy();
    copy = mupdf.Document.openDocument(bytes, "application/pdf");
    const copyPdf = copy.asPDF() as mupdf.PDFDocument;
    const { images } = shrinkImages(copyPdf, preset);
    const change = ctx.securityChange;
    const protect = change?.kind === "protect" ? `,${encryptOptions(change.spec)}` : "";
    const out = copyPdf.saveToBuffer(`${REBUILD_OPTIONS}${protect}`);
    try {
      return { bytes: out.asUint8Array().slice(), images };
    } finally {
      out.destroy();
    }
  } finally {
    copy?.destroy();
  }
}

/** Where the last cross-reference section of a PDF starts (its final `startxref`), or null. */
export function lastStartxref(bytes: Uint8Array): number | null {
  // It's within the last few hundred bytes of a well-formed file; allow some junk after it.
  const tail = new TextDecoder("latin1").decode(bytes.subarray(Math.max(0, bytes.length - 4096)));
  const matches = [...tail.matchAll(/startxref\s+(\d+)/g)];
  const last = matches.at(-1);
  return last ? Number(last[1]) : null;
}

/**
 * Make the update appended to `base` original bytes point back (/Prev) at the original's last
 * cross-reference section. Only the update is touched, so the original bytes stay identical.
 * Changing the number's length is safe: the trailer comes after everything its offsets point to.
 */
export function fixUpdatePrev(bytes: Uint8Array, baseLength: number, prev: number): Uint8Array {
  const latin1 = new TextDecoder("latin1");
  const update = latin1.decode(bytes.subarray(baseLength));
  // MuPDF writes a classic trailer for the update, or, for a file that uses cross-reference
  // streams, a last object with /Type /XRef whose dictionary (never compressed) has the /Prev.
  let from = update.lastIndexOf("trailer");
  let to = update.length;
  if (from < 0) {
    const xref = update.lastIndexOf("/XRef");
    if (xref < 0) {
      return bytes;
    }
    from = update.lastIndexOf("<<", xref);
    to = update.indexOf("stream", xref);
    if (from < 0 || to < 0) {
      return bytes;
    }
  }
  const match = /\/Prev\s+(\d+)/.exec(update.slice(from, to));
  if (!match || Number(match[1]) === prev) {
    return bytes;
  }
  const at = baseLength + from + match.index;
  const replacement = new TextEncoder().encode(`/Prev ${prev}`);
  const out = new Uint8Array(bytes.length - match[0].length + replacement.length);
  out.set(bytes.subarray(0, at), 0);
  out.set(replacement, at);
  out.set(bytes.subarray(at + match[0].length), at + replacement.length);
  return out;
}
