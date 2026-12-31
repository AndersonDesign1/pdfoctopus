// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Regression tests for what the weekly fuzz runs of December 2026 found (issue 98). Each
// builds the smallest file that shows the problem. Without its fix, most of them don't fail
// politely: they crash MuPDF or never return.

import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import { MAX_TILE_OVERLAP, namesUsed } from "./drawingDepth";
import { createBlankPdf, PdfEngine } from "./engine";
import { errorCode } from "./errors";
import { expand } from "./fuzz/corpus";
import { craftedPdfs } from "./fuzz/crafted";
import type { RawObject } from "./fuzz/rawPdf";
import { rawPdf, stream } from "./fuzz/rawPdf";
import { LINKED_TOO_DEEPLY, linkedTooDeeply, MAX_LINK_DEPTH } from "./linkDepth";

const CATALOG = "<</Type /Catalog /Pages 2 0 R>>";
const PAGES = "<</Type /Pages /Kids [3 0 R] /Count 1>>";
const page = (rest: string) =>
  `<</Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R ${rest}>>`;

function crafted(name: string): Uint8Array {
  const file = craftedPdfs().find((c) => c.name === name);
  if (!file) {
    throw new Error(`No hand-made file called ${name}`);
  }
  return file.bytes;
}

function openRaw(bytes: Uint8Array): mupdf.PDFDocument {
  const pdf = mupdf.Document.openDocument(bytes, "application/pdf").asPDF();
  if (!pdf) {
    throw new Error("Not a PDF");
  }
  return pdf;
}

/** The engine still opens, renders and saves a good file. */
function stillWorks(engine: PdfEngine) {
  engine.open(createBlankPdf(1, 200, 100));
  expect(engine.renderPage(0, 0.5).width).toBe(100);
  expect(engine.save().length).toBeGreaterThan(0);
  engine.close();
}

describe("resources MuPDF finds further out", () => {
  const tile = "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10]";
  const pattern = (resources: string) =>
    stream(
      `${tile} /XStep 10 /YStep 10 /Resources <<${resources}>>`,
      "/Pattern cs /P scn 0 0 9 9 re f",
    );

  // MuPDF looks for a name missing from a pattern's own resources in those of what draws it,
  // where it finds the pattern itself. Variants 583 and 2627.
  it.each(["", "/Pattern <<>>", "/Pattern <</P null>>"])(
    "refuses a pattern that gets itself from its parent (own resources: %j)",
    (own) => {
      const engine = new PdfEngine();
      engine.open(
        rawPdf([
          CATALOG,
          PAGES,
          page("/Resources <</Pattern <</P 5 0 R>>>>"),
          stream("", "/Pattern cs /P scn 0 0 100 100 re f"),
          pattern("/Pattern <</P 6 0 R>>"),
          pattern(own),
        ]),
      );
      expect(() => engine.renderPage(0, 0.5)).toThrow(/contains itself/);
      engine.close();
      stillWorks(engine);
    },
  );

  // Seed 424242, variant 231: the damaged data read as nothing, so nothing seemed used.
  it("refuses a pattern that fills with itself in damaged data", () => {
    const engine = new PdfEngine();
    engine.open(
      rawPdf([
        CATALOG,
        PAGES,
        page("/Resources <</Pattern <</P 5 0 R>>>>"),
        stream("", "/Pattern cs /P scn 0 0 100 100 re f"),
        stream(
          `${tile} /XStep 10 /YStep 10 /Resources <</Pattern <</P 5 0 R>>>> /Filter /RunLengthDecode`,
          "/Pattern cs /P scn 0 0 10 10 re f",
        ),
      ]),
    );
    expect(() => engine.renderPage(0, 0.5)).toThrow(/contains itself/);
    engine.close();
    stillWorks(engine);
  });

  it("refuses 40 nested forms that all come from the page's resources", () => {
    const names = Array.from({ length: 40 }, (_, i) => `/X${i} ${i + 5} 0 R`).join(" ");
    const forms: RawObject[] = Array.from({ length: 40 }, (_, i) =>
      stream(
        "/Type /XObject /Subtype /Form /BBox [0 0 10 10] /Resources <<>>",
        i < 39 ? `/X${i + 1} Do` : "0 0 5 5 re f",
      ),
    );
    const engine = new PdfEngine();
    engine.open(
      rawPdf([
        CATALOG,
        PAGES,
        page(`/Resources <</XObject <<${names}>>>>`),
        stream("", "/X0 Do"),
        ...forms,
      ]),
    );
    expect(() => engine.renderPage(0, 0.5)).toThrow(/nested too deeply/);
    engine.close();
    stillWorks(engine);
  });

  it("shows a form whose font or tag has the same name as the form", () => {
    // Only names used to draw a form count as forms when they're looked for further out.
    const engine = new PdfEngine();
    engine.open(
      rawPdf([
        CATALOG,
        PAGES,
        page("/Resources <</XObject <</F1 5 0 R>> /Pattern <</P 7 0 R>>>>"),
        stream("", "/F1 Do /Pattern cs /P scn 0 0 100 100 re f"),
        stream(
          "/Type /XObject /Subtype /Form /BBox [0 0 90 90] /Resources <</Font <</F1 6 0 R>>>>",
          "/P <</MCID 0>> BDC BT /F1 12 Tf (Hi) Tj ET EMC",
        ),
        "<</Type /Font /Subtype /Type1 /BaseFont /Helvetica>>",
        stream(`${tile} /XStep 10 /YStep 10 /Resources <<>>`, "/P BMC 0 0 5 5 re f EMC"),
      ]),
    );
    expect(engine.renderPage(0, 1).width).toBe(100);
    engine.close();
  });

  it("tells what a name is used as, and says any when it isn't clear", () => {
    const uses = (text: string) => Object.fromEntries(namesUsed(new TextEncoder().encode(text)));
    expect(uses("/A Do /B 1 0 0 scn /C gs /D 12 Tf /E /F BDC /G <</MCID 1>> BDC")).toEqual({
      A: 1,
      B: 2,
      C: 4,
      D: 8,
      E: 0,
      F: 0,
      G: 0,
      MCID: 0,
    });
    expect(uses("/A (Tf) Do")).toEqual({ A: 15 });
    expect(uses("/A 1scn")).toEqual({ A: 15 });
    expect(uses("/A")).toEqual({ A: 15 });
    expect(uses("/A sh /A Do")).toEqual({ A: 1 });
  });
});

