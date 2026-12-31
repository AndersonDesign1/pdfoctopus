// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Finding the signed signature fields in a form, and reading PDF objects for checking them.

import type * as mupdf from "mupdf";

/** Form fields looked at, at most. */
const MAX_FIELDS = 20_000;

/** An object with its reference followed. A missing entry (MuPDF's shared null) stays null. */
export function resolved(obj: mupdf.PDFObject): mupdf.PDFObject {
  return obj.isNull() ? obj : obj.resolve();
}

export interface SignedField {
  name: string;
  signature: mupdf.PDFObject;
  widget: mupdf.PDFObject;
}

/** Every field with a signature dictionary as its value, from the form's field tree. */
export function signedFields(pdf: mupdf.PDFDocument): SignedField[] {
  const form = pdf.getTrailer().get("Root").get("AcroForm");
  if (!form.isDictionary()) {
    return [];
  }
  const out: SignedField[] = [];
  const seen = new Set<number>();
  const seenValues = new Set<number>();
  let visited = 0;
  const walk = (node: mupdf.PDFObject, prefix: string, ft: string, depth: number) => {
    if (depth > 32 || visited++ > MAX_FIELDS) {
      return;
    }
    if (!isFirstVisit(node, seen)) {
      return;
    }
    const dict = resolved(node);
    if (!dict.isDictionary()) {
      return;
    }
    const name = fullName(dict, prefix);
    const type = dict.get("FT").isName() ? dict.get("FT").asName() : ft;
    const value = dict.get("V");
    if (type === "Sig" && resolved(value).isDictionary()) {
      if (isFirstVisit(value, seenValues)) {
        const kids = dict.get("Kids");
        const widget = kids.isArray() && kids.length > 0 ? resolved(kids.get(0)) : dict;
        out.push({ name: name || "(unnamed)", signature: resolved(value), widget });
      }
      return;
    }
    for (const kid of items(dict.get("Kids"))) {
      walk(kid, name, type, depth + 1);
    }
  };
  for (const field of items(form.get("Fields"))) {
    walk(field, "", "", 0);
  }
  return out;
}

/** A field's full name: its own after its parents' ("person.address.town"). */
function fullName(field: mupdf.PDFObject, prefix: string): string {
  const t = field.get("T");
  if (!t.isString()) {
    return prefix;
  }
  return prefix ? `${prefix}.${t.asString()}` : t.asString();
}

/** Note an object as seen. False if it was already; one with no number is always new. */
function isFirstVisit(obj: mupdf.PDFObject, seen: Set<number>): boolean {
  if (!obj.isIndirect()) {
    return true;
  }
  const num = obj.asIndirect();
  if (seen.has(num)) {
    return false;
  }
  seen.add(num);
  return true;
}

/** An array's items, one at a time; none if it isn't an array. */
export function* items(array: mupdf.PDFObject): Generator<mupdf.PDFObject> {
  if (array.isArray()) {
    for (let i = 0; i < array.length; i++) {
      yield array.get(i);
    }
  }
}

/** Page object numbers to page indexes (for the first 10,000 pages). */
export function pageNumbers(pdf: mupdf.PDFDocument): Map<number, number> {
  const out = new Map<number, number>();
  const count = Math.min(pdf.countPages(), 10_000);
  for (let i = 0; i < count; i++) {
    const page = pdf.findPage(i);
    if (page.isIndirect()) {
      out.set(page.asIndirect(), i);
    }
  }
  return out;
}

export function pageOf(widget: mupdf.PDFObject, pages: Map<number, number>): number | null {
  const p = widget.get("P");
  if (p.isIndirect()) {
    return pages.get(p.asIndirect()) ?? null;
  }
  return null;
}

export function nameOf(obj: mupdf.PDFObject, key: string): string | null {
  const v = obj.get(key);
  return v.isName() ? v.asName() : null;
}

/** The field type of a widget or field, looking at its parents too. */
export function fieldType(obj: mupdf.PDFObject): string | null {
  let node = obj;
  for (let depth = 0; depth < 32 && node.isDictionary(); depth++) {
    const ft = nameOf(node, "FT");
    if (ft) {
      return ft;
    }
    node = resolved(node.get("Parent"));
  }
  return null;
}
