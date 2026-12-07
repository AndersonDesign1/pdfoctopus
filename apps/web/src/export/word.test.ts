// SPDX-License-Identifier: AGPL-3.0-or-later

import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ExportDialog, type ExportProgress } from "./ExportDialog";
import {
  cancelWordConversion,
  canExportWord,
  convertToWord,
  startWordConversion,
  WORD_BROWSER_NOTE,
  WORD_LABEL,
  WORD_NOTE,
  WordExportError,
  wordError,
  wordFileName,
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
function dialog(wordAvailable: boolean, progress?: ExportProgress): string {
  return renderToStaticMarkup(
    createElement(ExportDialog, {
      fileName: "Report.pdf",
      pageCount: 3,
      current: 0,
      selected: [],
      wordAvailable,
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
  test("offered in the desktop app, with the beta note", () => {
    const html = dialog(true);
    expect(html).toContain(WORD_LABEL);
    expect(html).toContain(WORD_NOTE.replaceAll("'", "&#x27;"));
    expect(WORD_NOTE).toMatch(/tables and complex layouts may come through as plain text/);
    expect(wordRadio(html)).toMatch(/type="radio"/);
    expect(wordRadio(html)).not.toMatch(/disabled/);
    expect(html).not.toContain(WORD_BROWSER_NOTE.replaceAll("'", "&#x27;"));
  });

  test("in a browser: shown, disabled, with why", () => {
    const html = dialog(false);
    expect(html).toContain(WORD_LABEL);
    expect(wordRadio(html)).toMatch(/disabled=""/);
    expect(html).toContain(WORD_BROWSER_NOTE.replaceAll("'", "&#x27;"));
    expect(html).not.toContain(WORD_NOTE.replaceAll("'", "&#x27;"));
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

  test("only the desktop app can make Word documents", () => {
    expect(canExportWord()).toBe(false);
    isTauri.mockReturnValue(true);
    expect(canExportWord()).toBe(true);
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

  test("in a browser nothing is sent anywhere", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(convertToWord(pdf, "docx")).rejects.toMatchObject({
      code: "not-supported",
      message: WORD_BROWSER_NOTE,
    });
    expect(invoke).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  test("the desktop app gets the PDF's bytes and the format, and returns the document", async () => {
    isTauri.mockReturnValue(true);
    invoke.mockResolvedValue(new Uint8Array([0x50, 0x4b, 3, 4]).buffer);
    const docx = await convertToWord(pdf, "docx");
    expect(Array.from(docx)).toEqual([0x50, 0x4b, 3, 4]);
    expect(invoke).toHaveBeenCalledWith("convert_to_word", pdf, {
      headers: { "x-word-format": "docx" },
    });
  });

  test("its errors keep their code and message", async () => {
    isTauri.mockReturnValue(true);
    invoke.mockRejectedValue({ code: "timeout", message: "Took too long." });
    await expect(convertToWord(pdf, "odt")).rejects.toMatchObject({
      name: "WordExportError",
      code: "timeout",
      message: "Took too long.",
    });
    expect(wordError(new Error("boom"))).toMatchObject({ code: "failed" });
    expect(wordError("boom").message).toMatch(/boom/);
    const error = new WordExportError("busy", "Busy.");
    expect(wordError(error)).toBe(error);
  });

  test("Stop cancels in the desktop app, retrying until it's there to cancel", async () => {
    isTauri.mockReturnValue(true);
    let finish: (value: ArrayBuffer) => void = () => {};
    let cancels = 0;
    invoke.mockImplementation((command: string) => {
      if (command === "convert_to_word")
        return new Promise<ArrayBuffer>((resolve) => {
          finish = resolve;
        });
      if (command === "cancel_word_conversion") return Promise.resolve(++cancels >= 2);
      return Promise.reject(new Error(command));
    });
    vi.useFakeTimers();
    try {
      const conversion = startWordConversion(pdf, "docx");
      const outcome = conversion.result.catch((err: unknown) => err);
      conversion.cancel();
      await vi.advanceTimersByTimeAsync(500);
      expect(cancels).toBe(2);
      // The document that arrives after Stop is dropped.
      finish(new Uint8Array([1]).buffer);
      expect(await outcome).toMatchObject({ code: "cancelled" });
    } finally {
      vi.useRealTimers();
    }
  });

  test("cancelling with nothing running says so", async () => {
    invoke.mockResolvedValue(false);
    expect(await cancelWordConversion()).toBe(false);
    invoke.mockRejectedValue(new Error("gone"));
    expect(await cancelWordConversion()).toBe(false);
  });

  test("the error codes are the desktop app's", () => {
    const rust = readFileSync(
      new URL("../../../desktop/src-tauri/src/word/mod.rs", import.meta.url),
      "utf8",
    );
    const codes = [...rust.matchAll(/WordError::\w+(?:\(_\))? => "([a-z-]+)"/g)].map(
      ([, code]) => code,
    );
    expect(codes).toContain("cancelled");
    expect(codes).toContain("busy");
    // The format names the web app sends are the ones the desktop app reads.
    expect(rust).toContain('"docx" => Some(Self::Docx)');
    expect(rust).toContain('"odt" => Some(Self::Odt)');
  });
});
