// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reading the signatures in a file that's opened, for the Signatures panel. For each signed
// signature field this reads the signature dictionary, checks its /ByteRange makes sense (it
// starts at 0, leaves out exactly the /Contents hex string and ends where a saved version of
// the file ends), and works out what was changed after it: the signed version (the file up to
// the end of the byte range) is opened on its own and compared object by object with the whole
// file. The cryptographic check (hashes and the signer's signature) is done by packages/sign.
//
// Files can be hostile, so everything is capped: the number of signatures, the size of a
// signature, the number of objects compared and the bytes of streams compared. When a limit
// is hit, or anything can't be read, the change is reported as "unknown", never as harmless.

import * as mupdf from "mupdf";
import type { ByteRange } from "./signature";
import { checkByteRange, parsePdfDate, revisionEnds } from "./signatureBytes";
import type { ChangeLevel } from "./signatureChanges";
import { compareVersions } from "./signatureChanges";
import type { SignedField } from "./signatureFields";
import { pageNumbers, pageOf, signedFields } from "./signatureFields";

/** Signatures read from one file; later ones are left out. */
export const MAX_SIGNATURES = 50;

/** One signature as read from the file (before its cryptographic check). */
export interface SignatureReport {
  /** The signature field's full name. */
  field: string;
  /** The page its box is on (0-based), or null if it has none. */
  page: number | null;
  /** From the signature dictionary; any of them may be missing. */
  name?: string;
  reason?: string;
  location?: string;
  contactInfo?: string;
  /** The signing time the signature dictionary claims (/M), in ms since 1970. */
  time?: number;
  filter?: string;
  subFilter?: string;
  /** The byte range as written, or null if it's missing or not four numbers. */
  byteRange: ByteRange | null;
  /** The signature (DER), read from the /Contents hex string; empty if it couldn't be. */
  contents: Uint8Array;
  /** Why the byte range or the signature can't be trusted, in plain words; empty if fine. */
  problems: string[];
  /** Which saved version of the file the signature ends (1-based), and how many there are. */
  revision: number;
  revisions: number;
  /** Whether the signature covers the whole file (nothing was added after it). */
  coversWholeFile: boolean;
  /** What was changed after the signature, and a few words about it. */
  changes: ChangeLevel;
  changeNotes: string[];
  /** How many pages the signed version had. */
  signedPages: number | null;
}

/** All the signatures in a file, with the file itself for the cryptographic check. */
export interface SignatureInspection {
  /** The file as it was opened (or as signed); null when it has no signatures. */
  file: Uint8Array | null;
  signatures: SignatureReport[];
  /** True if there were more signatures than are listed. */
  truncated: boolean;
  /** How many signatures weren't read (beyond MAX_SIGNATURES; at least this many). */
  skipped: number;
}

export function text(obj: mupdf.PDFObject, key: string): string | undefined {
  const v = obj.get(key);
  if (v.isString()) {
    return v.asString().slice(0, 500) || undefined;
  }
  if (v.isName()) {
    return v.asName().slice(0, 500) || undefined;
  }
  return undefined;
}

function readByteRange(sig: mupdf.PDFObject): ByteRange | null {
  const r = sig.get("ByteRange");
  if (!r.isArray() || r.length !== 4) {
    return null;
  }
  const values = [0, 1, 2, 3].map((i) => r.get(i));
  if (!values.every((v) => v.isNumber())) {
    return null;
  }
  return values.map((v) => v.asNumber()) as unknown as ByteRange;
}

