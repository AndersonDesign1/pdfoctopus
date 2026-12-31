// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What comes along when pages are copied between PDFs (Merge, Insert, Extract, Split, and PDF
// to Word, which works on a copy): annotations, links, form fields and bookmarks.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as mupdf from "mupdf";
import { afterEach, describe, expect, it } from "vitest";
import { createBlankPdf, PdfEngine } from "./engine";
import { WordWriter } from "./word";
import { inflatePart, readZip } from "./zip";

const fixtures = join(import.meta.dirname, "..", "..", "..", "fixtures");
const read = (path: string) => new Uint8Array(readFileSync(join(fixtures, path)));
const FORM = "third-party/py-pdf/012-libreoffice-form_libreoffice-form.pdf";

const opened: PdfEngine[] = [];
afterEach(() => {
  for (const engine of opened.splice(0)) {
    engine.close();
  }
});

function open(bytes: Uint8Array): PdfEngine {
  const engine = new PdfEngine();
  opened.push(engine);
  engine.open(bytes);
  return engine;
}

/** Look inside a file with MuPDF; it must open without being repaired. */
function inspect<T>(bytes: Uint8Array, look: (pdf: mupdf.PDFDocument) => T): T {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf");
  try {
    const pdf = doc.asPDF() as mupdf.PDFDocument;
    expect(pdf.wasRepaired()).toBe(false);
    return look(pdf);
  } finally {
    doc.destroy();
  }
}

/** Every object of a type in a file, whether or not anything still uses it. */
function countObjects(pdf: mupdf.PDFDocument, type: string): number {
  let found = 0;
  for (let i = 1; i < pdf.countObjects(); i++) {
    const object = pdf.newIndirect(i).resolve();
    if (!object.isDictionary()) {
      continue;
    }
    const name = object.get("Type");
    if (name.isName() && name.asName() === type) {
      found++;
    }
  }
  return found;
}

const root = (pdf: mupdf.PDFDocument) => pdf.getTrailer().get("Root");

/** The titles of a level of bookmarks and those below, with the page each goes to. */
function bookmarks(pdf: mupdf.PDFDocument): string[] {
  const out: string[] = [];
  const pages = Array.from({ length: pdf.countPages() }, (_, i) => pdf.findPage(i).asIndirect());
  const walk = (first: mupdf.PDFObject, depth: number) => {
    let previous = 0;
    for (let item = first; item.isDictionary(); item = item.get("Next")) {
      const prev = item.get("Prev");
      expect(prev.isNull() ? 0 : prev.asIndirect()).toBe(previous);
      previous = item.asIndirect();
      const page = pages.indexOf(item.get("Dest").get(0).asIndirect());
      out.push(`${"  ".repeat(depth)}${item.get("Title").asString()} > ${page}`);
      walk(item.get("First"), depth + 1);
    }
  };
  walk(root(pdf).get("Outlines").get("First"), 0);
  return out;
}

/**
 * Three pages, each with a link to the web, to the next page (the last to the first) and to the
 * second page by name; and bookmarks "One" (with "One and a bit" below it, on page 2), "Two"
 * and "Three".
 */
