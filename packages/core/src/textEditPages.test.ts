// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Editing a line of text (textEdit.ts) on small made-up pages: each kind of text that is refused,
// and the operators that are rewritten.

import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import { contentBytes, edit, lineWith, open } from "./textEditTesting";
import { uprightRectangle } from "./textGeometry";
import type { TextLineInfo } from "./textMatch";
import { contentLines } from "./textPage";

interface PageSpec {
  content: string | string[];
  rotate?: 0 | 90 | 180 | 270;
}

/** A 400 × 400 page with Helvetica (F1), a Type 3 font (F3) and a form XObject with text (X1). */
function makePdf({ content, rotate = 0 }: PageSpec): Uint8Array {
  const pdf = new mupdf.PDFDocument();
  try {
    const helv = pdf.newDictionary();
    helv.put("Type", pdf.newName("Font"));
    helv.put("Subtype", pdf.newName("Type1"));
    helv.put("BaseFont", pdf.newName("Helvetica"));
    helv.put("Encoding", pdf.newName("WinAnsiEncoding"));
    const fonts = pdf.newDictionary();
    fonts.put("F1", pdf.addObject(helv));

    // F2: a simple font that only has a space and the letters A to H (not embedded).
    const small = pdf.newDictionary();
    small.put("Type", pdf.newName("Font"));
    small.put("Subtype", pdf.newName("TrueType"));
    small.put("BaseFont", pdf.newName("SmallTestFont"));
    small.put("FirstChar", 32);
    small.put("LastChar", 72);
    const smallWidths = pdf.newArray();
    for (let code = 32; code <= 72; code++) {
      smallWidths.push(code === 32 ? 250 : 600);
    }
    small.put("Widths", smallWidths);
    const smallEncoding = pdf.newDictionary();
    const smallDiff = pdf.newArray();
    smallDiff.push(32);
    smallDiff.push(pdf.newName("space"));
    smallDiff.push(65);
    for (const name of ["A", "B", "C", "D", "E", "F", "G", "H"]) {
      smallDiff.push(pdf.newName(name));
    }
    smallEncoding.put("Differences", smallDiff);
    small.put("Encoding", smallEncoding);
    fonts.put("F2", pdf.addObject(small));

    const glyph = pdf.addStream("1000 0 0 0 750 750 d1 0 0 750 750 re f", pdf.newDictionary());
    const procs = pdf.newDictionary();
    procs.put("a", glyph);
    const t3 = pdf.newDictionary();
    t3.put("Type", pdf.newName("Font"));
    t3.put("Subtype", pdf.newName("Type3"));
    const bbox = pdf.newArray();
    for (const v of [0, 0, 750, 750]) {
      bbox.push(v);
    }
    t3.put("FontBBox", bbox);
    const fm = pdf.newArray();
    for (const v of [0.001, 0, 0, 0.001, 0, 0]) {
      fm.push(v);
    }
    t3.put("FontMatrix", fm);
    t3.put("CharProcs", procs);
    const enc = pdf.newDictionary();
    const diff = pdf.newArray();
    diff.push(97);
    diff.push(pdf.newName("a"));
    enc.put("Differences", diff);
    t3.put("Encoding", enc);
    t3.put("FirstChar", 97);
    t3.put("LastChar", 97);
    const widths = pdf.newArray();
    widths.push(1000);
    t3.put("Widths", widths);
    const tu = pdf.addStream(
      "/CIDInit /ProcSet findresource begin 12 dict begin begincmap 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <61> <0061> endbfchar endcmap CMapName currentdict /CMap defineresource pop end end",
      pdf.newDictionary(),
    );
    t3.put("ToUnicode", tu);
    fonts.put("F3", pdf.addObject(t3));

    const formResources = pdf.newDictionary();
    formResources.put("Font", fonts);
    const formDict = pdf.newDictionary();
    formDict.put("Type", pdf.newName("XObject"));
    formDict.put("Subtype", pdf.newName("Form"));
    const fbox = pdf.newArray();
    for (const v of [0, 0, 400, 400]) {
      fbox.push(v);
    }
    formDict.put("BBox", fbox);
    formDict.put("Resources", formResources);
    const form = pdf.addStream("BT /F1 12 Tf 40 40 Td (Inside a form) Tj ET", formDict);
    const xobjects = pdf.newDictionary();
    xobjects.put("X1", form);

    const resources = pdf.newDictionary();
    resources.put("Font", fonts);
    resources.put("XObject", xobjects);
    const parts = Array.isArray(content) ? content : [content];
    const page = pdf.addPage([0, 0, 400, 400], rotate, resources, parts[0] as string);
    if (parts.length > 1) {
      const array = pdf.newArray();
      for (const part of parts) {
        array.push(pdf.addStream(part, pdf.newDictionary()));
      }
      page.put("Contents", array);
    }
    pdf.insertPage(-1, page);
    return pdf.saveToBuffer("").asUint8Array().slice();
  } finally {
    pdf.destroy();
  }
}

