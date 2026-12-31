// SPDX-License-Identifier: AGPL-3.0-or-later
//
// If the check after applying a redaction finds something left under a mark, the redaction is
// undone and says so in plain words: never a half-redacted file.

import * as mupdf from "mupdf";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PdfEngine } from "./engine";

vi.mock("./redactionCheck", () => ({
  findLeftovers: () => ({ characters: 2, pixels: 0, imagesChecked: 0 }),
}));

const opened: PdfEngine[] = [];
afterEach(() => {
  for (const engine of opened.splice(0)) {
    engine.close();
  }
});

function textPdf(): Uint8Array {
  const pdf = new mupdf.PDFDocument();
  try {
    const fonts = pdf.newDictionary();
    fonts.put("F1", pdf.addSimpleFont(new mupdf.Font("Helvetica")));
    const resources = pdf.newDictionary();
    resources.put("Font", fonts);
    pdf.insertPage(
      -1,
      pdf.addPage(
        [0, 0, 400, 300],
        0,
        resources,
        "BT /F1 18 Tf 40 220 Td (Secret agent Bond) Tj ET",
      ),
    );
    return pdf.saveToBuffer("").asUint8Array().slice();
  } finally {
    pdf.destroy();
  }
}

describe("a redaction that can't be confirmed", () => {
  it("is rolled back, leaving the marks, the text and the history as they were", () => {
    const engine = new PdfEngine();
    opened.push(engine);
    engine.open(textPdf());
    const hit = engine.search("Bond").hits[0] as { page: number; quads: number[][] };
    engine.markForRedaction([{ page: hit.page, quads: hit.quads }]);
    const history = engine.history();
    expect(() => engine.applyRedactions()).toThrow(
      /redaction on page 1 could not be confirmed.*Nothing was changed/,
    );
    expect(engine.history()).toEqual(history);
    expect(engine.info()).toMatchObject({ redactionMarks: 1, redacted: false });
    expect(engine.search("Bond").hits).toHaveLength(1);
  });
});