function linkedPdf(): Uint8Array {
  const pdf = new mupdf.PDFDocument();
  try {
    for (let i = 0; i < 3; i++) {
      pdf.insertPage(-1, pdf.addPage([0, 0, 300, 400], 0, pdf.newDictionary(), ""));
    }
    const page = (i: number) => pdf.findPage(i);
    const goTo = (i: number) => {
      const dest = pdf.newArray();
      dest.push(page(i));
      dest.push(pdf.newName("Fit"));
      return dest;
    };
    const link = (key: string, value: mupdf.PDFObject) => {
      const made = pdf.newDictionary();
      made.put("Type", pdf.newName("Annot"));
      made.put("Subtype", pdf.newName("Link"));
      const rect = pdf.newArray();
      for (const n of [10, 10, 60, 30]) {
        rect.push(n);
      }
      made.put("Rect", rect);
      made.put(key, value);
      return pdf.addObject(made);
    };
    for (let i = 0; i < 3; i++) {
      const web = pdf.newDictionary();
      web.put("S", pdf.newName("URI"));
      web.put("URI", pdf.newString(`https://example.com/${i}`));
      const jump = pdf.newDictionary();
      jump.put("S", pdf.newName("GoTo"));
      jump.put("D", goTo((i + 1) % 3));
      const annots = pdf.newArray();
      annots.push(link("A", web));
      annots.push(link("A", jump));
      annots.push(link("Dest", pdf.newString("second")));
      page(i).put("Annots", annots);
    }
    const names = pdf.newArray();
    names.push(pdf.newString("second"));
    names.push(goTo(1));
    const tree = pdf.newDictionary();
    tree.put("Names", names);
    const all = pdf.newDictionary();
    all.put("Dests", tree);
    root(pdf).put("Names", all);

    const item = (title: string, to: number, parent: mupdf.PDFObject) => {
      const made = pdf.addObject(pdf.newDictionary());
      made.put("Title", pdf.newString(title));
      made.put("Dest", goTo(to));
      made.put("Parent", parent);
      return made;
    };
    const outlines = pdf.addObject(pdf.newDictionary());
    const tops = [item("One", 0, outlines), item("Two", 1, outlines), item("Three", 2, outlines)];
    const [one, two, three] = tops as [mupdf.PDFObject, mupdf.PDFObject, mupdf.PDFObject];
    const below = item("One and a bit", 1, one);
    one.put("First", below);
    one.put("Last", below);
    one.put("Count", -1);
    one.put("Next", two);
    two.put("Prev", one);
    two.put("Next", three);
    three.put("Prev", two);
    outlines.put("First", one);
    outlines.put("Last", three);
    outlines.put("Count", 3);
    root(pdf).put("Outlines", outlines);
    return pdf.saveToBuffer("").asUint8Array().slice();
  } finally {
    pdf.destroy();
  }
}

/** Where each link on a page goes: an address, or "page n". */
function links(pdf: mupdf.PDFDocument, index: number): string[] {
  const annots = pdf.findPage(index).get("Annots");
  const pages = Array.from({ length: pdf.countPages() }, (_, i) => pdf.findPage(i).asIndirect());
  return Array.from({ length: annots.length }, (_, i) => {
    const dest = annots.get(i).get("Dest");
    if (dest.isArray()) {
      return `page ${pages.indexOf(dest.get(0).asIndirect())}`;
    }
    return annots.get(i).get("A").get("URI").asString();
  });
}

/** Puts a signature, a rectangle, a note and a text box on a page. */
function markUp(engine: PdfEngine, page: number): void {
  const image = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 20, 10], false);
  image.clear(90);
  const color = [1, 0, 0] as [number, number, number];
  engine.addImageStamp({
    page,
    rect: [50, 50, 150, 100],
    image: image.asPNG(),
    kind: "signature",
  });
  engine.addAnnotation({ kind: "rectangle", page, rect: [50, 200, 90, 240], color, width: 2 });
  engine.addAnnotation({ kind: "note", page, at: [20, 20], text: "Check this", color });
  engine.addAnnotation({
    kind: "text",
    page,
    rect: [50, 300, 300, 330],
    text: "Typed on top",
    color,
    size: 12,
  });
}

function markedUp(): PdfEngine {
  const engine = open(createBlankPdf(3));
  markUp(engine, 1);
  return engine;
}

const kinds = (engine: PdfEngine, page: number) => engine.listAnnotations(page).map((a) => a.label);

/** A form with one text field called `name`, filled in. */
function smallForm(name: string, value: string): PdfEngine {
  const engine = open(createBlankPdf(1));
  engine.addField({ page: 0, kind: "text", rect: [50, 50, 250, 80], name });
  const [field] = engine.listFields(0);
  engine.setFieldValue(0, field?.id as number, value);
  return engine;
}
const values = (engine: PdfEngine, page: number) =>
  engine.listFields(page).map((f) => [f.name, f.value]);

