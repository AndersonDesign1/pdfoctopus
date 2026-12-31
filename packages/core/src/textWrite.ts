// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Putting a planned edit into the document: new content streams, and a font if it needs one.

import type * as mupdf from "mupdf";
import { copyContainer } from "./annotationObjects";
import type { PageAnalysis } from "./textAnalysis";
import type { EditPlan } from "./textEdit";
import type { StandardFont } from "./textFonts";
import { standardFontObject } from "./textFonts";

/** A resource name for a standard font: ours if the page has it already, else one not in use. */
export function freeFontName(analysis: PageAnalysis, font: StandardFont): string {
  const base = `PdfoStd${font.replace(/[^A-Za-z]/g, "")}`;
  let name = base;
  for (let i = 2; analysis.fontNames.has(name) && analysis.fontNames.get(name) !== font; i++) {
    name = `${base}${i}`;
  }
  return name;
}

export interface MadeEdit {
  contents: mupdf.PDFObject;
  resources: mupdf.PDFObject | null;
  /** Objects created, to delete if the edit is dropped. */
  created: mupdf.PDFObject[];
}

/** Create the new content streams (and font) for a plan. Nothing on the page changes yet. */
export function makeEdit(
  pdf: mupdf.PDFDocument,
  index: number,
  analysis: PageAnalysis,
  plan: Pick<EditPlan, "edits" | "addFont">,
): MadeEdit {
  const pageObj = pdf.findPage(index);
  const created: mupdf.PDFObject[] = [];
  const replaced = new Map<number, mupdf.PDFObject>();
  for (const [s, list] of plan.edits) {
    const original = (analysis.streams[s] as { bytes: Uint8Array }).bytes;
    const bytes = splice(original, list);
    const stream = pdf.addStream(bytes, pdf.newDictionary());
    created.push(stream);
    replaced.set(s, stream);
  }
  const old = pageObj.get("Contents");
  let contents: mupdf.PDFObject;
  if (old.isArray()) {
    contents = pdf.newArray();
    for (let i = 0; i < old.length; i++) {
      contents.push(replaced.get(i) ?? old.get(i));
    }
  } else {
    contents = replaced.get(0) ?? old;
  }
  let resources: mupdf.PDFObject | null = null;
  if (plan.addFont) {
    const current = pageObj.getInheritable("Resources");
    resources = current.isDictionary() ? copyContainer(pdf, current) : pdf.newDictionary();
    const fonts = resources.get("Font");
    const fontDict = fonts.isDictionary() ? copyContainer(pdf, fonts) : pdf.newDictionary();
    const existing = fontDict.get(plan.addFont.name);
    const base = existing.isDictionary() ? existing.get("BaseFont") : null;
    if (!(base?.isName() && base.asName() === plan.addFont.font)) {
      const font = standardFontObject(pdf, plan.addFont.font);
      created.push(font);
      fontDict.put(plan.addFont.name, font);
    }
    resources.put("Font", fontDict);
  }
  return { contents, resources, created };
}

/** Apply byte-range replacements (sorted, not overlapping) to a stream's bytes. */
export function splice(
  bytes: Uint8Array,
  edits: readonly { start: number; end: number; text: string }[],
): Uint8Array {
  const parts: Uint8Array[] = [];
  let at = 0;
  const regular = (c: number | undefined) =>
    c !== undefined &&
    !(c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32) &&
    !"()<>[]{}/%".includes(String.fromCharCode(c));
  for (const e of edits) {
    parts.push(bytes.subarray(at, e.start));
    let text = e.text;
    // Keep tokens apart from whatever is next to them.
    if (text && regular(bytes[e.start - 1]) && regular(text.charCodeAt(0))) {
      text = ` ${text}`;
    }
    if (text && regular(bytes[e.end]) && regular(text.charCodeAt(text.length - 1))) {
      text = `${text} `;
    }
    parts.push(latin1Bytes(text));
    at = e.end;
  }
  parts.push(bytes.subarray(at));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function latin1Bytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) {
    out[i] = s.charCodeAt(i) & 0xff;
  }
  return out;
}
