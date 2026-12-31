// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Text edits on made-up pages with colour and size to them: coloured backgrounds, huge pages,
// and (below) lines whose glyphs are drawn in different colours.

import * as mupdf from "mupdf";
import { afterEach, describe, expect, it } from "vitest";
import { PdfEngine } from "./engine";

const opened: PdfEngine[] = [];
afterEach(() => {
  for (const engine of opened.splice(0)) {
    engine.close();
  }
});

/** A page of the given size with Helvetica as F1 and the given content. */
function makePdf(content: string, size = 400): Uint8Array {
  const pdf = new mupdf.PDFDocument();
  try {
    const helv = pdf.newDictionary();
    helv.put("Type", pdf.newName("Font"));
    helv.put("Subtype", pdf.newName("Type1"));
    helv.put("BaseFont", pdf.newName("Helvetica"));
    helv.put("Encoding", pdf.newName("WinAnsiEncoding"));
    const fonts = pdf.newDictionary();
    fonts.put("F1", helv);
    const resources = pdf.newDictionary();
    resources.put("Font", fonts);
    const page = pdf.addPage([0, 0, size, size], 0, resources, content);
    pdf.insertPage(-1, page);
    return pdf.saveToBuffer("").asUint8Array().slice();
  } finally {
    pdf.destroy();
  }
}

function open(bytes: Uint8Array): PdfEngine {
  const engine = new PdfEngine();
  opened.push(engine);
  engine.open(bytes);
  return engine;
}

describe("verifying edits of coloured text and big pages", () => {
  it("keeps an edit of red text on a black background", () => {
    // The darkest channel is 0 everywhere here (red on black); only the red channel shows ink.
    const engine = open(
      makePdf("0 g 0 0 400 400 re f 1 0 0 rg BT /F1 24 Tf 40 300 Td (Hello world) Tj ET"),
    );
    const line = engine.listTextLines(0).lines.find((l) => l.text === "Hello world");
    if (!line) {
      throw new Error("no line");
    }
    engine.editTextLine(0, line.id, line.text, "Hello there");
    expect(engine.listTextLines(0).lines.some((l) => l.text === "Hello there")).toBe(true);
  });

  it("edits a page far too big to draw at a pixel a point", () => {
    // 14400 pt square is 207 million pixels at scale 1 (over 600 MB, twice per edit).
    const engine = open(makePdf("0 g BT /F1 200 Tf 1000 7000 Td (Big page) Tj ET", 14_400));
    const line = engine.listTextLines(0).lines.find((l) => l.text === "Big page");
    if (!line) {
      throw new Error("no line");
    }
    engine.editTextLine(0, line.id, line.text, "Big pages");
    expect(engine.listTextLines(0).lines.some((l) => l.text === "Big pages")).toBe(true);
    engine.undo();
    expect(engine.listTextLines(0).lines.some((l) => l.text === "Big page")).toBe(true);
  }, 60_000);
});

/** Each pixel column of the page as black ink "k", grey ink "g" (about 0.8), or empty ".". */
function inkColumns(engine: PdfEngine): string {
  const { width, height, pixels } = engine.renderPage(0, 1);
  const n = pixels.length / (width * height);
  const darkest: number[] = [];
  for (let x = 0; x < width; x++) {
    let d = 255;
    for (let y = 0; y < height; y++) {
      d = Math.min(d, pixels[(y * width + x) * n] as number);
    }
    darkest.push(d);
  }
  // A black glyph's soft edges are grey too, so a grey column must not sit next to a black one.
  return darkest
    .map((d, x) => {
      if (d < 30) {
        return "k";
      }
      const near = (darkest[x - 1] ?? 255) < 30 || (darkest[x + 1] ?? 255) < 30;
      return d >= 185 && d <= 220 && !near ? "g" : ".";
    })
    .join("");
}
const count = (s: string, c: string) => [...s].filter((x) => x === c).length;