describe("annotations", () => {
  it("come along when pages are extracted or split, with their looks and text", () => {
    const engine = markedUp();
    const before = kinds(engine, 1);
    expect(before).toHaveLength(4);
    for (const bytes of [engine.extractPages([1]), engine.splitPages([[0], [1]])[1]]) {
      const copy = open(bytes as Uint8Array);
      expect(kinds(copy, 0)).toEqual(before);
      expect(copy.listAnnotations(0).map((a) => a.rect)).toEqual(
        engine.listAnnotations(1).map((a) => a.rect),
      );
      expect(copy.renderPage(0, 1).pixels).toEqual(engine.renderPage(1, 1).pixels);
    }
  });

  it("come along when a file is merged, and can be undone, redone and edited", () => {
    const other = markedUp().save();
    const engine = open(createBlankPdf(1));
    engine.insertPdfs(1, [{ bytes: other }]);
    expect(kinds(engine, 2)).toHaveLength(4);
    engine.undo();
    expect(engine.pageCount).toBe(1);
    engine.redo();
    const reopened = open(engine.save());
    expect(kinds(reopened, 2)).toHaveLength(4);
    const [first] = reopened.listAnnotations(2);
    reopened.deleteAnnotation(2, first?.id as number);
    expect(kinds(reopened, 2)).toHaveLength(3);
  });

  it("belong to the copied page, and a note keeps its pop-up", () => {
    inspect(markedUp().extractPages([1, 1]), (pdf) => {
      for (const i of [0, 1]) {
        const page = pdf.findPage(i);
        const annots = page.get("Annots");
        expect(annots.length).toBeGreaterThanOrEqual(4);
        for (let k = 0; k < annots.length; k++) {
          const annot = annots.get(k);
          expect(annot.get("P").asIndirect()).toBe(page.asIndirect());
          const popup = annot.get("Popup");
          if (!popup.isNull()) {
            expect(popup.get("Parent").asIndirect()).toBe(annot.asIndirect());
          }
        }
      }
      // Two copies of one page don't share their annotations.
      const id = (i: number) => pdf.findPage(i).get("Annots").get(0).asIndirect();
      expect(id(0)).not.toBe(id(1));
    });
  });
});

describe("links and bookmarks", () => {
  it("keep going to the right page, and those to pages left behind are dropped", () => {
    const engine = open(linkedPdf());
    inspect(engine.extractPages([1, 0]), (pdf) => {
      // Page 2 came first: its link to page 3 is gone. Page 1's link to page 2 still works.
      expect(links(pdf, 0)).toEqual(["https://example.com/1", "page 0"]);
      expect(links(pdf, 1)).toEqual(["https://example.com/0", "page 0", "page 0"]);
      expect(bookmarks(pdf)).toEqual(["One > 1", "  One and a bit > 0", "Two > 0"]);
      expect(root(pdf).get("Outlines").get("Count").asNumber()).toBe(2);
      expect(countObjects(pdf, "Page")).toBe(2);
    });
  });

  it("don't bring the rest of the file along", () => {
    inspect(open(linkedPdf()).extractPages([2]), (pdf) => {
      expect(links(pdf, 0)).toEqual(["https://example.com/2"]);
      expect(bookmarks(pdf)).toEqual(["Three > 0"]);
      expect(countObjects(pdf, "Page")).toBe(1);
    });
  });

  it("are added after the document's own bookmarks, and undone with the pages", () => {
    const engine = open(linkedPdf());
    const own = ["One > 0", "  One and a bit > 1", "Two > 1", "Three > 2"];
    engine.insertPdfs(3, [{ bytes: linkedPdf(), pages: [1] }]);
    const merged = [...own, "One > -1", "  One and a bit > 3", "Two > 3"];
    inspect(engine.save(), (pdf) => expect(bookmarks(pdf)).toEqual(merged));
    engine.undo();
    inspect(engine.save(), (pdf) => {
      expect(bookmarks(pdf)).toEqual(own);
      expect(root(pdf).get("Outlines").get("Count").asNumber()).toBe(3);
    });
    engine.redo();
    inspect(engine.save(), (pdf) => expect(bookmarks(pdf)).toEqual(merged));
  });
});

