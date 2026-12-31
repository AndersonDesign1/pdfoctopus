// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Copying pages from one PDF to another (Merge, Insert, Extract, Split) with what sits on top of
// them. MuPDF's graftPage brings only a page's own content, so without this a signature, a
// comment, a link or a filled-in form would be missing from the copy without a word.
//
// Annotations, fields and bookmarks point back at pages (/P, /Dest, /Parent), and MuPDF copies
// whatever an object points to, so copying them whole would drag the rest of the source file
// along. Here each one is built anew, entry by entry: entries that point at other things on the
// page are pointed at their copies, and any other entry that leads to a page is left out.
//
// What doesn't come along: links to pages that weren't copied, links and buttons that do more
// than open a web address or turn a page, and digital signatures. A signature covers the bytes
// of the file it was made in, so in a copy it could only look signed.

import type * as mupdf from "mupdf";
import { acroForm } from "./forms";

type Obj = mupdf.PDFObject;

/** How deep fields, bookmarks and name trees are followed: far more than real files use. */
const MAX_DEPTH = 32;
/** The most bookmarks copied from one file. */
const MAX_BOOKMARKS = 20_000;

/** Entries of an annotation or field that point at others, which are set separately. */
const POINTERS = new Set([
  "P",
  "Parent",
  "Popup",
  "IRT",
  "Kids",
  "Dest",
  "A",
  "PA",
  "StructParent",
]);

/** What was copied that belongs to the document rather than to a page. */
export interface CopiedExtras {
  /** Fields for the top level of the form. */
  fields: Obj[];
  /** Fonts the fields use, by the name they use in this document. */
  fonts: Map<string, Obj>;
  needAppearances: boolean;
  /** Top-level bookmarks, not yet linked to each other. */
  bookmarks: Bookmark[];
  /** Boxes with a digital signature in them, which were left out. */
  signaturesLeftOut: number;
}

interface Bookmark {
  object: Obj;
  open: boolean;
  children: Bookmark[];
}

export function noExtras(): CopiedExtras {
  return {
    fields: [],
    fonts: new Map(),
    needAppearances: false,
    bookmarks: [],
    signaturesLeftOut: 0,
  };
}

/**
 * Copy pages of `src` (indices, in order) to the end of `dst`, with their annotations and
 * links. Fields and bookmarks are added to `extras`, for addExtras to put in the document.
 */
export function copyPages(
  dst: mupdf.PDFDocument,
  src: mupdf.PDFDocument,
  pages: readonly number[],
  extras: CopiedExtras,
): void {
  // A graft map shares resources (fonts, images) between the pages of one source file.
  const graft = dst.newGraftMap();
  // A page asked for twice is a second copy with things of its own, so it starts a new round.
  let round: number[] = [];
  const rounds = [round];
  for (const page of pages) {
    if (round.includes(page)) {
      round = [];
      rounds.push(round);
    }
    round.push(page);
  }
  rounds.forEach((indices, i) => {
    new PageCopier(dst, src, graft, extras).copy(indices, i === 0);
  });
}

class PageCopier {
  /** Source page object number to its copy. */
  private readonly pages = new Map<number, Obj>();
  /** Source annotation or field object number to its copy. */
  private readonly copies = new Map<number, Obj>();
  /** Objects already known not to lead to a page. */
  private readonly pageless = new Set<number>();
  /** New names of fonts whose name this document uses for another font. */
  private readonly fontNames = new Map<string, string>();
  private readonly srcForm: Obj | null;

  constructor(
    private readonly dst: mupdf.PDFDocument,
    private readonly src: mupdf.PDFDocument,
    private readonly graft: mupdf.PDFGraftMap,
    private readonly extras: CopiedExtras,
  ) {
    this.srcForm = acroForm(src);
  }

  copy(indices: readonly number[], withBookmarks: boolean): void {
    const copied: [Obj, Obj][] = [];
    for (const index of indices) {
      this.graft.graftPage(-1, this.src, index);
      const from = this.src.findPage(index);
      const to = this.dst.findPage(this.dst.countPages() - 1);
      this.pages.set(from.asIndirect(), to);
      copied.push([from, to]);
    }
    const fieldsBefore = this.extras.fields.length;
    for (const [from, to] of copied) {
      this.copyAnnotations(from, to);
    }
    if (this.extras.fields.length > fieldsBefore) {
      this.copyFormDefaults(fieldsBefore);
    }
    if (withBookmarks) {
      this.extras.bookmarks.push(...this.copyBookmarks());
    }
  }

