// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Where a PDF's bytes go: pictures, fonts, page content, forms and annotations, everything
// else, old saved versions that later updates replaced, and the file's own bookkeeping.
// The parts always add up to the file's size: what couldn't be attributed to an object is
// "overhead" (the cross-reference tables, trailers and object wrappers).
//
// MuPDF doesn't say where an object sits in the file, so sizes are worked out from the
// objects themselves (their stream bytes and how long their text is). That's exact for
// streams, which are nearly all of a file, and an estimate for small objects.

import * as mupdf from "mupdf";

export interface SizeBreakdown {
  /** The file's size in bytes. */
  total: number;
  /** Pictures. */
  images: number;
  /** Fonts, with their character maps. */
  fonts: number;
  /** What's drawn on the pages: page content, drawings and the page tree. */
  content: number;
  /** Form fields and annotations, with how they look. */
  forms: number;
  /** Everything else: document information, outlines, colour profiles, metadata. */
  other: number;
  /** Earlier versions of objects that a later saved update replaced or deleted. */
  superseded: number;
  /** Cross-reference tables, trailers and object wrappers. */
  overhead: number;
  /** How many updates were appended to the file after it was first written. */
  updates: number;
}

type Bucket = "images" | "fonts" | "content" | "forms" | "other";
const BUCKETS: Bucket[] = ["images", "fonts", "content", "forms", "other"];

/** `N G obj` / `endobj` around an object, and `stream` / `endstream` around a stream's bytes. */
const OBJECT_WRAPPER = 16;
const STREAM_WRAPPER = 20;

/** Break down the sizes of a PDF file's bytes. `password` opens a protected file. */
export function sizeBreakdown(bytes: Uint8Array, password = ""): SizeBreakdown {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf");
  try {
    if (doc.needsPassword() && doc.authenticatePassword(password) === 0) {
      throw new Error("The file's password is needed to see its size breakdown");
    }
    const pdf = doc.asPDF();
    if (!pdf) {
      throw new Error("Not a PDF document");
    }
    return measure(bytes, pdf);
  } finally {
    doc.destroy();
  }
}

function emptyBuckets(): Record<Bucket, number> {
  return { images: 0, fonts: 0, content: 0, forms: 0, other: 0 };
}

function measure(bytes: Uint8Array, pdf: mupdf.PDFDocument): SizeBreakdown {
  const kinds = classify(pdf);
  const sums = emptyBuckets();
  // Objects that aren't streams: their text length, and how many. In a file with object
  // streams they live (compressed) inside those, whose real size is known.
  const text = emptyBuckets();
  const counts = emptyBuckets();
  let objectStreamBytes = 0;
  const gone = new Set<number>();

  for (let i = 1; i < pdf.countObjects(); i++) {
    // A stream is only known as a stream through its reference, not once resolved.
    const object = pdf.newIndirect(i);
    if (real(object).isNull()) {
      gone.add(i);
      continue;
    }
    const bucket = kinds.get(i) ?? "other";
    // The reference prints as "N 0 R": the size of an object is that of what it points to.
    const body = real(object);
    if (!object.isStream()) {
      text[bucket] += body.toString(true).length;
      counts[bucket]++;
      continue;
    }
    const type = object.get("Type");
    const name = type.isName() ? type.asName() : "";
    const raw = object.readRawStream();
    const length = raw.getLength();
    raw.destroy();
    if (name === "ObjStm") {
      objectStreamBytes += length;
    }
    // A cross-reference stream is bookkeeping: left to overhead.
    else if (name !== "XRef") {
      sums[bucket] += length + body.toString(true).length + OBJECT_WRAPPER + STREAM_WRAPPER;
    }
  }

  const textTotal = BUCKETS.reduce((a, b) => a + text[b], 0);
  const packed = objectStreamBytes > 0;
  const scale = packed && textTotal > 0 ? objectStreamBytes / textTotal : 1;
  for (const b of BUCKETS) {
    sums[b] += text[b] * scale + (packed ? 0 : counts[b] * OBJECT_WRAPPER);
  }

  const total = bytes.byteLength;
  const history = revisions(bytes, gone);
  const sum = BUCKETS.reduce((a, b) => a + sums[b], 0) + history.superseded;
  // Over-counted (small objects are estimated): shrink every part so they still fit the file.
  const fit = sum > total ? total / sum : 1;
  const whole = (n: number) => Math.floor(n * fit);
  const result: SizeBreakdown = {
    total,
    images: whole(sums.images),
    fonts: whole(sums.fonts),
    content: whole(sums.content),
    forms: whole(sums.forms),
    other: whole(sums.other),
    superseded: whole(history.superseded),
    overhead: 0,
    updates: history.updates,
  };
  result.overhead =
    total -
    (result.images +
      result.fonts +
      result.content +
      result.forms +
      result.other +
      result.superseded);
  return result;
}

// ---------------------------------------------------------------------------------------
// Which part of the document each object belongs to.

/**
 * The values of an array or dictionary. (MuPDF's forEach hands out values that can't be
 * resolved, so they're fetched again by index or key.)
 */