describe("a line drawn in two colours", () => {
  const page = "BT /F1 24 Tf 40 300 Td 0 g (Hello ) Tj 0.8 g (World) Tj ET";
  function edit(to: string) {
    const engine = open(makePdf(page));
    const before = inkColumns(engine);
    const line = engine.listTextLines(0).lines.find((l) => l.text === "Hello World");
    if (!line) {
      throw new Error("no line");
    }
    engine.editTextLine(0, line.id, line.text, to);
    // A shorter black part leaves a gap before the grey part, which MuPDF may list apart.
    const read = engine
      .listTextLines(0)
      .lines.map((l) => l.text)
      .join("")
      .replace(/\s/g, "");
    expect(read).toBe(to.replace(/\s/g, ""));
    return { before, after: inkColumns(engine), engine };
  }
  // Black columns, then grey ones, never a black one after a grey one.
  const ordered = (s: string) => !/g.*k/.test(s.replace(/\./g, ""));

  it("keeps the grey part grey when the black part grows", () => {
    const { before, after } = edit("Howdy there World");
    expect(ordered(after)).toBe(true);
    expect(Math.abs(count(after, "g") - count(before, "g"))).toBeLessThanOrEqual(2);
    expect(count(after, "k")).toBeGreaterThan(count(before, "k"));
  });

  it("keeps the grey part grey when the black part shrinks", () => {
    const { before, after } = edit("Hi World");
    expect(ordered(after)).toBe(true);
    expect(Math.abs(count(after, "g") - count(before, "g"))).toBeLessThanOrEqual(2);
    expect(count(after, "k")).toBeLessThan(count(before, "k"));
  });

  it("keeps the black part black when the grey part changes", () => {
    for (const to of ["Hello Earth", "Hello Wonderful", "Hello Wo"]) {
      const { before, after } = edit(to);
      expect(ordered(after), to).toBe(true);
      expect(count(after, "g"), to).toBeGreaterThan(0);
      expect(Math.abs(count(after, "k") - count(before, "k")), to).toBeLessThanOrEqual(2);
    }
  });

  it("gives text added at the end the colour of the glyph before it, and undoes cleanly", () => {
    const { before, after, engine } = edit("Hello World!!");
    expect(ordered(after)).toBe(true);
    expect(count(after, "g")).toBeGreaterThan(count(before, "g"));
    engine.undo();
    expect(inkColumns(engine)).toBe(before);
  });
});

describe("where the new text takes its colour from", () => {
  const page = "BT /F1 24 Tf 40 300 Td 0 g (Hello ) Tj 0.8 g (World) Tj ET";
  const ordered = (s: string) => !/g.*k/.test(s.replace(/\./g, ""));

  it("gives words typed before a grey word the colour of the black text before them", () => {
    const engine = open(makePdf(page));
    const before = inkColumns(engine);
    const line = engine.listTextLines(0).lines.find((l) => l.text === "Hello World");
    if (!line) {
      throw new Error("no line");
    }
    engine.editTextLine(0, line.id, line.text, "Hello dear World");
    const after = inkColumns(engine);
    expect(ordered(after)).toBe(true);
    expect(Math.abs(count(after, "g") - count(before, "g"))).toBeLessThanOrEqual(2);
    expect(count(after, "k")).toBeGreaterThan(count(before, "k"));
  });

  it("keeps the device colour space for sc after g, so the grey isn't written in RGB", () => {
    // The grey is set with sc after g. Written again after the blue (rg), it needs its own space.
    const engine = open(
      makePdf("BT /F1 24 Tf 40 300 Td 0 0 1 rg (Hello ) Tj 0 g 0.8 sc (World) Tj ET"),
    );
    const line = engine.listTextLines(0).lines.find((l) => l.text === "Hello World");
    if (!line) {
      throw new Error("no line");
    }
    engine.editTextLine(0, line.id, line.text, "Howdy there World");
    // biome-ignore lint/suspicious/noExplicitAny: the engine's open document, for reading.
    const pdf = (engine as any).ctx.requirePdf() as mupdf.PDFDocument;
    const contents = pdf.findPage(0).get("Contents");
    const streams = contents.isArray()
      ? Array.from({ length: contents.length }, (_, i) => contents.get(i))
      : [contents];
    const text = streams.map((st) => st.readStream().asString()).join("\n");
    expect(text).toMatch(/\/DeviceGray cs 0\.8 sc/);
  });
});

describe("the width of a line edited at its end", () => {
  it("measures the whole new line, not just the part that changed", () => {
    const engine = open(makePdf("BT /F1 24 Tf 40 300 Td 0 g (Hello ) Tj 0.8 g (World) Tj ET", 400));
    const line = engine.listTextLines(0).lines.find((l) => l.text === "Hello World");
    if (!line) {
      throw new Error("no line");
    }
    const check = engine.checkTextEdit(0, line.id, line.text, "Hello Worlds");
    const lineWidth = (line.rect[2] as number) - (line.rect[0] as number);
    expect(check.width).toBeGreaterThan(lineWidth);
    // And the room is measured from the line's start too, so they compare.
    expect(check.room).toBeGreaterThan(check.width);
    expect(check.room).toBeLessThan(400 - 40);
  });
});

describe("a coloured line with a shape drawn over where its end would go", () => {
  it("edits the part before the shape and leaves the hint under it alone", () => {
    // Like the form hints: a label, then a white box, then grey text on the box.
    const page =
      "0 g BT /F1 12 Tf 40 300 Td (Label) Tj ET 1 1 1 rg 80 290 100 30 re f " +
      "0.8 g BT /F1 12 Tf 85 300 Td (hint) Tj ET";
    const engine = open(makePdf(page));
    const line = engine.listTextLines(0).lines.find((l) => l.text.startsWith("Label"));
    const text = line?.text ?? "";
    if (!line) {
      throw new Error("no line");
    }
    engine.editTextLine(0, line.id, text, text.replace("Label", "Lab"));
    expect(engine.listTextLines(0).lines.some((l) => l.text.includes("hint"))).toBe(true);
  });
});