  private copyAnnotations(from: Obj, to: Obj): void {
    const annots = from.get("Annots");
    if (!annots.isArray() || annots.length === 0) {
      return;
    }
    const made: [Obj, Obj][] = [];
    const list = this.dst.newArray();
    for (let i = 0; i < annots.length; i++) {
      const annot = annots.get(i);
      if (!annot.isDictionary()) {
        continue;
      }
      // The same box listed twice, or on a second page, is copied once.
      if (annot.isIndirect() && this.copies.has(annot.asIndirect())) {
        continue;
      }
      const copy = this.copyAnnotation(annot, to);
      if (!copy) {
        continue;
      }
      list.push(copy);
      made.push([annot, copy]);
    }
    // Replies and pop-ups point at each other, so they're joined up once all are made.
    for (const [annot, copy] of made) {
      for (const key of ["Popup", "IRT"]) {
        this.point(annot, copy, key);
      }
      if (nameOf(annot, "Subtype") === "Popup") {
        this.point(annot, copy, "Parent");
      }
      if (copy.get("IRT").isNull()) {
        copy.delete("RT");
      }
    }
    if (list.length > 0) {
      to.put("Annots", list);
    }
  }

  /** Point an entry at the copy of what it points at, if that was copied. */
  private point(from: Obj, to: Obj, key: string): void {
    const target = from.get(key);
    const copy = target.isIndirect() ? this.copies.get(target.asIndirect()) : undefined;
    if (copy && copy.asIndirect() !== to.asIndirect()) {
      to.put(key, copy);
    }
  }

  private copyAnnotation(annot: Obj, page: Obj): Obj | null {
    const type = nameOf(annot, "Subtype");
    const widget = type === "Widget";
    if (widget && isSigned(annot)) {
      this.extras.signaturesLeftOut++;
      return null;
    }
    const action = this.copyAction(annot);
    if (type === "Link" && !action) {
      return null;
    }

    const copy = this.copyEntries(annot, widget);
    if (action) {
      copy.put(action.key, action.value);
    }
    copy.put("P", page);
    const added = this.dst.addObject(copy);
    if (annot.isIndirect()) {
      this.copies.set(annot.asIndirect(), added);
    }
    if (widget) {
      this.joinForm(annot, added);
    }
    return added;
  }

  /** A copy of a dictionary without the entries that point at pages or other annotations. */
  private copyEntries(from: Obj, field: boolean): Obj {
    const copy = this.dst.newDictionary();
    from.forEach((value, key) => {
      const name = String(key);
      // Scripts are kept only where they format a field.
      if (POINTERS.has(name) || (name === "AA" && !field)) {
        return;
      }
      if (this.leadsToPage(value)) {
        return;
      }
      copy.put(name, this.graft.graftObject(value));
    });
    return copy;
  }

  // -- Links ------------------------------------------------------------------------------

  /** Where an annotation goes when clicked, for the copy; null if it goes nowhere it still can. */
  private copyAction(annot: Obj): { key: "A" | "Dest"; value: Obj } | null {
    const target = this.targetOf(annot);
    if (target) {
      const value = this.copyDestination(target);
      return value && { key: "Dest", value };
    }
    const action = annot.get("A");
    const kind = nameOf(action, "S");
    if (kind !== "URI" && kind !== "Named") {
      return null;
    }
    const value = this.dst.newDictionary();
    for (const key of ["S", "URI", "IsMap", "N"]) {
      const entry = action.get(key);
      if (!entry.isNull() && !this.leadsToPage(entry)) {
        value.put(key, this.graft.graftObject(entry));
      }
    }
    return { key: "A", value };
  }

  /** The place in this file that a link or bookmark goes to, if it goes to one. */
  private targetOf(object: Obj): Obj | null {
    const dest = object.get("Dest");
    if (!dest.isNull()) {
      return dest;
    }
    const action = object.get("A");
    if (nameOf(action, "S") !== "GoTo") {
      return null;
    }
    const target = action.get("D");
    return target.isNull() ? null : target;
  }