describe("form fields", () => {
  it("keep their answers when pages are extracted, and can still be filled in", () => {
    const engine = open(read(FORM));
    const field = engine.listFields(0).find((f) => f.kind === "text" && !f.readOnly);
    engine.setFieldValue(0, field?.id as number, "Ada Lovelace");
    const copy = open(engine.extractPages([0]));
    expect(values(copy, 0)).toEqual(values(engine, 0));
    const again = copy.listFields(0).find((f) => f.name === field?.name);
    expect(again?.value).toBe("Ada Lovelace");
    copy.setFieldValue(0, again?.id as number, "Grace Hopper");
    expect(values(open(copy.save()), 0)).toContainEqual([field?.name, "Grace Hopper"]);
  });

  it("keep radio buttons together", () => {
    const engine = open(read(FORM));
    const radios = (e: PdfEngine) => e.listFields(0).filter((f) => f.kind === "radio");
    const copy = open(engine.extractPages([0]));
    expect(radios(copy).length).toBeGreaterThan(1);
    const off = radios(copy).find((f) => !f.checked);
    copy.setFieldValue(0, off?.id as number, true);
    const group = radios(copy).filter((f) => f.name === off?.name);
    expect(group.filter((f) => f.checked)).toHaveLength(1);
  });

  it("with the same name in two files keep their own answers", () => {
    const engine = smallForm("name", "First");
    engine.insertPdfs(1, [
      { bytes: smallForm("name", "Second").save() },
      { bytes: smallForm("name", "Third").save() },
    ]);
    const all = (e: PdfEngine) => [0, 1, 2].flatMap((p) => values(e, p));
    const expected = [
      ["name", "First"],
      ["name_2", "Second"],
      ["name_3", "Third"],
    ];
    expect(all(engine)).toEqual(expected);
    const saved = open(engine.save());
    expect(all(saved)).toEqual(expected);
    expect(saved.info().form.fields).toBe(3);
  });

  it("go when the merge is undone, also in a file that had no form, and come back", () => {
    const engine = open(createBlankPdf(1));
    engine.insertPdfs(0, [{ bytes: smallForm("name", "Ada").save() }]);
    expect(engine.info().form.fields).toBe(1);
    engine.undo();
    expect(engine.info().form.fields).toBe(0);
    inspect(engine.save(), (pdf) => expect(root(pdf).get("AcroForm").isNull()).toBe(true));
    engine.redo();
    expect(values(open(engine.save()), 0)).toEqual([["name", "Ada"]]);
  });

  it("undo in order with fields added before the merge", () => {
    const engine = smallForm("own", "Mine");
    engine.insertPdfs(1, [{ bytes: smallForm("name", "Ada").save() }]);
    engine.undo(); // the merge
    expect(values(engine, 0)).toEqual([["own", "Mine"]]);
    engine.undo(); // the answer
    engine.undo(); // the field
    expect(engine.info().form.fields).toBe(0);
    for (let i = 0; i < 3; i++) {
      engine.redo();
    }
    expect(values(engine, 0)).toEqual([["own", "Mine"]]);
    expect(values(engine, 1)).toEqual([["name", "Ada"]]);
  });

  it("keep their font when the document uses its name for another", () => {
    const withFont = (name: string, base: string) => {
      const bytes = smallForm(name, "Ada").save();
      return inspect(bytes, (pdf) => {
        const form = root(pdf).get("AcroForm");
        const font = pdf.newDictionary();
        font.put("Type", pdf.newName("Font"));
        font.put("Subtype", pdf.newName("Type1"));
        font.put("BaseFont", pdf.newName(base));
        form.get("DR").get("Font").put("F1", pdf.addObject(font));
        form.get("Fields").get(0).put("DA", pdf.newString("0 g /F1 12 Tf"));
        return pdf.saveToBuffer("").asUint8Array().slice();
      });
    };
    const engine = open(withFont("a", "Helvetica"));
    engine.insertPdfs(1, [{ bytes: withFont("b", "Courier") }]);
    inspect(engine.save(), (pdf) => {
      const form = root(pdf).get("AcroForm");
      const fonts = form.get("DR").get("Font");
      expect(fonts.get("F1").get("BaseFont").asName()).toBe("Helvetica");
      expect(fonts.get("F1_2").get("BaseFont").asName()).toBe("Courier");
      expect(form.get("Fields").get(0).get("DA").asString()).toBe("0 g /F1 12 Tf");
      expect(form.get("Fields").get(1).get("DA").asString()).toBe("0 g /F1_2 12 Tf");
    });
  });
});

