// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What was changed in a file after it was signed: the signed version and the whole file are
// compared object by object, and each object that differs is judged by what it is.

import type * as mupdf from "mupdf";
import { fieldType, items, nameOf, pageNumbers, resolved } from "./signatureFields";

/** Files with more objects than this aren't compared object by object. */
export const MAX_OBJECTS = 300_000;

/** Stream bytes compared per signature, at most. */
const MAX_STREAM_BYTES = 256 * 1024 * 1024;

/**
 * What was changed after a signature, from least to most worrying:
 * - "none": nothing; the signature covers the whole file.
 * - "signatures": only more signatures were added.
 * - "form": form fields were filled in (and perhaps signatures added).
 * - "annotations": comments or mark-up were added, changed or removed.
 * - "other": anything else, such as pages or their content.
 * - "unknown": something was added, but it couldn't be worked out what.
 * The middle three are the kinds of change the PDF standard allows after signing; they still
 * change what the document shows, so they are reported, not hidden.
 */
export type ChangeLevel = "none" | "signatures" | "form" | "annotations" | "other" | "unknown";

const RANK: Record<ChangeLevel, number> = {
  none: 0,
  signatures: 1,
  form: 2,
  annotations: 3,
  other: 4,
  unknown: 5,
};

/** The keys whose values differ between two dictionaries. */
function changedKeys(a: mupdf.PDFObject, b: mupdf.PDFObject): Set<string> {
  const before = new Map<string, string>();
  a.forEach((v, k) => {
    before.set(String(k), v.toString(true));
  });
  const out = new Set<string>();
  b.forEach((v, k) => {
    const key = String(k);
    if (before.get(key) !== v.toString(true)) {
      out.add(key);
    }
    before.delete(key);
  });
  for (const key of before.keys()) {
    out.add(key);
  }
  return out;
}

function only(keys: Set<string>, allowed: string[]): boolean {
  for (const k of keys) {
    if (!allowed.includes(k)) {
      return false;
    }
  }
  return true;
}

const ANNOTATION_TYPES = new Set([
  "Text",
  "Link",
  "FreeText",
  "Line",
  "Square",
  "Circle",
  "Polygon",
  "PolyLine",
  "Highlight",
  "Underline",
  "Squiggly",
  "StrikeOut",
  "Stamp",
  "Caret",
  "Ink",
  "Popup",
  "FileAttachment",
  "Sound",
  "Redact",
  "Widget",
]);

/** A stream's stated /Length, or 0 if it doesn't say. */
function statedLength(stream: mupdf.PDFObject): number {
  const length = resolved(stream.get("Length"));
  return length.isNumber() ? Math.max(0, length.asNumber()) : 0;
}

/**
 * Compare two streams' bytes, charging them to the budget first (by their stated lengths,
 * then by what was really read). "over" when the budget runs out: they aren't compared.
 */
export function sameStream(
  a: mupdf.PDFObject,
  b: mupdf.PDFObject,
  budget: { bytes: number },
): "same" | "different" | "over" {
  const stated = statedLength(a) + statedLength(b);
  budget.bytes -= stated;
  if (budget.bytes < 0) {
    return "over";
  }
  const x = a.readRawStream().asUint8Array();
  const y = b.readRawStream().asUint8Array();
  // A /Length that understates the stream doesn't get round the budget.
  budget.bytes -= Math.max(0, x.length + y.length - stated);
  if (budget.bytes < 0) {
    return "over";
  }
  if (x.length !== y.length) {
    return "different";
  }
  for (let i = 0; i < x.length; i++) {
    if (x[i] !== y[i]) {
      return "different";
    }
  }
  return "same";
}

/** Appearance streams of the annotations in a document: object number -> is a form field's. */
function appearanceStreams(pdf: mupdf.PDFDocument): Map<number, boolean> {
  const out = new Map<number, boolean>();
  const count = Math.min(pdf.countPages(), 10_000);
  const add = (v: mupdf.PDFObject, widget: boolean) => {
    if (v.isIndirect()) {
      out.set(v.asIndirect(), widget);
    }
  };
  for (let i = 0; i < count && out.size < 100_000; i++) {
    const annots = resolved(pdf.findPage(i).get("Annots"));
    if (!annots.isArray()) {
      continue;
    }
    for (let k = 0; k < annots.length && k < 10_000; k++) {
      const annot = resolved(annots.get(k));
      if (!annot.isDictionary()) {
        continue;
      }
      const widget = nameOf(annot, "Subtype") === "Widget";
      const ap = resolved(annot.get("AP"));
      if (!ap.isDictionary()) {
        continue;
      }
      for (const key of ["N", "D", "R"]) {
        const entry = ap.get(key);
        add(entry, widget);
        const states = resolved(entry);
        // MuPDF only knows a stream through its reference, so ask the entry, not `states`.
        if (states.isDictionary() && !entry.isStream()) {
          states.forEach((v) => {
            add(v, widget);
          });
        }
      }
    }
  }
  return out;
}