/** An object with references followed. (A missing entry is a null that can't be resolved.) */
function real(object: mupdf.PDFObject): mupdf.PDFObject {
  return object.isNull() ? object : object.resolve();
}

function valuesOf(object: mupdf.PDFObject): mupdf.PDFObject[] {
  if (object.isArray()) {
    return Array.from({ length: object.length }, (_, i) => object.get(i));
  }
  if (!object.isDictionary()) {
    return [];
  }
  const keys: string[] = [];
  object.forEach((_, key) => {
    keys.push(String(key));
  });
  return keys.map((key) => object.get(key));
}

function nameOf(object: mupdf.PDFObject, key: string): string {
  const value = object.get(key);
  return value.isName() ? value.asName() : "";
}

function classify(pdf: mupdf.PDFDocument): Map<number, Bucket> {
  const kinds = new Map<number, Bucket>();
  /** The first claim on an object wins, so an annotation's picture counts as a form. */
  const claim = (object: mupdf.PDFObject, bucket: Bucket) => {
    if (!object.isIndirect()) {
      return;
    }
    const n = object.asIndirect();
    if (!kinds.has(n)) {
      kinds.set(n, bucket);
    }
  };
  const claimAll = (object: mupdf.PDFObject, bucket: Bucket) => {
    claim(object, bucket);
    const body = real(object);
    for (const item of valuesOf(body)) {
      claim(item, bucket);
    }
  };

  // Forms and annotations: the field tree, each page's annotations, and their appearances.
  const seen = new Set<number>();
  const appearances = (ap: mupdf.PDFObject) => {
    const body = real(ap);
    if (!body.isDictionary()) {
      return;
    }
    for (const key of ["N", "R", "D"]) {
      const entry = body.get(key);
      const resolved = real(entry);
      if (entry.isIndirect() && entry.isStream()) {
        claim(entry, "forms");
      } else if (resolved.isDictionary()) {
        for (const state of valuesOf(resolved)) {
          claim(state, "forms");
        }
      }
    }
  };
  const field = (object: mupdf.PDFObject, depth: number) => {
    if (depth > 64) {
      return;
    }
    if (object.isIndirect()) {
      if (seen.has(object.asIndirect())) {
        return;
      }
      seen.add(object.asIndirect());
    }
    claim(object, "forms");
    const body = real(object);
    if (!body.isDictionary()) {
      return;
    }
    appearances(body.get("AP"));
    const kids = real(body.get("Kids"));
    for (const kid of valuesOf(kids)) {
      field(kid, depth + 1);
    }
  };
  const form = real(pdf.getTrailer().get("Root").get("AcroForm"));
  if (form.isDictionary()) {
    const fields = real(form.get("Fields"));
    for (const f of valuesOf(fields)) {
      field(f, 0);
    }
  }
  for (let p = 0; p < pdf.countPages(); p++) {
    const annots = real(pdf.findPage(p).get("Annots"));
    for (const annot of valuesOf(annots)) {
      field(annot, 0);
    }
  }

  // Fonts: the font, its descriptor, the font program and the character maps. Then pictures,
  // then what's drawn on the pages. Everything left is "other".
  for (let i = 1; i < pdf.countObjects(); i++) {
    const ref = pdf.newIndirect(i);
    const object = real(ref);
    if (ref.isStream()) {
      const subtype = nameOf(object, "Subtype");
      if (subtype === "Image") {
        claim(ref, "images");
      } else if (subtype === "Form") {
        claim(ref, "content");
      }
      continue;
    }
    if (!object.isDictionary()) {
      continue;
    }
    const type = nameOf(object, "Type");
    if (type === "Font" || type === "FontDescriptor") {
      claim(ref, "fonts");
      for (const key of ["FontFile", "FontFile2", "FontFile3", "ToUnicode", "CIDToGIDMap"]) {
        claim(object.get(key), "fonts");
      }
      claim(object.get("FontDescriptor"), "fonts");
      claim(object.get("Encoding"), "fonts");
      claimAll(object.get("DescendantFonts"), "fonts");
      const procs = real(object.get("CharProcs"));
      for (const proc of valuesOf(procs)) {
        claim(proc, "fonts");
      }
    } else if (type === "Page" || type === "Pages") {
      claim(ref, "content");
      claimAll(object.get("Contents"), "content");
    }
  }
  return kinds;
}

// ---------------------------------------------------------------------------------------
// Earlier saved versions.

const SPACE_OR_DELIMITER = /[\0\t\n\f\r ()<>[\]{}/%]/;

/** Where a literal string that starts at `at` ends: parentheses nest, and `\` escapes one. */
function endOfString(part: string, at: number): number {
  let depth = 0;
  for (let i = at; i < part.length; i++) {
    const c = part[i];
    if (c === "\\") {
      i++;
    } else if (c === "(") {
      depth++;
    } else if (c === ")" && --depth === 0) {
      return i + 1;
    }
  }
  return part.length;
}

