// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Whether a page is safe to hand to MuPDF to draw. MuPDF draws a form XObject, tiling pattern,
// soft mask or Type3 glyph by calling itself, and the WebAssembly build has a small stack: a
// page that nests about 30 of them (or a pattern that fills with itself) overflows it, which
// corrupts MuPDF's memory and kills the engine ("Out of bounds memory access"). The fuzzer
// found this with a 1 KB file. So before a page is drawn (shown, searched, exported, its text
// read or redacted), the nesting it can reach is measured here, and a page that nests too
// deeply, or contains itself, is refused with a message instead.
//
// What a content stream uses is read from the names in it (anything written /Name), which is
// quick and never misses a use. A name that only looks used (in a string, say) can only make
// the answer more careful, never less. A name missing from a drawing's own resources is looked
// for in those of what draws it, as MuPDF does, but only for the kind of thing it's used as.

import type * as mupdf from "mupdf";

/** Deepest nesting allowed: MuPDF's stack overflows at around 26 patterns or 31 forms. */
export const MAX_DRAWING_DEPTH = 20;

/** At most this many drawings (forms, patterns, glyph procedures) are looked at per page. */
const MAX_NODES = 20_000;

/** Streams bigger than this aren't read: they're assumed to use every resource they have. */
const MAX_SCANNED_STREAM = 8 * 1024 * 1024;

/** And at most this much content is read for one page. */
const MAX_SCANNED_TOTAL = 64 * 1024 * 1024;

const TOO_DEEP =
  "This page can't be shown safely: its drawings are nested too deeply (the file may be damaged or made to crash PDF readers)";
const LOOP =
  "This page can't be shown safely: one of its drawings contains itself (the file may be damaged or made to crash PDF readers)";
const TOO_COMPLEX = "This page can't be shown safely: its drawings are too complex to check";

const TILES_TOO_CLOSE =
  "This page can't be shown safely: one of its patterns repeats too many times (the file may be damaged or made to crash PDF readers)";

/**
 * Most copies of a tiling pattern that may lie on top of each other at any one point. MuPDF
 * paints every copy, so a pattern far bigger than the step it repeats at takes for ever (the
 * fuzzer found one 7,766,279,436,516,721,000 points wide repeating every point). In real
 * files copies touch, or overlap a few times; a page filled at this limit takes a minute.
 */
export const MAX_TILE_OVERLAP = 100_000;

/** The kinds of resource that can lead to another drawing, as bits, for ResourceUse. */
const CATEGORIES = { XObject: 1, Pattern: 2, ExtGState: 4, Font: 8 } as const;
type Category = keyof typeof CATEGORIES;
const CATEGORY_NAMES = Object.keys(CATEGORIES) as Category[];
const ANY_CATEGORY = 15;

/**
 * The names in a content stream, each with the kinds of resource it's used as (bits of
 * CATEGORIES). 0 is a name nothing draws with, such as a tag; every kind, when it isn't clear.
 */
type NamesUsed = Map<string, number>;

/** A drawing: content streams, and the resources of its own, if it has any. */
interface Drawing {
  id: string;
  streams: mupdf.PDFObject[];
  own: ResourceIndex | null;
  /** The pattern itself, when it's a tiling pattern. */
  tiling?: mupdf.PDFObject;
}

/** A resource dictionary's entries, by kind and name, each looked into when first used. */
class ResourceIndex {
  private readonly entries = new Map<Category, Map<string, mupdf.PDFObject>>();
  private readonly found = new Map<string, Drawing | null | undefined>();

  constructor(
    readonly key: string,
    resources: mupdf.PDFObject,
    private readonly drawingIn: (
      category: Category,
      value: mupdf.PDFObject,
      direct: string,
    ) => Drawing | null,
  ) {
    for (const category of CATEGORY_NAMES) {
      const dict = resources.get(category);
      if (!dict.isDictionary()) {
        continue;
      }
      const values = new Map<string, mupdf.PDFObject>();
      dict.forEach((value, name) => {
        values.set(String(name), value);
      });
      this.entries.set(category, values);
    }
  }