interface Change {
  level: ChangeLevel;
  note: string;
}

/** What judging a change needs to know about the two versions of the file. */
interface Versions {
  /** The object numbers of the document's information, root and form (-1 without one). */
  infoNum: number;
  rootNum: number;
  formNum: number;
  /** Page object numbers to page indexes. */
  pages: ReadonlyMap<number, number>;
  /** The signed version's appearance streams, read when first asked for. */
  appearances: () => ReadonlyMap<number, boolean>;
}

/** Judge object `num`, which was `a` in the signed version and is `b` now; null if harmless. */
function classify(
  versions: Versions,
  num: number,
  a: mupdf.PDFObject | null,
  b: mupdf.PDFObject | null,
  isStream: boolean,
): Change | null {
  if (!b) {
    return { level: "other", note: "Parts of the document were removed." };
  }
  const type = nameOf(b, "Type");
  const subtype = nameOf(b, "Subtype");
  // A cross-reference or object stream the update added. An object that was in the signed
  // version is never let off this way, whatever its /Type now says: replacing a page's
  // content with a stream marked /Type /XRef must still count as a change.
  if (!a && (type === "XRef" || type === "ObjStm")) {
    return null;
  }
  if (num === versions.infoNum) {
    return null;
  }
  if (num === versions.rootNum) {
    return classifyRoot(a, b);
  }
  if (num === versions.formNum && b.isDictionary() && !isStream) {
    return classifyForm(a, b);
  }
  if (type === "Page") {
    return classifyPage(a, b, versions.pages.get(num));
  }
  if (type === "Sig" || (b.isDictionary() && !b.get("ByteRange").isNull())) {
    if (a) {
      return { level: "other", note: "An earlier signature's details were changed." };
    }
    return { level: "signatures", note: "Another signature was added." };
  }
  if (type === "Annot" || (subtype && ANNOTATION_TYPES.has(subtype) && !isStream)) {
    return subtype === "Widget" ? classifyWidget(a, b) : classifyMarkup(a);
  }
  if (b.isDictionary() && !isStream && (!b.get("FT").isNull() || !b.get("T").isNull())) {
    return classifyField(a, b);
  }
  // Anything new not covered above (fonts, pictures, appearances) can only be seen through
  // a changed object, which is judged on its own.
  if (!a) {
    return null;
  }
  if (isStream) {
    return classifyStream(versions.appearances().get(num));
  }
  return { level: "other", note: "The content of the document was changed." };
}

/** A stream that was changed; `widget` says whose appearance it is, if it's one at all. */
function classifyStream(widget: boolean | undefined): Change {
  if (widget === true) {
    return { level: "form", note: "Form fields were filled in." };
  }
  if (widget === false) {
    return { level: "annotations", note: "Comments or mark-up were changed." };
  }
  return { level: "other", note: "The content of the document was changed." };
}

function classifyRoot(a: mupdf.PDFObject | null, b: mupdf.PDFObject): Change {
  const keys = a ? changedKeys(a, b) : new Set(["*"]);
  if (only(keys, ["AcroForm", "DSS"])) {
    return { level: "signatures", note: "" };
  }
  return { level: "other", note: "The document's settings were changed." };
}

function classifyForm(a: mupdf.PDFObject | null, b: mupdf.PDFObject): Change {
  const keys = a ? changedKeys(a, b) : new Set(["Fields", "SigFlags"]);
  if (only(keys, ["Fields", "SigFlags"])) {
    return { level: "signatures", note: "" };
  }
  if (only(keys, ["Fields", "SigFlags", "NeedAppearances", "DR", "DA"])) {
    return { level: "form", note: "Form fields were filled in." };
  }
  return { level: "other", note: "The form was changed." };
}

function classifyPage(
  a: mupdf.PDFObject | null,
  b: mupdf.PDFObject,
  page: number | undefined,
): Change | null {
  if (!a) {
    return { level: "other", note: "A page was added." };
  }
  const keys = changedKeys(a, b);
  const where = page === undefined ? "A page" : `Page ${page + 1}`;
  if (!only(keys, ["Annots"])) {
    return { level: "other", note: `${where} was changed.` };
  }
  // Annotations added to the page are judged on their own; removed ones count here.
  const now = annotationRefs(b);
  for (const r of annotationRefs(a)) {
    if (!now.has(r)) {
      return { level: "annotations", note: "Comments or mark-up were removed." };
    }
  }
  return null;
}

/** References to a page's annotations. */
function annotationRefs(page: mupdf.PDFObject): Set<string> {
  const refs = new Set<string>();
  for (const annot of items(resolved(page.get("Annots")))) {
    refs.add(annot.toString());
  }
  return refs;
}

/** A comment or other mark-up. */
function classifyMarkup(a: mupdf.PDFObject | null): Change {
  return {
    level: "annotations",
    note: a ? "Comments or mark-up were changed." : "Comments or mark-up were added.",
  };
}

