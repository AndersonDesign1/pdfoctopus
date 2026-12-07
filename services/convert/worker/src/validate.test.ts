// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from "vitest";
import { checkDeclaredLength, jobFor, looksRight, readBody } from "./validate";

const url = (path: string) => new URL(`https://pdfoctopus.app${path}`);

describe("what's asked for", () => {
  test("Office files by extension, case-insensitive", () => {
    expect(jobFor(url("/api/convert/office-to-pdf?type=xlsx"))).toEqual({
      kind: "office",
      type: "xlsx",
    });
    expect(jobFor(url("/api/convert/office-to-pdf?type=PPTX"))).toEqual({
      kind: "office",
      type: "pptx",
    });
    expect(jobFor(url("/api/convert/office-to-pdf?type=pdf"))).toMatchObject({
      reason: "unsupported",
    });
    expect(jobFor(url("/api/convert/office-to-pdf?type=toString"))).toMatchObject({
      reason: "unsupported",
    });
  });

  test("Word or OpenDocument, docx by default", () => {
    expect(jobFor(url("/api/convert/pdf-to-word"))).toEqual({ kind: "word", format: "docx" });
    expect(jobFor(url("/api/convert/pdf-to-word?format=odt"))).toEqual({
      kind: "word",
      format: "odt",
    });
    expect(jobFor(url("/api/convert/pdf-to-word?format=doc"))).toMatchObject({
      reason: "unsupported",
    });
  });
});

describe("sizes", () => {
  test("a declared length over the limit is refused before reading", () => {
    const headers = new Headers({ "Content-Length": String(25 * 1024 * 1024 + 1) });
    expect(checkDeclaredLength(headers)).toMatchObject({ reason: "too_large" });
    expect(checkDeclaredLength(new Headers({ "Content-Length": "100" }))).toBeNull();
    expect(checkDeclaredLength(new Headers())).toBeNull();
  });

  test("reading stops as soon as the body is over the limit", async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(1000));
      },
    });
    expect(await readBody(endless, 5000)).toBeNull();
    expect(pulled).toBeLessThan(10);
  });

  test("a body within the limit is read whole", async () => {
    const body = new Response(new Uint8Array([1, 2, 3, 4])).body;
    expect(await readBody(body, 4)).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(await readBody(null)).toEqual(new Uint8Array());
  });
});

describe("what the bytes look like", () => {
  const office = { kind: "office", type: "docx" } as const;
  const word = { kind: "word", format: "docx" } as const;
  const bytes = (...b: number[]) => new Uint8Array(b);
  const text = (s: string) => new TextEncoder().encode(s);

  test("PDFs start with %PDF- within the first kilobyte", () => {
    expect(looksRight(word, text("%PDF-1.4\n"))).toBe(true);
    expect(looksRight(word, text(`${" ".repeat(500)}%PDF-1.4`))).toBe(true);
    expect(looksRight(word, text(`${" ".repeat(1100)}%PDF-1.4`))).toBe(false);
    expect(looksRight(word, text("<html>"))).toBe(false);
  });

  test("Office files are a ZIP, a Compound File or RTF, whatever the extension", () => {
    expect(looksRight(office, bytes(0x50, 0x4b, 0x03, 0x04))).toBe(true);
    expect(looksRight(office, bytes(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1))).toBe(true);
    expect(looksRight({ kind: "office", type: "doc" }, text("{\\rtf1\\ansi"))).toBe(true);
    expect(looksRight(office, text("%PDF-1.4"))).toBe(false);
    expect(looksRight(office, text("MZ"))).toBe(false);
  });
});