describe("tiling patterns", () => {
  const tiled = (bbox: string, step: string) =>
    rawPdf([
      CATALOG,
      PAGES,
      page("/Resources <</Pattern <</P 5 0 R>>>>"),
      stream("", "/Pattern cs /P scn 0 0 100 100 re f"),
      stream(
        `/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [${bbox}] /XStep ${step} /YStep ${step}`,
        "0 0 1 1 re f",
      ),
    ]);

  // Variant 1142: MuPDF paints every copy, and this has more than it can ever get through.
  it("refuses one whose copies overlap without end", () => {
    const engine = new PdfEngine();
    engine.open(tiled("99999999999999999999 --5 -1e30 1", "1e-9"));
    expect(() => engine.renderPage(0, 0.1)).toThrow(/repeats too many times/);
    engine.open(tiled(`0 0 ${MAX_TILE_OVERLAP} 2`, "1"));
    expect(() => engine.renderPage(0, 0.1)).toThrow(/repeats too many times/);
    engine.close();
    stillWorks(engine);
  });

  it.each([
    ["10 points apart", "0 0 10 10", "10"],
    ["overlapping", "0 0 100 100", "10"],
    ["negative steps", "0 0 10 10", "-10"],
    ["no step", "0 0 20 20", "0"],
    ["a huge box repeating as far apart", "0 0 1000000 1000000", "1000000"],
  ])("still shows ordinary ones: %s", (_what, bbox, step) => {
    const engine = new PdfEngine();
    engine.open(tiled(bbox, step));
    expect(engine.renderPage(0, 0.5).width).toBe(50);
    engine.close();
  });
});

describe("a label tree that comes back", () => {
  // Variant 1968: saving made MuPDF repair the file, which brought back the label tree that
  // had been simplified, and undoing then never returned.
  it("can still undo and redo", () => {
    const engine = new PdfEngine();
    engine.open(crafted("page-labels-shared"));
    const root = (engine as unknown as { doc: mupdf.PDFDocument }).doc.getTrailer().get("Root");
    const original = root.get("PageLabels");
    engine.insertBlankPages(1, 1);
    root.put("PageLabels", original);
    engine.undo();
    expect(engine.pageCount).toBe(1);
    root.put("PageLabels", original);
    engine.redo();
    expect(engine.pageCount).toBe(2);
    engine.close();
    stillWorks(engine);
  });
});

describe("a structure tree MuPDF can't repair", () => {
  /** A tagged page with an element that has no parent, and `entry` in its parent tree. */
  const tagged = (entry: string, more: RawObject[] = []) =>
    rawPdf([
      "<</Type /Catalog /Pages 2 0 R /StructTreeRoot 6 0 R /MarkInfo <</Marked true>>>>",
      PAGES,
      page("/StructParents 0 /Resources <</Font <</F1 5 0 R>>>>"),
      stream(
        "",
        "BT /F1 12 Tf 10 10 Td /P <</MCID 0>> BDC (a) Tj EMC /P <</MCID 1>> BDC (b) Tj EMC ET",
      ),
      "<</Type /Font /Subtype /Type1 /BaseFont /Helvetica>>",
      "<</Type /StructTreeRoot /K [7 0 R 8 0 R] /ParentTree 9 0 R>>",
      "<</Type /StructElem /S /P /P 6 0 R /K 0 /Pg 3 0 R>>",
      "<</Type /StructElem /S /P /K 1 /Pg 3 0 R>>",
      `<</Nums [0 [7 0 R 8 0 R ${entry}]]>>`,
      ...more,
    ]);

  // Variants 528 and 2256: when the repair failed, MuPDF freed the same memory twice, and
  // crashed later (packages/mupdf/patches/structure-tree.patch). "null" is a sound file.
  it.each(["99 0 R", "5", "[7 0 R]", "null"])("doesn't damage the engine (entry %s)", (entry) => {
    const engine = new PdfEngine();
    for (let i = 0; i < 20; i++) {
      engine.open(tagged(entry));
      engine.renderPage(0, 0.1);
      expect(engine.listTextLines(0).lines.map((l) => l.text)).toEqual(["ab"]);
      expect(engine.save({ incremental: false }).length).toBeGreaterThan(0);
      engine.close();
    }
    stillWorks(engine);
  });

  // Elements that are each other's parents: the repair followed them for ever.
  it("doesn't loop on parents that lead back to each other", () => {
    const engine = new PdfEngine();
    engine.open(
      tagged("10 0 R", [
        "<</Type /StructElem /S /P /P 11 0 R>>",
        "<</Type /StructElem /S /P /P 10 0 R>>",
      ]),
    );
    expect(engine.renderPage(0, 0.1).width).toBe(10);
    expect(engine.listTextLines(0).lines.map((l) => l.text)).toEqual(["ab"]);
    engine.close();
    stillWorks(engine);
  });
});

