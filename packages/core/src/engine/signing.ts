// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Certificate signatures (PAdES). Signing happens in two steps, because the signature itself is
// made outside the engine (with the user's key, in packages/sign): prepareSignature saves the
// file with a signature dictionary and room for the signature, and finishSignature writes the
// signature in. The signed file then becomes the open document, so later changes are added
// after the signature and leave it valid.

import * as mupdf from "mupdf";
import { MIN_FIELD_SIZE } from "../formBuild";
import {
  DEFAULT_SIGNATURE_SIZE,
  findPlaceholders,
  MAX_SIGNATURE_SIZE,
  writeByteRange,
  writeSignature,
} from "../signature";
import type { SignatureInspection } from "../signatureCheck";
import { inspectSignatures } from "../signatureCheck";
import type { SignatureFieldInfo } from "../signatureField";
import { listSignatureFields, MAX_SIGNATURE_TEXT, placeSignature } from "../signatureField";
import { checkRect } from "./checks";
import type { EngineContext } from "./context";
import { checkOnPage } from "./pageGeometry";
import { securityInfo } from "./passwords";
import { save } from "./saving";
import type { PreparedSignature, SignatureSpec, SignedResult } from "./types";

/** Every signature field in the document, signed or not. */
export function signatureFields(ctx: EngineContext): SignatureFieldInfo[] {
  return listSignatureFields(ctx.requirePdf());
}

/**
 * The signatures in the file as it was opened (or as last signed), with what was changed
 * after each one. Unsaved changes aren't included: they aren't signed or saved yet. The
 * file comes back too, for the cryptographic check (packages/sign).
 */
export function inspectOpenedSignatures(ctx: EngineContext): SignatureInspection {
  // Not a PDF (an HTML file, say): no signatures, rather than an error.
  ctx.requireDoc();
  const bytes = ctx.signedBytes;
  if (!bytes) {
    return { file: null, signatures: [], truncated: false, skipped: 0 };
  }
  // A separate copy of the file, so unsaved changes in the open document don't count.
  const current = mupdf.Document.openDocument(bytes, "application/pdf");
  try {
    const pdf = current.asPDF();
    const unlocked =
      !current.needsPassword() || current.authenticatePassword(ctx.password ?? "") !== 0;
    if (!pdf || !unlocked) {
      return { file: null, signatures: [], truncated: false, skipped: 0 };
    }
    return inspectSignatures(bytes, pdf);
  } finally {
    current.destroy();
  }
}

/**
 * Why the document can't be signed as it is, or null if it can. Signing always appends to
 * the file, so anything that makes the next save rewrite it rules signing out.
 */
function signingBlocker(ctx: EngineContext, pdf: mupdf.PDFDocument): string | null {
  if (ctx.redacted) {
    return "Redactions were applied, so the whole file has to be rewritten first. Save it, open the saved file and sign that.";
  }
  if (ctx.securityChange) {
    return "A password change is waiting to be saved, which rewrites the whole file. Save it (or undo the change) first, then sign.";
  }
  if (securityInfo(ctx).encrypted) {
    return "Signing a file that has a password isn't supported yet. Remove the password, save, and sign the saved file.";
  }
  if (!pdf.canBeSavedIncrementally()) {
    return "This PDF was damaged and had to be repaired, so a signature can't be added to it safely. Save a rebuilt copy, open it and sign that.";
  }
  return null;
}

/**
 * Save the document (with any changes) plus a signature field and signature dictionary,
 * with room for the signature. The open document isn't changed: the work is done on a copy.
 * Returns the file and the byte range to sign; pass the signature to finishSignature.
 */
export function prepareSignature(ctx: EngineContext, spec: SignatureSpec): PreparedSignature {
  const pdf = ctx.requirePdf();
  const blocker = signingBlocker(ctx, pdf);
  if (blocker) {
    throw new Error(blocker);
  }
  const [index] = ctx.checkPages([spec.page]) as [number];
  const size = spec.signatureSize ?? DEFAULT_SIGNATURE_SIZE;
  if (!Number.isInteger(size) || size < 1024 || size > MAX_SIGNATURE_SIZE) {
    throw new Error("The space set aside for the signature isn't valid");
  }
  const time = new Date(spec.signingTime);
  if (Number.isNaN(time.getTime())) {
    throw new Error("The signing time isn't valid");
  }
  const text = (value: string | undefined, what: string) => {
    const t = (value ?? "").trim();
    if (t.length > MAX_SIGNATURE_TEXT) {
      throw new Error(`The ${what} can be ${MAX_SIGNATURE_TEXT} characters at most`);
    }
    return t || undefined;
  };
  const details = {
    signer: text(spec.signer, "name") ?? "",
    dateText: text(spec.dateText, "date") ?? "",
    signingTime: time,
    reason: text(spec.reason, "reason"),
    location: text(spec.location, "location"),
  };
  let target: { field: string } | { rect: readonly number[] };
  if (spec.field !== undefined) {
    target = { field: spec.field };
  } else if (spec.rect) {
    const [x0, y0, x1, y1] = checkRect(spec.rect);
    if (x1 - x0 < MIN_FIELD_SIZE || y1 - y0 < MIN_FIELD_SIZE) {
      throw new Error("The signature box is too small");
    }
    checkOnPage(ctx, index, [x0, y0, x1, y1], "The signature must be inside the page");
    target = { rect: [x0, y0, x1, y1] };
  } else {
    throw new Error("Say where the signature goes");
  }

  // The file as it would be saved now: the original, or the original plus the changes.
  const unsigned = ctx.changes === 0 && ctx.signedFile ? ctx.signedFile : save(ctx);
  ctx.prepared = null;
  const copy = mupdf.Document.openDocument(unsigned, "application/pdf");
  let bytes: Uint8Array;
  let field: string;
  try {
    const copyPdf = copy.asPDF() as mupdf.PDFDocument;
    field = placeSignature(copyPdf, index, target, details, size);
    // Only the signature's objects are written, after the file as it was.
    const buffer = copyPdf.saveToBuffer("incremental,compress");
    try {
      bytes = buffer.asUint8Array().slice();
    } finally {
      buffer.destroy();
    }
  } finally {
    copy.destroy();
  }
  if (bytes.length <= unsigned.length) {
    throw new Error("The signature couldn't be added");
  }
  for (let i = 0; i < unsigned.length; i++) {
    if (bytes[i] !== unsigned[i]) {
      throw new Error("Saving the signature changed the file");
    }
  }
  const at = findPlaceholders(bytes, unsigned.length, size);
  const byteRange = writeByteRange(bytes, at);
  ctx.prepared = { bytes, at, field };
  return { bytes: bytes.slice(), byteRange, field };
}

/**
 * Write the signature (a DER-encoded CMS SignedData) into the file prepared by
 * prepareSignature, and make the signed file the open document. Signing can't be undone:
 * the history is cleared, and saving gives back the signed file until something changes.
 */
export function finishSignature(ctx: EngineContext, signature: Uint8Array): SignedResult {
  const prepared = ctx.prepared;
  if (!prepared) {
    throw new Error("Nothing is waiting to be signed");
  }
  const bytes = prepared.bytes.slice();
  writeSignature(bytes, prepared.at, signature);
  ctx.prepared = null;
  const opened = ctx.open(bytes);
  if (opened.needsPassword) {
    throw new Error("The signed file couldn't be opened");
  }
  ctx.signedFile = bytes;
  return { bytes: bytes.slice(), info: ctx.info() };
}
