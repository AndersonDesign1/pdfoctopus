// SPDX-License-Identifier: AGPL-3.0-or-later

import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ExportDialog, type ExportProgress } from "./ExportDialog";
import {
  canExportWord,
  convertToWord,
  startWordConversion,
  WORD_BROWSER_NOTE,
  WORD_DESKTOP_NOTE,
  WORD_LABEL,
  WORD_NOTE,
  WordExportError,
  wordError,
  wordFileName,
  wordOnServer,
} from "./word";

const invoke = vi.hoisted(() => vi.fn());
const isTauri = vi.hoisted(() => vi.fn(() => false));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke,
  isTauri,
}));

beforeEach(() => {
  invoke.mockReset();
  isTauri.mockReset();
  isTauri.mockReturnValue(false);
});

/** The export dialog's markup, in the desktop app or a browser. */
function dialog(wordAvailable: boolean, progress?: ExportProgress, wordOnServer = false): string {
  return renderToStaticMarkup(
    createElement(ExportDialog, {
      fileName: "Report.pdf",
      pageCount: 3,
      current: 0,
      selected: [],
      wordAvailable,
      wordOnServer,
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
  test("in a browser: offered, saying it's made on the server after asking", () => {
    const html = dialog(true, undefined, true);
    expect(html).toContain(WORD_LABEL);
    expect(wordRadio(html)).toMatch(/type="radio"/);
    expect(wordRadio(html)).not.toMatch(/disabled/);
    expect(html).toContain(WORD_NOTE.replaceAll("'", "&#x27;"));
    expect(WORD_NOTE).toMatch(/tables and complex layouts may come through as plain text/);
    expect(html).toContain(WORD_BROWSER_NOTE.replaceAll("'", "&#x27;"));
    expect(WORD_BROWSER_NOTE).toMatch(/asked before the pages are sent/);
    expect(html).not.toContain(WORD_DESKTOP_NOTE.replaceAll("'", "&#x27;"));
  });

  test("in the desktop app: shown, disabled, saying it's coming back", () => {
    const html = dialog(false);
    expect(html).toContain(WORD_LABEL);
    expect(wordRadio(html)).toMatch(/disabled=""/);
    expect(html).toContain(WORD_DESKTOP_NOTE.replaceAll("'", "&#x27;"));
    expect(html).not.toContain(WORD_NOTE.replaceAll("'", "&#x27;"));
    expect(html).not.toContain(WORD_BROWSER_NOTE.replaceAll("'", "&#x27;"));
    // The other formats stay available.
    expect(html).toContain("PNG pictures");
  });

  test("Stop works while the document is made, not once it's being saved", () => {
    const stopButton = (html: string) => html.match(/<button[^>]*>Stop<\/button>/)?.[0];
    const making = dialog(true, { done: 0, total: 3, word: true });
    expect(stopButton(making)).toBeDefined();
    expect(stopButton(making)).not.toMatch(/disabled/);
    const saving = dialog(true, { done: 3, total: 3, word: true, saving: true });
    expect(saving).toContain("Saving…");
    expect(stopButton(saving)).toMatch(/disabled=""/);
  });

  test("a browser makes Word documents on the server; the desktop app doesn't, for now", () => {
    expect(canExportWord()).toBe(true);
    expect(wordOnServer()).toBe(true);
    isTauri.mockReturnValue(true);
    expect(canExportWord()).toBe(false);
  });
});

describe("names", () => {
  test("the PDF's name with the format's extension", () => {
    expect(wordFileName("Report.pdf", "docx")).toBe("Report.docx");
    expect(wordFileName("Report.PDF", "odt")).toBe("Report.odt");
    expect(wordFileName("a:b.pdf", "docx")).toBe("a_b.docx");
    expect(wordFileName(".pdf", "docx")).toBe("document.docx");
  });
});

describe("converting", () => {
  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46]);

  test("in a browser the PDF goes to the conversion server, never to the desktop side", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(new Uint8Array([0x50, 0x4b, 3, 4])));
    const docx = await convertToWord(pdf, "odt");
    expect(Array.from(docx)).toEqual([0x50, 0x4b, 3, 4]);
    expect(invoke).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe("/api/convert/pdf-to-word?format=odt");
    fetchSpy.mockRestore();
  });

  test("in a browser the server's refusal is the error", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ reason: "failed", detail: "password" }, { status: 422 }));
    await expect(convertToWord(pdf, "docx")).rejects.toMatchObject({
      code: "failed",
      message: expect.stringMatching(/password/),
    });
    fetchSpy.mockRestore();
  });

  test("errors keep their code and message", () => {
    expect(wordError({ code: "timeout", message: "Took too long." })).toMatchObject({
      name: "WordExportError",
      code: "timeout",
      message: "Took too long.",
    });
    expect(wordError(new Error("boom"))).toMatchObject({ code: "failed" });
    expect(wordError("boom").message).toMatch(/boom/);
    const error = new WordExportError("busy", "Busy.");
    expect(wordError(error)).toBe(error);
  });

  test("Stop aborts the upload, and the conversion fails as cancelled", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        (_url, init) =>
          new Promise((_resolve, reject) =>
            init?.signal?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            ),
          ),
      );
    const conversion = startWordConversion(pdf, "docx");
    conversion.cancel();
    await expect(conversion.result).rejects.toMatchObject({ code: "cancelled" });
    fetchSpy.mockRestore();
  });

  test("the format names are the conversion server's", () => {
    // The format names the web app sends are the ones the conversion server reads
    // (crates/convert).
    const shared = readFileSync(
      new URL("../../../../crates/convert/src/word/mod.rs", import.meta.url),
      "utf8",
    );
    expect(shared).toContain('"docx" => Some(Self::Docx)');
    expect(shared).toContain('"odt" => Some(Self::Odt)');
  });
});