/** A form field's box on a page. */
function classifyWidget(a: mupdf.PDFObject | null, b: mupdf.PDFObject): Change {
  const ft = fieldType(b);
  if (!a) {
    if (ft === "Sig") {
      return { level: "signatures", note: "Another signature was added." };
    }
    return { level: "other", note: "A form field was added." };
  }
  const keys = changedKeys(a, b);
  if (ft === "Sig" && a.get("V").isNull() && only(keys, ["V", "AP", "AS", "F", "MK"])) {
    return { level: "signatures", note: "Another signature was added." };
  }
  if (ft !== "Sig" && only(keys, ["V", "AP", "AS", "MK"])) {
    return { level: "form", note: "Form fields were filled in." };
  }
  return { level: "other", note: "A form field was changed." };
}

/** A form field that isn't also a widget. */
function classifyField(a: mupdf.PDFObject | null, b: mupdf.PDFObject): Change {
  const ft = fieldType(b);
  if (!a) {
    if (ft === "Sig") {
      return { level: "signatures", note: "Another signature was added." };
    }
    return { level: "other", note: "A form field was added." };
  }
  const keys = changedKeys(a, b);
  if (only(keys, ["Kids"]) && ft === "Sig") {
    return { level: "signatures", note: "" };
  }
  if (only(keys, ["V", "Kids"])) {
    return { level: "form", note: "Form fields were filled in." };
  }
  return { level: "other", note: "A form field was changed." };
}

/** The number of the object a reference is to, or -1. */
function numberOf(v: mupdf.PDFObject): number {
  return v.isIndirect() ? v.asIndirect() : -1;
}

/** An object in one version of the file. */
interface VersionObject {
  /** Kept with it: MuPDF only treats an object as a stream through its reference. */
  ref: mupdf.PDFObject;
  object: mupdf.PDFObject;
  isStream: boolean;
}

/** Object `num` of a document that has `count`, or null if it's missing or free. */
function objectAt(pdf: mupdf.PDFDocument, num: number, count: number): VersionObject | null {
  if (num >= count) {
    return null;
  }
  const ref = pdf.newIndirect(num);
  const object = ref.resolve();
  return object.isNull() ? null : { ref, object, isStream: !!ref.isStream() };
}

function sameObject(
  a: VersionObject,
  b: VersionObject,
  budget: { bytes: number },
): "same" | "different" | "over" {
  if (a.object.toString(true) !== b.object.toString(true) || a.isStream !== b.isStream) {
    return "different";
  }
  return b.isStream ? sameStream(a.ref, b.ref, budget) : "same";
}

/**
 * What changed between the signed version of a file and the whole file, by comparing every
 * object. Objects only reachable from changed ones (a new annotation's appearance, say) are
 * judged by what refers to them.
 */
export function compareVersions(
  signed: mupdf.PDFDocument,
  current: mupdf.PDFDocument,
  streamBudget = MAX_STREAM_BYTES,
): { level: ChangeLevel; notes: string[] } {
  const oldCount = signed.countObjects();
  const newCount = current.countObjects();
  if (newCount > MAX_OBJECTS || oldCount > MAX_OBJECTS) {
    return { level: "unknown", notes: ["The file is too large to compare."] };
  }
  const rootNum = numberOf(current.getTrailer().get("Root"));
  if (rootNum !== numberOf(signed.getTrailer().get("Root"))) {
    return { level: "other", notes: ["The document's structure was replaced."] };
  }
  let streams: Map<number, boolean> | null = null;
  const versions: Versions = {
    infoNum: numberOf(current.getTrailer().get("Info")),
    rootNum,
    formNum: numberOf(current.getTrailer().get("Root").get("AcroForm")),
    pages: pageNumbers(current),
    appearances: () => {
      streams ??= appearanceStreams(signed);
      return streams;
    },
  };
  const budget = { bytes: streamBudget };

  let level = "none" as ChangeLevel;
  const notes: string[] = [];
  const record = (change: Change | null) => {
    if (!change) {
      return;
    }
    if (RANK[change.level] > RANK[level]) {
      level = change.level;
    }
    if (change.note && !notes.includes(change.note) && notes.length < 6) {
      notes.push(change.note);
    }
  };
  const last = Math.max(oldCount, newCount);
  for (let num = 1; num < last; num++) {
    const before = objectAt(signed, num, oldCount);
    const after = objectAt(current, num, newCount);
    if (!before && !after) {
      continue;
    }
    const same = before && after ? sameObject(before, after, budget) : "different";
    if (same === "over") {
      return { level: "unknown", notes: ["The file is too large to compare."] };
    }
    if (same === "same") {
      continue;
    }
    record(
      classify(versions, num, before?.object ?? null, after?.object ?? null, !!after?.isStream),
    );
    if (level === "other" && notes.length >= 6) {
      break;
    }
  }
  return { level, notes };
}