  names(category: Category): Iterable<string> {
    return this.entries.get(category)?.keys() ?? [];
  }

  /** The drawing a resource leads to, null if it draws nothing, undefined if it's missing. */
  get(category: Category, name: string): Drawing | null | undefined {
    const value = this.entries.get(category)?.get(name);
    if (!value) {
      return undefined;
    }
    const id = `${this.key}/${category}/${name}`;
    if (!this.found.has(id)) {
      // MuPDF treats a null entry as missing, and looks for the name further out.
      this.found.set(id, value.isNull() ? undefined : this.drawingIn(category, value, id));
    }
    return this.found.get(id);
  }
}

/**
 * The resources a drawing sees: its own, then those of what draws it, and so on outwards.
 * MuPDF looks for a name in each in turn, so a pattern that uses a name missing from its own
 * resources gets the one meant for its parent, which can be the pattern itself.
 */
type Scope = readonly ResourceIndex[];

/** A lookup that went past a drawing's own resources, and the drawing it found (or ""). */
interface Lookup {
  category: Category;
  name: string;
  found: string;
}

/** What measuring a drawing gave: true again wherever its outer lookups give the same. */
interface Measured {
  depth: number;
  outer: Map<string, Lookup>;
}

class Stop extends Error {}

/** Most streams of one kind (content, appearances, glyph procedures) checked for one drawing. */
export const MAX_STREAMS = 10_000;

/** Most results kept for one drawing, used where different resources surround it. */
const MAX_RESULTS = 16;

/**
 * Past a limit, the page is refused rather than passed half-checked: whatever wasn't looked
 * at could be what overflows MuPDF's stack.
 */
function tooMany(count: number): void {
  if (count > MAX_STREAMS) {
    throw new Stop(TOO_COMPLEX);
  }
}

/** Refuse a tiling pattern whose copies overlap so much that drawing it never ends. */
function checkTiling(pattern: mupdf.PDFObject): void {
  const bbox = pattern.get("BBox");
  if (!bbox.isArray()) {
    return;
  }
  const size = (from: number, to: number) =>
    Math.abs(bbox.get(to).asNumber() - bbox.get(from).asNumber());
  // MuPDF takes a step of 0 as 1.
  const step = (key: string) => Math.abs(pattern.get(key).asNumber()) || 1;
  const across = Math.max(1, size(0, 2) / step("XStep"));
  const down = Math.max(1, size(1, 3) / step("YStep"));
  if (across * down > MAX_TILE_OVERLAP) {
    throw new Stop(TILES_TOO_CLOSE);
  }
}

function lookUp(scope: Scope, category: Category, name: string): Drawing | null {
  for (const resources of scope) {
    const found = resources.get(category, name);
    if (found !== undefined) {
      return found;
    }
  }
  return null;
}

class Checker {
  private nodes = 0;
  private scanned = 0;
  /** Results for each finished drawing, by its id. */
  private readonly measured = new Map<string, Measured[]>();
  private readonly onPath = new Set<string>();
  /** Names used by each stream, by object number. */
  private readonly namesOf = new Map<number, NamesUsed | null>();
  private readonly indexes = new Map<string, ResourceIndex>();

  /**
   * How deep drawing goes from here, with the resources around it; throws Stop with the
   * reason when it's too deep.
   */
  measure(drawing: Drawing, around: Scope, level: number): Measured {
    if (level > MAX_DRAWING_DEPTH) {
      throw new Stop(TOO_DEEP);
    }
    const results = this.measured.get(drawing.id) ?? [];
    const known = results.find(({ outer }) => {
      for (const { category, name, found } of outer.values()) {
        if ((lookUp(around, category, name)?.id ?? "") !== found) {
          return false;
        }
      }
      return true;
    });
    if (known) {
      if (level - 1 + known.depth > MAX_DRAWING_DEPTH) {
        throw new Stop(TOO_DEEP);
      }
      return known;
    }
    const own = drawing.own;
    const scope = own ? [own, ...around.filter((r) => r !== own)] : around;
    const key = `${drawing.id}@${scope.map((r) => r.key).join(">")}`;
    if (this.onPath.has(key)) {
      throw new Stop(LOOP);
    }
    if (++this.nodes > MAX_NODES) {
      throw new Stop(TOO_COMPLEX);
    }
    if (drawing.tiling) {
      checkTiling(drawing.tiling);
    }
    this.onPath.add(key);
    const result: Measured = { depth: 1, outer: new Map() };
    for (const child of this.children(drawing, around, result.outer)) {
      const below = this.measure(child, scope, level + 1);
      result.depth = Math.max(result.depth, below.depth + 1);
      // What the child looked for around it, and this drawing's own resources don't have.
      for (const [id, lookup] of below.outer) {
        if (own?.get(lookup.category, lookup.name) === undefined) {
          result.outer.set(id, lookup);
        }
      }
    }
    this.onPath.delete(key);
    if (results.length < MAX_RESULTS) {
      results.push(result);
    }
    this.measured.set(drawing.id, results);
    return result;
  }

