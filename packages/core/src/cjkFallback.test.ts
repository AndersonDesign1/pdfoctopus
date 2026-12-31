// SPDX-License-Identifier: AGPL-3.0-or-later

import { readFileSync } from "node:fs";
import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import { cjkFontReads } from "./cjkFallback";
import { createPdf } from "./create";

function render(bytes: Uint8Array): string {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf");
  try {
    const page = doc.loadPage(0);
    page.toPixmap(mupdf.Matrix.scale(0.5, 0.5), mupdf.ColorSpace.DeviceRGB).destroy();
    return page.toStructuredText("").asText();
  } finally {
    doc.destroy();
  }
}

/**
 * A one-page PDF showing 你好 in a CJK font it names but doesn't embed (Adobe's STSong-Light,
 * as many Chinese PDFs do), so a reader has to supply one: the case the fallback is for.
 */
function pdfWithoutEmbeddedCjkFont(): Uint8Array {
  const content = "BT /F1 40 Tf 20 25 Td <4F60597D> Tj ET";
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 80]/Resources<</Font<</F1 5 0 R>>>>/Contents 4 0 R>>",
    `<</Length ${content.length}>>\nstream\n${content}\nendstream`,
    "<</Type/Font/Subtype/Type0/BaseFont/STSong-Light/Encoding/UniGB-UCS2-H/DescendantFonts[6 0 R]>>",
    "<</Type/Font/Subtype/CIDFontType0/BaseFont/STSong-Light/CIDSystemInfo<</Registry(Adobe)/Ordering(GB1)/Supplement 4>>/FontDescriptor 7 0 R>>",
    "<</Type/FontDescriptor/FontName/STSong-Light/Flags 6/FontBBox[0 -200 1000 900]/ItalicAngle 0/Ascent 880/Descent -120/CapHeight 880/StemV 80>>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<</Root 1 0 R/Size ${objects.length + 1}>>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

// One file, run in order: the font is read at most once per engine.
describe("the CJK fallback font", () => {
  it("isn't read for a PDF that doesn't need it, even one with embedded CJK fonts", () => {
    const latin = readFileSync(new URL("../../../fixtures/generated/invoice.pdf", import.meta.url));
    expect(render(new Uint8Array(latin))).toContain("Invoice");
    const cjk = readFileSync(new URL("../../../fixtures/generated/cjk-text.pdf", import.meta.url));
    render(new Uint8Array(cjk));
    expect(cjkFontReads()).toBe(0);
  });

  it("is read once, for a PDF whose CJK font isn't embedded, and draws its text", () => {
    // Without the font, MuPDF falls back to a Latin font and the text comes out as "O‘Y}".
    expect(render(pdfWithoutEmbeddedCjkFont())).toContain("你好");
    expect(cjkFontReads()).toBe(1);
    render(pdfWithoutEmbeddedCjkFont());
    expect(cjkFontReads()).toBe(1);
  });

  it("is used for CJK text in a new PDF, without being read again", () => {
    const format = { paper: "a4" } as const;
    const one = createPdf({ kind: "text", source: "中文 日本語 한국어", textKind: "text", format });
    expect(cjkFontReads()).toBe(1);
    expect(render(one)).toContain("中文 日本語 한국어");
    createPdf({ kind: "text", source: "又一个", textKind: "text", format });
    expect(cjkFontReads()).toBe(1);
  });
});