/** The signature's dictionary, read and checked (no comparison of versions yet). */
function readSignature(
  bytes: Uint8Array,
  field: SignedField,
  pages: Map<number, number>,
  eofs: number[],
  encrypted: boolean,
): SignatureReport {
  const sig = field.signature;
  const range = readByteRange(sig);
  const report: SignatureReport = {
    field: field.name,
    page: pageOf(field.widget, pages),
    name: text(sig, "Name"),
    reason: text(sig, "Reason"),
    location: text(sig, "Location"),
    contactInfo: text(sig, "ContactInfo"),
    time: (() => {
      const m = text(sig, "M");
      return m ? parsePdfDate(m) : undefined;
    })(),
    filter: text(sig, "Filter"),
    subFilter: text(sig, "SubFilter"),
    byteRange: range,
    contents: new Uint8Array(0),
    problems: [],
    revision: eofs.length,
    revisions: Math.max(eofs.length, 1),
    coversWholeFile: false,
    changes: "unknown",
    changeNotes: [],
    signedPages: null,
  };
  if (!range) {
    report.problems.push("It has no valid byte range.");
    return report;
  }
  const checked = checkByteRange(bytes, range);
  report.contents = checked.contents;
  report.problems.push(...checked.problems);
  if (report.contents.length && !encrypted) {
    // The hex string left out of the byte range must be this signature's /Contents.
    const contents = sig.get("Contents");
    const own = contents.isString() ? contents.asByteString() : new Uint8Array(0);
    const n = report.contents.length;
    let same = own.length >= n;
    for (let i = 0; same && i < n; i++) {
      same = own[i] === report.contents[i];
    }
    if (!same) {
      report.problems.push("Its byte range doesn't point at its own signature.");
    }
  }
  const end = range[2] + range[3];
  report.coversWholeFile = end === bytes.length;
  const index = eofs.findIndex((e) => e <= end && end - e <= 2);
  report.revision = index >= 0 ? index + 1 : eofs.filter((e) => e <= end).length;
  return report;
}

/**
 * Read every signature in a file. `current` is the file opened as it is (not with unsaved
 * changes). Signatures are listed in the order they were added.
 */
export function inspectSignatures(
  bytes: Uint8Array,
  current: mupdf.PDFDocument,
): SignatureInspection {
  const fields = signedFields(current);
  if (fields.length === 0) {
    return { file: null, signatures: [], truncated: false, skipped: 0 };
  }
  const skipped = Math.max(0, fields.length - MAX_SIGNATURES);
  const truncated = skipped > 0;
  const eofs = revisionEnds(bytes);
  const pages = pageNumbers(current);
  const method = current.getMetaData("encryption");
  const encrypted = !!method && method !== "None";
  const reports = fields
    .slice(0, MAX_SIGNATURES)
    .map((f) => readSignature(bytes, f, pages, eofs, encrypted));
  const end = (r: SignatureReport) => (r.byteRange ? r.byteRange[2] + r.byteRange[3] : 0);
  reports.sort((x, y) => end(x) - end(y));

  // Compare each signed version with the whole file. Signatures ending at the same place
  // share the result.
  const results = new Map<number, { level: ChangeLevel; notes: string[]; pages: number | null }>();
  for (const report of reports) {
    if (!report.byteRange || report.contents.length === 0) {
      continue;
    }
    if (report.coversWholeFile) {
      report.changes = "none";
      report.signedPages = current.countPages();
      continue;
    }
    const at = end(report);
    let result = results.get(at);
    if (!result) {
      result = compareAt(bytes, at, current);
      results.set(at, result);
    }
    report.changes = result.level;
    report.changeNotes = result.notes;
    report.signedPages = result.pages;
  }
  return { file: bytes, signatures: reports, truncated, skipped };
}

function compareAt(
  bytes: Uint8Array,
  end: number,
  current: mupdf.PDFDocument,
): { level: ChangeLevel; notes: string[]; pages: number | null } {
  let signed: mupdf.Document | null = null;
  try {
    signed = mupdf.Document.openDocument(bytes.slice(0, end), "application/pdf");
    const pdf = signed.asPDF();
    if (!pdf || signed.needsPassword()) {
      return { level: "unknown", notes: ["The signed version can't be read."], pages: null };
    }
    if (pdf.wasRepaired()) {
      return { level: "unknown", notes: ["The signed version is damaged."], pages: null };
    }
    const pages = pdf.countPages();
    const result = compareVersions(pdf, current);
    if (result.level === "none") {
      // Bytes were added but nothing in the document changed (a re-save, say).
      return { level: "none", notes: ["The file was saved again without changes."], pages };
    }
    if (pages !== current.countPages()) {
      result.notes.unshift(`It had ${pages} pages; the file now has ${current.countPages()}.`);
    }
    return { ...result, pages };
  } catch {
    return { level: "unknown", notes: ["The signed version can't be compared."], pages: null };
  } finally {
    signed?.destroy();
  }
}