  /**
   * The drawings this one draws: the forms, patterns, masks and Type3 fonts it uses. Lookups
   * that went past its own resources are noted in `outer`.
   */
  private children(drawing: Drawing, around: Scope, outer: Map<string, Lookup>): Iterable<Drawing> {
    const own = drawing.own;
    const used = this.usedNames(drawing.streams);
    const out = new Map<string, Drawing>();
    const add = (child: Drawing | null | undefined) => {
      if (child) {
        out.set(child.id, child);
      }
    };
    if (used === null) {
      // Not known what it uses: everything in its resources (or else its parent's) counts.
      const resources = own ?? around[0];
      for (const category of CATEGORY_NAMES) {
        for (const name of resources?.names(category) ?? []) {
          const child = resources?.get(category, name);
          add(child);
          if (!own) {
            outer.set(`${category}/${name}`, { category, name, found: child?.id ?? "" });
          }
        }
      }
      return out.values();
    }
    for (const [name, kinds] of used) {
      for (const category of CATEGORY_NAMES) {
        const mine = own?.get(category, name);
        if (mine !== undefined) {
          // Its own resource of that name counts whatever the name seems to be used as.
          add(mine);
        } else if (kinds & CATEGORIES[category]) {
          const found = lookUp(around, category, name);
          add(found);
          outer.set(`${category}/${name}`, { category, name, found: found?.id ?? "" });
        }
      }
    }
    return out.values();
  }

  /** The drawings in a resource dictionary, by name. `owner` names a direct dictionary. */
  resourcesOf(resources: mupdf.PDFObject, owner: string): ResourceIndex | null {
    if (!resources.isDictionary()) {
      return null;
    }
    const key = resources.isIndirect() ? `r${resources.asIndirect()}` : owner;
    const known = this.indexes.get(key);
    if (known) {
      return known;
    }
    const index = new ResourceIndex(key, resources, (category, value, direct) =>
      this.drawingIn(category, value, direct),
    );
    this.indexes.set(key, index);
    return index;
  }

  /** The drawing a resource leads to, or null if it draws nothing itself. */
  private drawingIn(category: Category, value: mupdf.PDFObject, direct: string): Drawing | null {
    const drawingOf = (
      object: mupdf.PDFObject,
      streams: mupdf.PDFObject[],
      tiling?: mupdf.PDFObject,
    ): Drawing => {
      const num = object.isIndirect() ? String(object.asIndirect()) : direct;
      const read = () => this.resourcesOf(object.get("Resources"), num);
      let own: ResourceIndex | null | undefined;
      return {
        id: tiling ? `pattern ${num}` : num,
        streams,
        tiling,
        get own() {
          if (own === undefined) {
            own = read();
          }
          return own;
        },
      };
    };
    switch (category) {
      case "XObject":
        return value.isStream() && value.get("Subtype").asName() === "Form"
          ? drawingOf(value, [value])
          : null;
      case "Pattern":
        return value.isStream() && value.get("PatternType").asNumber() === 1
          ? drawingOf(value, [value], value)
          : null;
      case "ExtGState": {
        const group = value.get("SMask").get("G");
        return group.isStream() ? drawingOf(group, [group]) : null;
      }
      case "Font": {
        if (value.get("Subtype").asName() !== "Type3") {
          return null;
        }
        const procs: mupdf.PDFObject[] = [];
        const charProcs = value.get("CharProcs");
        if (charProcs.isDictionary()) {
          charProcs.forEach((proc) => {
            if (proc.isStream()) {
              procs.push(proc);
            }
          });
        }
        return drawingOf(value, procs);
      }
    }
  }