/**
 * The first `stream` or `endobj` at or after `from` that is a PDF token: not inside a literal
 * string (so `/Title (upstream)` doesn't count), a name or a comment, and not part of a longer
 * word such as `endstream`. Linear in the text it passes over.
 */
function nextKeyword(part: string, from: number): { word: "stream" | "endobj"; at: number } | null {
  for (let i = from; i < part.length; i++) {
    const c = part[i];
    if (c === "(") {
      i = endOfString(part, i) - 1;
    } else if (c === "%") {
      while (i + 1 < part.length && part[i + 1] !== "\n" && part[i + 1] !== "\r") {
        i++;
      }
    } else if (c === "/") {
      while (i + 1 < part.length && !SPACE_OR_DELIMITER.test(part[i + 1] as string)) {
        i++;
      }
    } else if (c === "s" || c === "e") {
      const word = c === "s" ? "stream" : "endobj";
      const after = part[i + 6];
      if (
        part.startsWith(word, i) &&
        (i === from || SPACE_OR_DELIMITER.test(part[i - 1] as string)) &&
        (after === undefined || SPACE_OR_DELIMITER.test(after))
      ) {
        return { word, at: i };
      }
    }
  }
  return null;
}

/**
 * The `N G obj ... endobj` objects in a stretch of file text, with their sizes. The scan only
 * moves forward: it resumes after each object it reads, and jumps over stream data (using
 * /Length when it's right, else to the next `endstream`), so "1 0 obj" text inside a picture
 * or an attached file isn't taken for an object, and the work stays linear in the file size.
 * The `stream` and `endobj` that end an object's text are found as PDF tokens, so the same
 * words inside a string or a comment don't count.
 */
export function* scanObjects(part: string): Generator<{ number: number; size: number }> {
  const header = /(?:^|[\r\n])(\d+)[ \t]+\d+[ \t]+obj\b/g;
  for (let m = header.exec(part); m; m = header.exec(part)) {
    const start = m.index + m[0].indexOf(m[1] as string);
    const bodyAt = m.index + m[0].length;
    const keyword = nextKeyword(part, bodyAt);
    if (!keyword) {
      return;
    }
    let stop = keyword.at;
    if (keyword.word === "stream") {
      // A stream object: its data may hold anything, "endobj" included.
      let data = keyword.at + 6;
      if (part[data] === "\r") {
        data++;
      }
      if (part[data] === "\n") {
        data++;
      }
      const length = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(part.slice(bodyAt, keyword.at));
      let after = -1;
      if (length) {
        const claimed = data + Number(length[1]);
        if (/^\s*endstream/.test(part.slice(claimed, claimed + 20))) {
          after = claimed;
        }
      }
      if (after < 0) {
        const found = part.indexOf("endstream", data);
        if (found < 0) {
          return;
        }
        after = found;
      }
      const end = nextKeyword(part, after + 9);
      if (!end) {
        return;
      }
      stop = end.at;
    }
    yield { number: Number(m[1]), size: stop + 6 - start };
    header.lastIndex = stop + 6;
  }
}

/**
 * The updates appended to the file, and the bytes of objects in earlier versions that a later
 * one replaced or deleted. A version ends with `startxref N %%EOF`, where N is where its
 * cross-reference section starts; text like that inside a picture or an attached file is
 * skipped when N doesn't point at a cross-reference section. Objects are found by their
 * `N G obj ... endobj` text, so objects packed in object streams of earlier versions aren't
 * seen (their bytes stay in overhead).
 */
function revisions(bytes: Uint8Array, gone: Set<number>): { updates: number; superseded: number } {
  const text = new TextDecoder("latin1").decode(bytes);
  const ends: number[] = [];
  for (const m of text.matchAll(/startxref\s+(\d+)\s*%%EOF/g)) {
    const at = Number(m[1]);
    if (at < text.length && /^(xref|\d+\s+\d+\s+obj)/.test(text.slice(at, at + 40))) {
      ends.push(m.index + m[0].length);
    }
  }
  // A linearized file also has a cross-reference section for its first page at the start. Its
  // `startxref 0` is skipped above, so it adds no version; a real update after it still counts.
  const updates = Math.max(0, ends.length - 1);
  if (updates === 0) {
    return { updates, superseded: 0 };
  }

  const versions: Map<number, number>[] = [];
  const latest = new Map<number, number>();
  let from = 0;
  for (const [index, end] of ends.entries()) {
    const objects = new Map<number, number>();
    const part = text.slice(from, end);
    for (const found of scanObjects(part)) {
      objects.set(found.number, (objects.get(found.number) ?? 0) + found.size);
      latest.set(found.number, index);
    }
    versions.push(objects);
    from = end;
  }
  // Only versions before the last can be superseded.
  let superseded = 0;
  for (const [index, objects] of versions.entries()) {
    if (index === versions.length - 1) {
      break;
    }
    for (const [number, size] of objects) {
      if (index < (latest.get(number) ?? index) || gone.has(number)) {
        superseded += size;
      }
    }
  }
  return { updates, superseded };
}