  /** A destination on the copy of its page, or null if that page wasn't copied. */
  private copyDestination(target: Obj): Obj | null {
    let dest: Obj | null = target;
    if (target.isName() || target.isString()) {
      dest = this.namedDestination(target);
    }
    if (dest?.isDictionary()) {
      dest = dest.get("D");
    }
    if (!dest?.isArray() || dest.length === 0) {
      return null;
    }
    const first = dest.get(0);
    const page = first.isIndirect() ? this.pages.get(first.asIndirect()) : undefined;
    if (!page) {
      return null;
    }
    const copy = this.dst.newArray();
    copy.push(page);
    for (let i = 1; i < dest.length; i++) {
      const item = dest.get(i);
      if (item.isName() || item.isNumber() || item.isNull()) {
        copy.push(this.graft.graftObject(item));
      }
    }
    return copy;
  }

  private namedDestination(name: Obj): Obj | null {
    const root = this.src.getTrailer().get("Root");
    if (name.isName()) {
      const old = root.get("Dests").get(name.asName());
      return old.isNull() ? null : old;
    }
    this.names ??= readNameTree(root.get("Names").get("Dests"));
    return this.names.get(name.asString()) ?? null;
  }
  private names: Map<string, Obj> | undefined;

  // -- Forms ------------------------------------------------------------------------------

  /** Put a copied box under copies of the fields it belongs to, or at the top of the form. */
  private joinForm(widget: Obj, copy: Obj): void {
    let from = widget;
    let to = copy;
    // A damaged file can make a field its own parent.
    const seen = new Set<number>(widget.isIndirect() ? [widget.asIndirect()] : []);
    for (let depth = 0; depth < MAX_DEPTH; depth++) {
      const parent = from.get("Parent");
      if (!parent.isDictionary() || !parent.isIndirect()) {
        break;
      }
      const id = parent.asIndirect();
      if (seen.has(id)) {
        break;
      }
      seen.add(id);
      const known = this.copies.get(id);
      const above = known ?? this.dst.addObject(this.copyEntries(parent, true));
      this.copies.set(id, above);
      if (!above.get("Kids").isArray()) {
        above.put("Kids", this.dst.newArray());
      }
      to.put("Parent", above);
      above.get("Kids").push(to);
      if (known) {
        return;
      }
      from = parent;
      to = above;
    }
    this.extras.fields.push(to);
  }

  /** What fields take from their form when they don't say: how text looks, and its fonts. */
  private copyFormDefaults(first: number): void {
    const form = this.srcForm;
    const fields = this.extras.fields.slice(first);
    for (const key of ["DA", "Q"]) {
      const value = form?.get(key);
      if (!value || value.isNull()) {
        continue;
      }
      for (const field of fields) {
        if (field.get(key).isNull()) {
          field.put(key, this.graft.graftObject(value));
        }
      }
    }
    const need = form?.get("NeedAppearances");
    if (need?.isBoolean() && need.asBoolean()) {
      this.extras.needAppearances = true;
    }

    const existing = acroForm(this.dst)?.get("DR").get("Font");
    form
      ?.get("DR")
      .get("Font")
      .forEach((font, key) => {
        if (this.leadsToPage(font)) {
          return;
        }
        const name = String(key);
        const taken = (n: string): Obj | null => {
          const own = existing?.get(n);
          return own && !own.isNull() ? own : (this.extras.fonts.get(n) ?? null);
        };
        const same = taken(name);
        if (same && sameFont(same, font)) {
          return;
        }
        let free = name;
        for (let n = 2; taken(free); n++) {
          free = `${name}_${n}`;
        }
        if (free !== name) {
          this.fontNames.set(name, free);
        }
        this.extras.fonts.set(free, this.graft.graftObject(font));
      });
    if (this.fontNames.size === 0) {
      return;
    }
    for (const field of fields) {
      this.renameFonts(field, 0);
    }
  }

  private renameFonts(field: Obj, depth: number): void {
    const look = field.get("DA");
    if (look.isString()) {
      const text = look.asString();
      const renamed = text.replace(/\/([^\s/]+)(?=\s+-?[\d.]+\s+Tf)/g, (all, name: string) => {
        const other = this.fontNames.get(name);
        return other ? `/${other}` : all;
      });
      if (renamed !== text) {
        field.put("DA", this.dst.newString(renamed));
      }
    }
    const kids = field.get("Kids");
    if (!kids.isArray() || depth >= MAX_DEPTH) {
      return;
    }
    for (let i = 0; i < kids.length; i++) {
      this.renameFonts(kids.get(i), depth + 1);
    }
  }