  /** Every name in the streams, or null when they're too big to read (then all count). */
  private usedNames(streams: mupdf.PDFObject[]): NamesUsed | null {
    tooMany(streams.length);
    const all: NamesUsed = new Map();
    for (const stream of streams) {
      const num = stream.isIndirect() ? stream.asIndirect() : -1;
      let names = num >= 0 ? this.namesOf.get(num) : undefined;
      if (names === undefined) {
        names = this.readNames(stream);
        if (num >= 0) {
          this.namesOf.set(num, names);
        }
      }
      if (names === null) {
        return null;
      }
      for (const [name, kinds] of names) {
        all.set(name, (all.get(name) ?? 0) | kinds);
      }
    }
    return all;
  }

  private readNames(stream: mupdf.PDFObject): NamesUsed | null {
    const length = stream.get("Length").asNumber();
    if (length > MAX_SCANNED_STREAM || this.scanned + length > MAX_SCANNED_TOTAL) {
      return null;
    }
    let bytes: Uint8Array;
    try {
      const buffer = stream.readStream();
      try {
        bytes = buffer.asUint8Array();
        if (bytes.length > MAX_SCANNED_STREAM) {
          return null;
        }
        this.scanned += bytes.length;
        if (this.scanned > MAX_SCANNED_TOTAL) {
          return null;
        }
        // Damaged data can read as nothing here, though MuPDF draws the part before the damage.
        if (bytes.length === 0 && hasData(stream)) {
          return null;
        }
        return namesUsed(bytes);
      } finally {
        buffer.destroy();
      }
    } catch {
      // Not readable here (MuPDF may still draw part of it): every resource counts as used.
      return null;
    }
  }
}

/** Whether there's anything in the stream before it's decompressed. */
function hasData(stream: mupdf.PDFObject): boolean {
  const raw = stream.readRawStream();
  try {
    return raw.getLength() > 0;
  } finally {
    raw.destroy();
  }
}

const DELIMITER = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) {
  DELIMITER[c] = 1;
}
for (const c of "()<>[]{}/%") {
  DELIMITER[c.charCodeAt(0)] = 1;
}

/** The operators that use a name as a resource that can be a drawing. */
const DRAWING_OPERATORS: Record<string, number> = {
  Do: CATEGORIES.XObject,
  scn: CATEGORIES.Pattern,
  SCN: CATEGORIES.Pattern,
  gs: CATEGORIES.ExtGState,
  Tf: CATEGORIES.Font,
};
/** Other operators a name can come before (as a colour space, a tag, in an inline image…). */
const OTHER_OPERATORS = new Set("cs CS sh ri BMC BDC MP DP ID".split(" "));

/** How many tokens after a name are looked at to find its operator. */
const MAX_OPERANDS = 64;

/**
 * What the name ending at `from` is used as, from the first operator after it: bits of
 * CATEGORIES. All of them when that isn't clear (a string or comment in between, whose text
 * could look like an operator, or no operator soon after).
 */
function usedAs(bytes: Uint8Array, from: number): number {
  const n = bytes.length;
  let i = from;
  for (let tokens = 0; tokens < MAX_OPERANDS && i < n; tokens++) {
    while (i < n && DELIMITER[bytes[i] as number]) {
      const c = bytes[i] as number;
      if (c === 0x28 /* ( */ || c === 0x25 /* % */) {
        return ANY_CATEGORY;
      }
      if (c === 0x3c /* < */) {
        if (bytes[i + 1] !== 0x3c) {
          return ANY_CATEGORY;
        }
        i++;
      }
      i++;
      if (c === 0x2f /* / */) {
        while (i < n && !DELIMITER[bytes[i] as number]) {
          i++;
        }
      }
    }
    let word = "";
    while (i < n && !DELIMITER[bytes[i] as number]) {
      if (word.length < 32) {
        word += String.fromCharCode(bytes[i] as number);
      }
      i++;
    }
    const kind = Object.hasOwn(DRAWING_OPERATORS, word) ? DRAWING_OPERATORS[word] : undefined;
    if (kind !== undefined) {
      return kind;
    }
    if (OTHER_OPERATORS.has(word)) {
      return 0;
    }
    // An operator run together with a number ("1scn"), which MuPDF reads as two tokens.
    if (/(?:Do|scn|SCN|gs|Tf)$/.test(word)) {
      return ANY_CATEGORY;
    }
  }
  return ANY_CATEGORY;
}

