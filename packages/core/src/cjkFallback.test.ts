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

// One file, run in order: the font is read at most once per engine.
describe("the CJK fallback font", () => {
  it("isn't read for a PDF that doesn't need it, even one with embedded CJK fonts", () => {
    const latin = readFileSync(new URL("../../../fixtures/generated/invoice.pdf", import.meta.url));
    expect(render(new Uint8Array(latin))).toContain("Invoice");
    const cjk = readFileSync(new URL("../../../fixtures/generated/cjk-text.pdf", import.meta.url));
    render(new Uint8Array(cjk));
    expect(cjkFontReads()).toBe(0);
  });

  it("is read once, when CJK text needs it, and draws that text", () => {
    const format = { paper: "a4" } as const;
    const one = createPdf({ kind: "text", source: "中文 日本語 한국어", textKind: "text", format });
    expect(cjkFontReads()).toBe(1);
    expect(render(one)).toContain("中文 日本語 한국어");
    createPdf({ kind: "text", source: "又一个", textKind: "text", format });
    expect(cjkFontReads()).toBe(1);
  });
});