  // -- Bookmarks --------------------------------------------------------------------------

  /** Copies of the bookmarks that lead to a copied page, and of the ones above them. */
  private copyBookmarks(): Bookmark[] {
    const seen = new Set<number>();
    const walk = (first: Obj, depth: number): Bookmark[] => {
      const out: Bookmark[] = [];
      let item = first;
      while (item.isDictionary() && item.isIndirect() && seen.size < MAX_BOOKMARKS) {
        const id = item.asIndirect();
        if (seen.has(id)) {
          break;
        }
        seen.add(id);
        const children = depth < MAX_DEPTH ? walk(item.get("First"), depth + 1) : [];
        const target = this.targetOf(item);
        const dest = target && this.copyDestination(target);
        if (dest || children.length > 0) {
          const copy = this.dst.newDictionary();
          for (const key of ["Title", "C", "F"]) {
            const value = item.get(key);
            if (!value.isNull() && !this.leadsToPage(value)) {
              copy.put(key, this.graft.graftObject(value));
            }
          }
          if (dest) {
            copy.put("Dest", dest);
          }
          const count = item.get("Count");
          out.push({
            object: this.dst.addObject(copy),
            open: count.isNumber() && count.asNumber() > 0,
            children,
          });
        }
        item = item.get("Next");
      }
      return out;
    };
    return walk(this.src.getTrailer().get("Root").get("Outlines").get("First"), 0);
  }

  // ---------------------------------------------------------------------------------------

  /** Whether following a value ends up at a page, which copying it would bring along. */
  private leadsToPage(value: Obj): boolean {
    const visited = new Set<number>();
    const queue: Obj[] = [value];
    for (let next = queue.pop(); next; next = queue.pop()) {
      if (next.isIndirect()) {
        const id = next.asIndirect();
        if (visited.has(id) || this.pageless.has(id)) {
          continue;
        }
        visited.add(id);
      }
      if (next.isDictionary()) {
        const type = nameOf(next, "Type");
        if (type === "Page" || type === "Pages" || type === "Catalog") {
          return true;
        }
      }
      if (next.isDictionary() || next.isArray()) {
        next.forEach((item) => {
          if (item.isIndirect() || item.isDictionary() || item.isArray()) {
            queue.push(item);
          }
        });
      }
    }
    for (const id of visited) {
      this.pageless.add(id);
    }
    return false;
  }
}

/**
 * The entries addExtras changes, to snapshot before and after so the change can be undone.
 */
export function entriesForExtras(
  pdf: mupdf.PDFDocument,
  extras: CopiedExtras,
): [mupdf.PDFObject, string][] {
  const root = pdf.getTrailer().get("Root");
  const entries: [Obj, string][] = [];
  if (extras.fields.length > 0) {
    entries.push([root, "AcroForm"]);
    const form = root.get("AcroForm");
    if (form.isDictionary()) {
      for (const key of ["Fields", "DA", "DR", "XFA", "NeedAppearances"]) {
        entries.push([form, key]);
      }
      const dr = form.get("DR");
      if (dr.isIndirect()) {
        entries.push([dr, "Font"]);
      }
      const fonts = dr.isDictionary() ? dr.get("Font") : null;
      if (fonts?.isIndirect()) {
        for (const name of ["Helv", ...extras.fonts.keys()]) {
          entries.push([fonts, name]);
        }
      }
    }
  }
  if (extras.bookmarks.length > 0) {
    entries.push([root, "Outlines"]);
    const outlines = root.get("Outlines");
    if (outlines.isDictionary()) {
      for (const key of ["First", "Last", "Count"]) {
        entries.push([outlines, key]);
      }
      const last = outlines.get("Last");
      if (last.isDictionary()) {
        entries.push([last, "Next"]);
      }
    }
  }
  return entries;
}