/** Every /Name in the bytes, with #xx escapes decoded, and what each is used as. */
export function namesUsed(bytes: Uint8Array): Map<string, number> {
  const names: NamesUsed = new Map();
  const n = bytes.length;
  for (let i = 0; i < n; i++) {
    if (bytes[i] !== 0x2f) {
      continue;
    }
    let j = i + 1;
    while (j < n && !DELIMITER[bytes[j] as number]) {
      j++;
    }
    let name = "";
    for (let k = i + 1; k < j; k++) {
      const c = bytes[k] as number;
      if (c === 0x23 && k + 2 < j) {
        const code = Number.parseInt(
          String.fromCharCode(bytes[k + 1] as number, bytes[k + 2] as number),
          16,
        );
        if (!Number.isNaN(code)) {
          name += String.fromCharCode(code);
          k += 2;
          continue;
        }
      }
      name += String.fromCharCode(c);
    }
    const kinds = names.get(name) ?? 0;
    if (kinds !== ANY_CATEGORY) {
      names.set(name, kinds | usedAs(bytes, j));
    }
    i = j - 1;
  }
  return names;
}

/** The page's content streams. */
function contentStreams(page: mupdf.PDFObject): mupdf.PDFObject[] {
  const contents = page.get("Contents");
  if (contents.isStream()) {
    return [contents];
  }
  const out: mupdf.PDFObject[] = [];
  if (contents.isArray()) {
    tooMany(contents.length);
    for (let i = 0; i < contents.length; i++) {
      const item = contents.get(i);
      if (item.isStream()) {
        out.push(item);
      }
    }
  }
  return out;
}

/** The appearance streams of the page's annotations (normal, rollover and down). */
function appearances(page: mupdf.PDFObject): mupdf.PDFObject[] {
  const annots = page.get("Annots");
  const out: mupdf.PDFObject[] = [];
  if (!annots.isArray()) {
    return out;
  }
  for (let i = 0; i < annots.length; i++) {
    const ap = annots.get(i).get("AP");
    if (!ap.isDictionary()) {
      continue;
    }
    for (const kind of ["N", "R", "D"]) {
      const entry = ap.get(kind);
      if (entry.isStream()) {
        out.push(entry);
      } else if (entry.isDictionary()) {
        entry.forEach((state) => {
          if (state.isStream()) {
            out.push(state);
          }
        });
      }
    }
    tooMany(out.length);
  }
  return out;
}

/**
 * Why the page (its object from the page tree) can't be drawn safely, or null if it can.
 * Its content and every annotation's appearance are checked.
 */
export function drawingProblem(page: mupdf.PDFObject): string | null {
  const checker = new Checker();
  const id = page.isIndirect() ? page.asIndirect() : -1;
  try {
    const own = checker.resourcesOf(page.getInheritable("Resources"), `page${id}`);
    checker.measure({ id: `page${id}`, streams: contentStreams(page), own }, [], 1);
    const around = own ? [own] : [];
    for (const [i, ap] of appearances(page).entries()) {
      const key = ap.isIndirect() ? String(ap.asIndirect()) : `ap${id}/${i}`;
      const resources = checker.resourcesOf(ap.get("Resources"), key);
      checker.measure({ id: key, streams: [ap], own: resources }, around, 2);
    }
    return null;
  } catch (err) {
    if (err instanceof Stop) {
      return err.message;
    }
    throw err;
  }
}
