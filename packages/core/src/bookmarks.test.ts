// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Files with thousands of bookmarks on one level (issue 121). Each bookmark refers to the next,
// a chain MuPDF used to follow by calling itself, which overflowed the stack when the file was
// rewritten (packages/mupdf/patches/mark-chains.patch).

import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import { PdfEngine } from "./engine";
import type { RawObject } from "./fuzz/rawPdf";
import { rawPdf, stream } from "./fuzz/rawPdf";
import { ALL_PERMISSIONS } from "./security";

const PAGE_COUNT = 10;
const BOOKMARKS = 20_000;

/** Ten pages, each with a line of text, and bookmarks going round them. */
function manyBookmarks(): Uint8Array {
  const pageNumber = (i: number) => 5 + (i % PAGE_COUNT) * 2;
  const first = 5 + PAGE_COUNT * 2;
  const pages = Array.from({ length: PAGE_COUNT }, (_, i): RawObject[] => [
    `<</Type /Page /Parent 2 0 R /MediaBox [0 0 300 100] /Contents ${pageNumber(i) + 1} 0 R ` +
      "/Resources <</Font <</F1 4 0 R>>>>>>",
    stream("", `BT /F1 12 Tf 10 50 Td (Page ${i + 1}) Tj 0 -20 Td (secret) Tj ET`),
  ]);
  const bookmarks = Array.from({ length: BOOKMARKS }, (_, i) => {
    const previous = i > 0 ? `/Prev ${first + i - 1} 0 R` : "";
    const next = i < BOOKMARKS - 1 ? `/Next ${first + i + 1} 0 R` : "";
    const dest = `/Dest [${pageNumber(i)} 0 R /Fit]`;
    return `<</Title (Item ${i}) /Parent 3 0 R ${dest} ${previous} ${next}>>`;
  });
  const kids = pages.map((_, i) => `${pageNumber(i)} 0 R`).join(" ");
  return rawPdf([
    "<</Type /Catalog /Pages 2 0 R /Outlines 3 0 R>>",
    `<</Type /Pages /Kids [${kids}] /Count ${PAGE_COUNT}>>`,
    `<</Type /Outlines /First ${first} 0 R /Last ${first + BOOKMARKS - 1} 0 R /Count ${BOOKMARKS}>>`,
    "<</Type /Font /Subtype /Type1 /BaseFont /Helvetica>>",
    ...pages.flat(),
    ...bookmarks,
  ]);
}

/** Read a saved file again: its pages' text, after checking every bookmark. */
function reopen(bytes: Uint8Array, password = ""): string[] {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf");
  try {
    if (password) {
      expect(doc.needsPassword()).toBe(true);
      expect(doc.authenticatePassword(password)).toBeGreaterThan(0);
    }
    const pdf = doc.asPDF() as mupdf.PDFDocument;
    const pages = Array.from({ length: pdf.countPages() }, (_, i) => pdf.findPage(i).asIndirect());
    const wrong: number[] = [];
    let count = 0;
    let previous = 0;
    let item = pdf.getTrailer().get("Root", "Outlines", "First");
    for (; item.isDictionary(); item = item.get("Next")) {
      const right =
        item.get("Title").asString() === `Item ${count}` &&
        item.get("Dest", 0).asIndirect() === pages[count % PAGE_COUNT] &&
        (count === 0 || item.get("Prev").asIndirect() === previous);
      if (!right) {
        wrong.push(count);
      }
      previous = item.asIndirect();
      count++;
    }
    expect(wrong).toEqual([]);
    expect(count).toBe(BOOKMARKS);
    return pages.map((_, i) =>
      doc.loadPage(i).toStructuredText("").asText().trim().replace(/\n+/g, "\n"),
    );
  } finally {
    doc.destroy();
  }
}

const TEXT = Array.from({ length: PAGE_COUNT }, (_, i) => `Page ${i + 1}\nsecret`);

describe("a file with 20,000 bookmarks on one level", () => {
  const file = manyBookmarks();
  const open = () => {
    const engine = new PdfEngine();
    engine.open(file);
    return engine;
  };

  it("can be compressed", () => {
    const engine = open();
    const { bytes } = engine.compressedCopy("balanced");
    engine.close();
    expect(bytes.length).toBeLessThan(file.length / 2);
    expect(reopen(bytes)).toEqual(TEXT);
  });

  it("can be given a password", () => {
    const engine = open();
    engine.setPassword({ openPassword: "open sesame", permissions: ALL_PERMISSIONS });
    const bytes = engine.save({ incremental: false });
    engine.close();
    expect(reopen(bytes, "open sesame")).toEqual(TEXT);
  });

  it("can be redacted", () => {
    const engine = open();
    const { hits } = engine.search("secret");
    expect(hits).toHaveLength(PAGE_COUNT);
    engine.markForRedaction(hits.map(({ page, quads }) => ({ page, quads })));
    engine.applyRedactions();
    const bytes = engine.save({ incremental: false });
    engine.close();
    expect(reopen(bytes)).toEqual(TEXT.map((text) => text.split("\n")[0]));
  });
});