/** Put copied fields in the document's form, and copied bookmarks after its own. */
export function addExtras(
  pdf: mupdf.PDFDocument,
  extras: CopiedExtras,
  ensureForm: (pdf: mupdf.PDFDocument) => mupdf.PDFObject,
): void {
  if (extras.fields.length > 0) {
    const form = ensureForm(pdf);
    // A hybrid form's XFA copy would show the form without the new fields.
    form.delete("XFA");
    const fonts = form.get("DR").get("Font");
    for (const [name, font] of extras.fonts) {
      fonts.put(name, font);
    }
    if (extras.needAppearances) {
      form.put("NeedAppearances", true);
    }
    const list = form.get("Fields");
    const names = new Set<string>();
    for (let i = 0; i < list.length; i++) {
      const name = list.get(i).get("T");
      if (name.isString()) {
        names.add(name.asString());
      }
    }
    for (const field of extras.fields) {
      // Fields with the same name share one answer, so a copy whose name is taken gets its own.
      const own = field.get("T");
      if (own.isString()) {
        let name = own.asString();
        for (let n = 2; names.has(name); n++) {
          name = `${own.asString()}_${n}`;
        }
        if (name !== own.asString()) {
          field.put("T", pdf.newString(name));
        }
        names.add(name);
      }
      list.push(field);
    }
  }
  if (extras.bookmarks.length > 0) {
    const root = pdf.getTrailer().get("Root");
    let outlines = root.get("Outlines");
    if (!outlines.isDictionary()) {
      outlines = pdf.addObject(pdf.newDictionary());
      outlines.put("Type", pdf.newName("Outlines"));
      root.put("Outlines", outlines);
    }
    const last = outlines.get("Last");
    const shown = linkBookmarks(outlines, extras.bookmarks, last.isDictionary() ? last : null);
    const count = outlines.get("Count");
    outlines.put("Count", (count.isNumber() ? Math.max(count.asNumber(), 0) : 0) + shown);
  }
}

/** Link bookmarks under a parent, after `previous`; returns how many show. */
function linkBookmarks(parent: Obj, items: readonly Bookmark[], previous: Obj | null): number {
  let shown = 0;
  let before = previous;
  for (const { object, open, children } of items) {
    object.put("Parent", parent);
    if (before) {
      before.put("Next", object);
      object.put("Prev", before);
    } else {
      parent.put("First", object);
    }
    before = object;
    shown++;
    if (children.length > 0) {
      const below = linkBookmarks(object, children, null);
      object.put("Count", open ? below : -below);
      if (open) {
        shown += below;
      }
    }
  }
  if (before) {
    parent.put("Last", before);
  }
  return shown;
}

function nameOf(object: Obj, key: string): string {
  if (!object.isDictionary()) {
    return "";
  }
  const value = object.get(key);
  return value.isName() ? value.asName() : "";
}

/** Whether a box is a digital signature field that has been signed. */
function isSigned(widget: Obj): boolean {
  let signature = false;
  let value = false;
  let node = widget;
  for (let depth = 0; node.isDictionary() && depth < MAX_DEPTH; depth++) {
    if (nameOf(node, "FT") === "Sig") {
      signature = true;
    }
    if (!node.get("V").isNull()) {
      value = true;
    }
    node = node.get("Parent");
  }
  return signature && value;
}

/** Whether two fonts are the same standard font, or the same embedded one can't be told. */
function sameFont(a: Obj, b: Obj): boolean {
  const plain = (font: Obj) =>
    font.get("FontDescriptor").isNull() && !font.get("BaseFont").isNull();
  const encoding = (font: Obj) => {
    const value = font.get("Encoding");
    return value.isName() ? value.asName() : value.isNull() ? "" : null;
  };
  return (
    plain(a) &&
    plain(b) &&
    nameOf(a, "BaseFont") === nameOf(b, "BaseFont") &&
    encoding(a) !== null &&
    encoding(a) === encoding(b)
  );
}

/** Every name in a name tree, with its value. */
function readNameTree(tree: Obj): Map<string, Obj> {
  const out = new Map<string, Obj>();
  const seen = new Set<number>();
  const walk = (node: Obj, depth: number) => {
    if (!node.isDictionary() || depth > MAX_DEPTH) {
      return;
    }
    if (node.isIndirect()) {
      if (seen.has(node.asIndirect())) {
        return;
      }
      seen.add(node.asIndirect());
    }
    const names = node.get("Names");
    if (names.isArray()) {
      for (let i = 0; i + 1 < names.length; i += 2) {
        const key = names.get(i);
        if (key.isString()) {
          out.set(key.asString(), names.get(i + 1));
        }
      }
    }
    const kids = node.get("Kids");
    if (kids.isArray()) {
      for (let i = 0; i < kids.length; i++) {
        walk(kids.get(i), depth + 1);
      }
    }
  };
  walk(tree, 0);
  return out;
}