describe("objects linked in a long chain", () => {
  /** `count` objects, each referring to the next, and the last back to the first. */
  const chain = (count: number) =>
    rawPdf([
      "<</Type /Catalog /Pages 2 0 R /Chain 4 0 R>>",
      PAGES,
      "<</Type /Page /Parent 2 0 R /MediaBox [0 0 100 100]>>",
      ...Array.from(
        { length: count },
        (_, i) => `<</N ${i} /Next ${i + 1 < count ? i + 5 : 4} 0 R>>`,
      ),
    ]);

  // Variant 1478: following 20,000 of them overflowed the stack, inside MuPDF.
  it("refuses to rewrite the file, which stays open", () => {
    const engine = new PdfEngine();
    engine.open(chain(20_000));
    engine.rotatePages([0], 90);
    expect(() => engine.save({ incremental: false })).toThrow(LINKED_TOO_DEEPLY);
    expect(() => engine.compressedCopy("balanced")).toThrow(LINKED_TOO_DEEPLY);
    expect(engine.save().length).toBeGreaterThan(0);
    expect(engine.renderPage(0, 1).width).toBe(100);
    engine.close();
    stillWorks(engine);
  });

  // Few objects, but each reference is inside 60 arrays, which MuPDF follows one by one too.
  it("refuses a chain of fewer objects with deep contents", () => {
    const deep = (n: number) => `<</Next ${"[".repeat(60)}${n} 0 R${"]".repeat(60)}>>`;
    const engine = new PdfEngine();
    engine.open(
      rawPdf([
        "<</Type /Catalog /Pages 2 0 R /Chain 4 0 R>>",
        PAGES,
        "<</Type /Page /Parent 2 0 R /MediaBox [0 0 100 100]>>",
        ...Array.from({ length: 900 }, (_, i) => deep(i < 899 ? i + 5 : 4)),
      ]),
    );
    expect(() => engine.save({ incremental: false })).toThrow(LINKED_TOO_DEEPLY);
    expect(engine.renderPage(0, 1).width).toBe(100);
    engine.close();
    stillWorks(engine);
  });

  it("rewrites one with 5,000", () => {
    const engine = new PdfEngine();
    engine.open(chain(5000));
    expect(engine.save({ incremental: false }).length).toBeGreaterThan(0);
    engine.close();
  });

  it("measures the chain, not the number of objects", () => {
    const wide = openRaw(
      rawPdf([
        "<</Type /Catalog /Pages 2 0 R /Wide 4 0 R>>",
        PAGES,
        "<</Type /Page /Parent 2 0 R /MediaBox [0 0 100 100]>>",
        `[${Array.from({ length: 20_000 }, (_, i) => `${i + 5} 0 R`).join(" ")}]`,
        ...Array.from({ length: 20_000 }, (_, i) => `<</N ${i} /Parent 4 0 R>>`),
      ]),
    );
    expect(linkedTooDeeply(wide)).toBe(false);
    wide.destroy();
    const long = openRaw(chain(MAX_LINK_DEPTH / 2 + 10));
    expect(linkedTooDeeply(long)).toBe(true);
    long.destroy();
  });

  it("counts a stack overflow as a crash of the engine", () => {
    expect(errorCode(new RangeError("Maximum call stack size exceeded"))).toBe("engine-crashed");
    expect(errorCode(new RangeError("Invalid array length"))).toBe("unknown");
  });
});

describe("the fuzzer itself", () => {
  // Variants 1920, 164 and 389: decompressing a file the app refuses to open damaged the
  // memory of the engine being tested.
  it.each(["objects-nested-200-dicts", "objects-nested-200-arrays"])(
    "doesn't give MuPDF %s",
    (name) => {
      expect(expand({ name: `test:${name}`, bytes: crafted(name) })).toBeNull();
    },
  );

  it("still decompresses other files", () => {
    expect(expand({ name: "test:blank", bytes: createBlankPdf(1) })).not.toBeNull();
  });
});