describe("digital signatures", () => {
  it("are left out of a copy, which could only look signed", () => {
    const engine = open(read("generated/signed-by-pdfoctopus.pdf"));
    expect(engine.listFields(0).some((f) => f.kind === "signature")).toBe(true);
    const merged = open(createBlankPdf(1));
    const result = merged.insertPdfs(1, [{ bytes: read("generated/signed-by-pdfoctopus.pdf") }]);
    expect(result.signaturesLeftOut).toBe(1);
    const copy = open(engine.extractPages([0]));
    expect(copy.listFields(0).filter((f) => f.kind === "signature")).toEqual([]);
    inspect(copy.save(), (pdf) => expect(countObjects(pdf, "Sig")).toBe(0));
  });

  it("leaves an empty signature field ready to sign", () => {
    const engine = open(createBlankPdf(1));
    engine.addField({ page: 0, kind: "signature", rect: [50, 50, 250, 100], name: "sign here" });
    const copy = open(engine.extractPages([0]));
    expect(copy.listFields(0).map((f) => [f.name, f.kind])).toEqual([["sign here", "signature"]]);
  });
});

describe("PDF to Word", () => {
  it("includes text boxes, a signature and a form's answers", async () => {
    const engine = open(read("generated/contract-chromium.pdf"));
    markUp(engine, 0);
    engine.addField({ page: 0, kind: "text", rect: [50, 400, 250, 430], name: "name" });
    engine.setFieldValue(0, engine.listFields(0)[0]?.id as number, "Ada Lovelace");
    const writer = new WordWriter(engine.pagesForConversion([0]), "docx", engine.readingTools);
    writer.writePage();
    const parts = readZip(await writer.finish());
    writer.destroy();
    const main = parts.find((p) => p.name === "word/document.xml");
    const text = new TextDecoder()
      .decode(await inflatePart(main as NonNullable<typeof main>))
      .replace(/<[^>]+>/g, "");
    expect(text).toContain("Typed on top");
    expect(text).toContain("Ada Lovelace");
    expect(parts.some((p) => p.name.startsWith("word/media/"))).toBe(true);
  });
});

describe("large and awkward files", () => {
  it("copies one page of a long form without the others", () => {
    const engine = open(read("public-domain/opm-form-sf86.pdf"));
    const bytes = engine.extractPages([5]);
    inspect(bytes, (pdf) => expect(countObjects(pdf, "Page")).toBe(1));
    expect(open(bytes).listFields(0).length).toBe(engine.listFields(5).length);
  });

  it("survives fields and annotations that point at themselves", () => {
    const pdf = new mupdf.PDFDocument();
    pdf.insertPage(-1, pdf.addPage([0, 0, 300, 400], 0, pdf.newDictionary(), ""));
    const loop = pdf.addObject(pdf.newDictionary());
    loop.put("Subtype", pdf.newName("Widget"));
    loop.put("FT", pdf.newName("Tx"));
    const rect = pdf.newArray();
    for (const n of [10, 10, 60, 30]) {
      rect.push(n);
    }
    loop.put("Rect", rect);
    loop.put("Parent", loop);
    loop.put("IRT", loop);
    const annots = pdf.newArray();
    annots.push(loop);
    annots.push(loop);
    annots.push(pdf.newNull());
    pdf.findPage(0).put("Annots", annots);
    const bytes = pdf.saveToBuffer("").asUint8Array().slice();
    pdf.destroy();
    expect(() => open(createBlankPdf(1)).insertPdfs(1, [{ bytes }])).not.toThrow();
  });
});
