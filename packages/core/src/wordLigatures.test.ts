// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Closing up ligatures in PDF to Word (withLigaturesClosed in wordRtl.ts) must not join or split
// other words when the widths in the PDF aren't the font's own.

import { expect, it } from "vitest";
import { READING_TOOLS } from "./scripts";
import { WordWriter } from "./word";
import { inflatePart, readZip } from "./zip";

/** Helvetica's own widths for the letters used; code 1 is drawn as "f" and read as "ff". */
const OWN: Record<string, number> = {
  "\x01": 278,
  W: 944,
  a: 556,
  c: 500,
  d: 556,
  e: 556,
  h: 556,
  i: 222,
  l: 222,
  m: 833,
  n: 556,
  o: 556,
  r: 333,
  t: 278,
  w: 722,
};

const WORDS = ["the", "di\x01erence", "now", "to", "Wilma", "the", "other", "one"];

/** A line of words with gaps between them and no spaces, its widths `scale` times the font's. */
function line(scale: number): Uint8Array {
  const widths = Array.from({ length: 127 }, (_, code) =>
    Math.round((OWN[String.fromCharCode(code)] ?? 500) * scale),
  );
  const stream = (data: string) => `<</Length ${data.length}>>\nstream\n${data}\nendstream`;
  const objects = [
    "<</Type /Catalog /Pages 2 0 R>>",
    "<</Type /Pages /Kids [3 0 R] /Count 1>>",
    "<</Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources <</Font <</F 5 0 R>>>>>>",
    stream(`BT /F 20 Tf 40 700 Td [${WORDS.map((w) => `(${w})`).join(" -300 ")}] TJ ET`),
    "<</Type /Font /Subtype /TrueType /BaseFont /Helvetica /FirstChar 0 /LastChar 126 " +
      `/Widths [${widths.join(" ")}] /ToUnicode 6 0 R ` +
      "/Encoding <</BaseEncoding /WinAnsiEncoding /Differences [1 /f]>>>>",
    stream(
      "/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapType 2 def " +
        "1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <01> <00660066> endbfchar " +
        "1 beginbfrange <20> <7E> <0020> endbfrange endcmap end end",
    ),
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((object, i) => {
    const start = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(start).padStart(10, "0")} 00000 n \n`;
  });
  const xref = pdf.length;
  pdf +=
    `xref\n0 7\n0000000000 65535 f \n${offsets.join("")}` +
    `trailer\n<</Size 7 /Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return Uint8Array.from(pdf, (c) => c.charCodeAt(0));
}

async function wordText(pdf: Uint8Array): Promise<string> {
  const writer = new WordWriter(pdf, "docx", READING_TOOLS);
  try {
    while (writer.pagesDone < writer.pageCount) {
      writer.writePage();
    }
    const main = readZip(await writer.finish()).find((p) => p.name === "word/document.xml");
    if (!main) {
      throw new Error("no text");
    }
    return new TextDecoder().decode(await inflatePart(main)).replace(/<[^>]+>/g, "");
  } finally {
    writer.destroy();
  }
}

it("closes up a ligature set with the font's widths", async () => {
  expect(await wordText(line(1))).toContain("the difference now to Wilma the other one");
});

it.each([0.8, 0.9, 0.95, 0.98, 1.02, 1.05])("keeps words apart with widths × %s", async (scale) => {
  expect(await wordText(line(scale))).toMatch(/the diff ?erence now to Wilma the other one/);
});
