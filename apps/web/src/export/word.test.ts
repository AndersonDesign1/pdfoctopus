// SPDX-License-Identifier: AGPL-3.0-or-later

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { ExportProgress } from "./ExportDialog";
import { ExportDialog } from "./ExportDialog";
import { skippedPicturesNote, WORD_LABEL, WORD_NOTE, wordFileName } from "./word";

/** The export dialog's markup. */
function dialog(progress?: ExportProgress): string {
  return renderToStaticMarkup(
    createElement(ExportDialog, {
      fileName: "Report.pdf",
      pageCount: 3,
      current: 0,
      selected: [],
      progress,
      onExport() {},
      onExportWord() {},
      onStop() {},
      onClose() {},
    }),
  );
}

/** The Word option's radio button, from the dialog's markup. */
function wordRadio(html: string): string {
  const label = html.slice(0, html.indexOf(WORD_LABEL));
  const input = label.slice(label.lastIndexOf("<input"));
  return input.slice(0, input.indexOf(">") + 1);
}

describe("the Word option in the export dialog", () => {
  test("offered, saying it's made on this device and is a beta", () => {
    const html = dialog();
    expect(html).toContain(WORD_LABEL);
    expect(wordRadio(html)).toMatch(/type="radio"/);
    expect(wordRadio(html)).not.toMatch(/disabled/);
    expect(html).toContain(WORD_NOTE.replaceAll("'", "&#x27;"));
    expect(WORD_NOTE).toMatch(/made on this device/);
    expect(WORD_NOTE).toMatch(/tables and complex layouts may come through as plain text/);
    expect(html).not.toMatch(/conversion server/);
  });

  test("shows how far it has got, and Stop works until it's being saved", () => {
    const stopButton = (html: string) => html.match(/<button[^>]*>Stop<\/button>/)?.[0];
    const making = dialog({ done: 1, total: 3, word: true });
    expect(making).toContain("Making the Word document: page 2 of 3…");
    expect(stopButton(making)).toBeDefined();
    expect(stopButton(making)).not.toMatch(/disabled/);
    const saving = dialog({ done: 3, total: 3, word: true, saving: true });
    expect(saving).toContain("Saving…");
    expect(stopButton(saving)).toMatch(/disabled=""/);
  });
});

describe("names and notes", () => {
  test("the PDF's name with the format's extension", () => {
    expect(wordFileName("Report.pdf", "docx")).toBe("Report.docx");
    expect(wordFileName("Report.PDF", "odt")).toBe("Report.odt");
    expect(wordFileName("a:b.pdf", "docx")).toBe("a_b.docx");
    expect(wordFileName(".pdf", "docx")).toBe("document.docx");
  });

  test("pictures left out are mentioned", () => {
    expect(skippedPicturesNote(0)).toBe("");
    expect(skippedPicturesNote(1)).toMatch(/One picture couldn't be read/);
    expect(skippedPicturesNote(3)).toMatch(/3 pictures couldn't be read/);
  });
});