/** Why a line (found by how it starts: MuPDF leaves out clipped letters) can't be edited. */
function reasonFor(spec: PageSpec, start: string): string | null {
  const engine = open(makePdf(spec));
  const line = engine.listTextLines(0).lines.find((l) => l.text.startsWith(start));
  if (!line) {
    throw new Error(`No line starting "${start}"`);
  }
  return line.reason;
}

function expectSameRect(a: readonly number[] | undefined, b: readonly number[] | undefined) {
  expect(a).toHaveLength(4);
  for (let i = 0; i < 4; i++) {
    expect(a?.[i]).toBeCloseTo(b?.[i] as number, 3);
  }
}

describe("what can't be edited, and why", () => {
  it("refuses invisible, clipping, slanted, clipped, Type 3 and form XObject text", () => {
    expect(
      reasonFor({ content: "BT /F1 12 Tf 3 Tr 50 300 Td (Hidden words) Tj ET" }, "Hidden words"),
    ).toMatch(/invisible/);
    expect(
      reasonFor(
        { content: "BT /F1 12 Tf 7 Tr 50 300 Td (Clip words) Tj ET 0 0 400 400 re f" },
        "Clip words",
      ),
    ).toMatch(/clipping/);
    expect(
      reasonFor(
        { content: "BT /F1 12 Tf 1 0 0.4 1 50 300 Tm (Slanted words) Tj ET" },
        "Slanted words",
      ),
    ).toMatch(/slanted/);
    expect(
      reasonFor(
        { content: "BT /F1 12 Tf -1 0 0 1 300 300 Tm (Mirrored words) Tj ET" },
        "Mirrored words",
      ),
    ).toMatch(/mirrored/);
    expect(
      reasonFor(
        { content: "q 50 295 30 20 re W n BT /F1 12 Tf 50 300 Td (Clipped words) Tj ET Q" },
        "Cli",
      ),
    ).toMatch(/clipped/);
    expect(reasonFor({ content: "BT /F3 12 Tf 50 300 Td (aaa) Tj ET" }, "aaa")).toMatch(/Type 3/);
    expect(reasonFor({ content: "/X1 Do" }, "Inside a form")).toMatch(/form XObject/);
  });

  it("refuses text whose operator is split across content streams", () => {
    const spec = { content: ["BT /F1 12 Tf 50 300 Td (Split show)", "Tj ET"] };
    expect(reasonFor(spec, "Split show")).toMatch(/couldn't be/);
  });

  it("lists nothing editable on a page whose content can't be read, without throwing", () => {
    const engine = open(
      makePdf({ content: "BT /F1 12 Tf 50 300 Td (Fine) Tj ET 1 0 0 1 0 0 cm cm" }),
    );
    const { lines } = engine.listTextLines(0);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((l) => !l.editable && /couldn't be read/.test(l.reason ?? ""))).toBe(true);
  });

  it("allows text clipped by a box around it, and a page-wide clip", () => {
    const engine = open(
      makePdf({ content: "q 0 0 400 400 re W n BT /F1 12 Tf 50 300 Td (Inside the clip) Tj ET Q" }),
    );
    expect(lineWith(engine, "Inside the clip").editable).toBe(true);
  });
});

describe("clipping shapes", () => {
  it("knows an upright rectangle from other shapes", () => {
    const square: [number, number][] = [
      [0, 0],
      [10, 0],
      [10, 5],
      [0, 5],
    ];
    expect(uprightRectangle(square)).toBe(true);
    expect(uprightRectangle([...square, [0, 0]])).toBe(true);
    expect(uprightRectangle(square.slice(0, 3))).toBe(false);
    expect(
      uprightRectangle([
        [0, 0],
        [10, 2],
        [8, 12],
        [-2, 10],
      ]),
    ).toBe(false);
    expect(
      uprightRectangle([
        [0, 0],
        [10, 0],
        [0, 5],
        [10, 5],
      ]),
    ).toBe(false);
  });

  const triangle = (text: string) =>
    `q 0 0 m 400 0 l 400 400 l h W n BT /F1 12 Tf 250 100 Td (${text}) Tj ET Q`;
  const curve = (text: string) =>
    `q 200 0 m 400 0 400 200 400 200 c 400 400 200 400 200 400 c 0 400 0 200 0 200 c 0 0 200 0 200 0 c h W n BT /F1 12 Tf 150 200 Td (${text}) Tj ET Q`;

  it.each([
    ["a diagonal clip", triangle],
    ["a curved clip", curve],
  ])("under %s, allows the same length or shorter but refuses longer text", (_name, make) => {
    const engine = open(makePdf({ content: make("Clipped") }));
    const line = lineWith(engine, "Clipped");
    expect(line.editable).toBe(true);
    expect(() => engine.editTextLine(0, line.id, line.text, "Clipped and much longer")).toThrow(
      /can't be longer than the old/,
    );
    edit(engine, "Clipped", "Clips");
    expect(lineWith(engine, "Clips").editable).toBe(true);
  });

  it("lets text grow under an upright rectangle drawn with lines, as with re", () => {
    const engine = open(
      makePdf({
        content: "q 0 0 m 400 0 l 400 400 l 0 400 l h W n BT /F1 12 Tf 50 300 Td (Boxed) Tj ET Q",
      }),
    );
    edit(engine, "Boxed", "Boxed in, and longer");
    expect(lineWith(engine, "Boxed in, and longer").editable).toBe(true);
  });
});

describe("how lines are rewritten", () => {
  it("keeps later text in the same text object where it was", () => {
    const engine = open(
      makePdf({ content: "BT /F1 12 Tf 50 300 Td (Short) Tj [-15000] TJ (Far away) Tj ET" }),
    );
    const far = lineWith(engine, "Far away");
    edit(engine, "Short", "A good deal longer");
    expectSameRect(lineWith(engine, "Far away").rect, far.rect);
    expect(engine.listTextLines(0).lines.map((l) => l.text)).toContain("A good deal longer");
  });

  it("edits one cell of a table drawn by a single TJ", () => {
    const engine = open(
      makePdf({ content: "BT /F1 10 Tf 40 300 Td [(Alpha) -12000 (Beta) -12000 (Gamma)] TJ ET" }),
    );
    const alpha = lineWith(engine, "Alpha");
    const gamma = lineWith(engine, "Gamma");
    edit(engine, "Beta", "Betamax");
    expectSameRect(lineWith(engine, "Alpha").rect, alpha.rect);
    expectSameRect(lineWith(engine, "Gamma").rect, gamma.rect);
    expect(lineWith(engine, "Betamax").editable).toBe(true);
    const content = contentBytes(engine.save());
    expect(content).toContain("BT /F1 10 Tf 40 300 Td ");
    expect(content).not.toContain("(Beta)");
  });

  it("keeps the line moves of ' and \" operators", () => {
    const engine = open(
      makePdf({
        content: "BT /F1 12 Tf 16 TL 50 300 Td (One) Tj (Two) ' 2 0.5 (Three) \" (Four) ' ET",
      }),
    );
    const before = engine.listTextLines(0).lines;
    edit(engine, "Two", "Second");
    edit(engine, "Three", "3rd");
    const after = engine.listTextLines(0).lines;
    const four = (lines: TextLineInfo[]) => lines.find((l) => l.text === "Four")?.rect;
    expectSameRect(four(after), four(before));
    const second = after.find((l) => l.text === "Second");
    const two = before.find((l) => l.text === "Two");
    expect(second?.rect[0]).toBeCloseTo(two?.rect[0] as number, 3);
    expect(second?.rect[3]).toBeCloseTo(two?.rect[3] as number, 3);
  });

  it("drops actual-text marks that would still give the old words", () => {
    const engine = open(
      makePdf({
        content:
          "BT /F1 12 Tf 50 300 Td (Of) Tj /Span <</ActualText (fi)>> BDC (X) Tj EMC (ce) Tj ET",
      }),
    );
    expect(lineWith(engine, "Office").editable).toBe(true);
    edit(engine, "Office", "Studio");
    const lines = engine.listTextLines(0).lines.map((l) => l.text);
    expect(lines).toContain("Studio");
    expect(lines.join(" ")).not.toContain("fi");
    expect(contentBytes(engine.save())).not.toContain("ActualText");
  });

  it("rewrites only the content stream that has the line", () => {
    const original = makePdf({
      content: [
        "q BT /F1 12 Tf 50",
        "300 Td (First stream) Tj ET Q",
        "BT /F1 12 Tf 50 250 Td (Last stream) Tj ET",
      ],
    });
    const engine = open(original);
    edit(engine, "Last stream", "Final stream");
    const saved = engine.save();
    const read = (bytes: Uint8Array) => {
      const doc = mupdf.Document.openDocument(bytes, "application/pdf");
      const contents = (doc.asPDF() as mupdf.PDFDocument).findPage(0).get("Contents");
      const out = Array.from({ length: contents.length }, (_, i) => ({
        num: contents.get(i).asIndirect(),
        text: contents.get(i).readStream().asString(),
      }));
      doc.destroy();
      return out;
    };
    const [a, b, c] = read(saved);
    const [oa, ob, oc] = read(original);
    expect([a?.num, b?.num]).toEqual([oa?.num, ob?.num]);
    expect(c?.num).not.toBe(oc?.num);
    expect(c?.text).toContain("BT /F1 12 Tf 50 250 Td ");
    expect(lineWith(engine, "First stream").editable).toBe(true);
  });

  it("edits text on a rotated page and text turned on its side", () => {
    const rotated = open(
      makePdf({ content: "BT /F1 12 Tf 50 300 Td (On a turned page) Tj ET", rotate: 90 }),
    );
    const line = lineWith(rotated, "On a turned page");
    expect(line.editable).toBe(true);
    expect(line.rotation).toBe(90);
    edit(rotated, "On a turned page", "Still on a turned page");
    expect(rotated.listTextLines(0).lines.map((l) => l.text)).toContain("Still on a turned page");

    const sideways = open(
      makePdf({ content: "BT /F1 12 Tf 0 1 -1 0 200 50 Tm (Up the side) Tj ET" }),
    );
    expect(lineWith(sideways, "Up the side")).toMatchObject({ editable: true, rotation: 270 });
  });

  it("keeps the line's word spacing when a standard font stands in", () => {
    const engine = open(makePdf({ content: "BT /F2 12 Tf 4 Tw 50 300 Td (ABC DEF) Tj ET" }));
    const line = lineWith(engine, "ABC DEF");
    // "x" isn't in the font, so the whole line is written in Helvetica.
    const check = engine.checkTextEdit(0, line.id, line.text, "ABC Dex");
    expect(check.fallback).toBe("Helvetica");
    // Helvetica: A 667, B 667, C 722, space 278, D 722, e 556, x 500; plus 4 for the space.
    const helvetica = ((667 + 667 + 722 + 278 + 722 + 556 + 500) * 12) / 1000;
    expect(check.width).toBeCloseTo(helvetica + 4, 2);
    engine.editTextLine(0, line.id, line.text, "ABC Dex");
    const doc = mupdf.Document.openDocument(engine.save(), "application/pdf");
    try {
      const page = (doc.asPDF() as mupdf.PDFDocument).loadPage(0);
      const chars = contentLines(page).flatMap((l) => l.chars);
      page.destroy();
      const d = chars.find((c) => c.c === "D");
      // "ABC " is 28.008 pt in Helvetica at 12 pt, and the space gets the 4 pt of Tw.
      expect(d?.x).toBeCloseTo(50 + 28.008 + 4, 2);
    } finally {
      doc.destroy();
    }
  });

  it("writes word spacing and character spacing as the line had them", () => {
    const engine = open(
      makePdf({ content: "BT /F1 12 Tf 0.5 Tc 4 Tw 50 300 Td (Spaced out) Tj ET" }),
    );
    const before = lineWith(engine, "Spaced out");
    edit(engine, "Spaced out", "Spaced out");
    // No change, no step.
    expect(engine.history().canUndo).toBe(false);
    edit(engine, "Spaced out", "Spaced  out");
    const after = engine.listTextLines(0).lines.find((l) => l.text.startsWith("Spaced"));
    // Wider by one space (3.336 pt at 12 pt), plus 0.5 for Tc and 4 for Tw.
    expect((after?.rect[2] as number) - (before.rect[2] as number)).toBeCloseTo(3.336 + 0.5 + 4, 1);
  });
});
