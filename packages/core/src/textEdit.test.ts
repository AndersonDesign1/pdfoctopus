// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Editing a line of text in place (Phase 6, step 1). On the fixtures: the new text is on the
// page and the old isn't, every other line is where it was, only pixels around the line change,
// saving appends to the file, and undo puts the original content back byte for byte. Small
// made-up pages are in textEditPages.test.ts.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import { PdfEngine } from "./engine";
import { contentBytes, edit, fixture, fixtures, lineWith, open } from "./textEditTesting";
import type { TextLineInfo } from "./textMatch";

const key = (l: TextLineInfo) => `${l.text}|${l.rect.map((v) => v.toFixed(2)).join(",")}`;

/** Pixels that differ between two renders, outside a box (in points at scale 1). */
function changedOutside(
  a: { width: number; height: number; pixels: Uint8ClampedArray },
  b: { width: number; height: number; pixels: Uint8ClampedArray },
  box: readonly number[],
): { changed: number; outside: number } {
  let changed = 0;
  let outside = 0;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const i = (y * a.width + x) * 4;
      if (
        a.pixels[i] === b.pixels[i] &&
        a.pixels[i + 1] === b.pixels[i + 1] &&
        a.pixels[i + 2] === b.pixels[i + 2]
      ) {
        continue;
      }
      changed++;
      if (
        x + 1 < (box[0] as number) ||
        x > (box[2] as number) ||
        y + 1 < (box[1] as number) ||
        y > (box[3] as number)
      ) {
        outside++;
      }
    }
  }
  return { changed, outside };
}

const union = (a: readonly number[], b: readonly number[], margin: number) => [
  Math.min(a[0] as number, b[0] as number) - margin,
  Math.min(a[1] as number, b[1] as number) - margin,
  Math.max(a[2] as number, b[2] as number) + margin,
  Math.max(a[3] as number, b[3] as number) + margin,
];

describe("editing a line on the invoice", () => {
  it("changes only that line, saves incrementally, and undo restores the exact content", () => {
    const original = fixture("generated/invoice.pdf");
    const engine = open(original);
    const before = engine.listTextLines(0).lines;
    expect(before.length).toBeGreaterThan(50);
    expect(before.every((l) => l.editable)).toBe(true);
    const target = lineWith(engine, "Northwind Paper Co.");
    expect(target).toMatchObject({ rotation: 0, bold: true, font: "DejaVu Sans Bold" });
    const renderBefore = engine.renderPage(0, 1);

    const result = edit(engine, "Northwind Paper Co.", "Northwind Paper Ltd.");
    expect(result.history.undoLabel).toBe("Edit text");
    expect(result.check).toMatchObject({ fallback: null, missing: [], tooWide: false });

    const after = engine.listTextLines(0).lines;
    const edited = after.find((l) => l.text === "Northwind Paper Ltd.");
    expect(edited).toBeDefined();
    expect(after.some((l) => l.text === "Northwind Paper Co.")).toBe(false);
    // Every other line: same text, same place.
    const others = (lines: TextLineInfo[], skip: string) =>
      lines
        .filter((l) => l.text !== skip)
        .map(key)
        .sort();
    expect(others(after, "Northwind Paper Ltd.")).toEqual(others(before, "Northwind Paper Co."));
    // Same start, same baseline.
    expect(edited?.rect[0]).toBeCloseTo(target.rect[0], 2);
    expect(edited?.rect[3]).toBeCloseTo(target.rect[3], 2);

    // Only pixels around the line change.
    const renderAfter = engine.renderPage(0, 1);
    const diff = changedOutside(
      renderBefore,
      renderAfter,
      union(target.rect, edited?.rect ?? target.rect, 2),
    );
    expect(diff.changed).toBeGreaterThan(50);
    expect(diff.outside).toBe(0);

    // Saved as an update after the original bytes, and it reopens cleanly with the new text.
    const saved = engine.save();
    expect(saved.length).toBeGreaterThan(original.length);
    expect(Buffer.from(saved.subarray(0, original.length)).equals(Buffer.from(original))).toBe(
      true,
    );
    const reopened = open(saved);
    const doc = mupdf.Document.openDocument(saved, "application/pdf");
    expect(doc.asPDF()?.wasRepaired()).toBe(false);
    doc.destroy();
    expect(reopened.listTextLines(0).lines.map((l) => l.text)).toContain("Northwind Paper Ltd.");

    // Undo: the page's content is the original, byte for byte.
    engine.undo();
    expect(engine.listTextLines(0).lines.map(key)).toEqual(before.map(key));
    const undone = engine.save();
    expect(contentBytes(undone)).toBe(contentBytes(original));
    const renderUndone = engine.renderPage(0, 1);
    expect(Buffer.from(renderUndone.pixels).equals(Buffer.from(renderBefore.pixels))).toBe(true);
    // Redo brings the edit back.
    engine.redo();
    expect(engine.listTextLines(0).lines.map((l) => l.text)).toContain("Northwind Paper Ltd.");
  });

  it("falls back to a standard font when the embedded subset lacks a character, and says so", () => {
    const engine = open(fixture("generated/invoice.pdf"));
    const line = lineWith(engine, "7 Sample Road");
    const check = engine.checkTextEdit(0, line.id, line.text, "7 Ünique Röad");
    expect(check.fallback).toBe("Helvetica");
    expect(check.missing).toEqual(expect.arrayContaining(["Ü", "ö"]));
    // Checking changes nothing.
    expect(engine.history().canUndo).toBe(false);

    const result = engine.editTextLine(0, line.id, line.text, "7 Ünique Röad");
    expect(result.check.fallback).toBe("Helvetica");
    expect(engine.listTextLines(0).lines.map((l) => l.text)).toContain("7 Ünique Röad");
    const saved = engine.save();
    const doc = mupdf.Document.openDocument(saved, "application/pdf");
    try {
      const fonts = (doc.asPDF() as mupdf.PDFDocument).findPage(0).get("Resources").get("Font");
      const names: string[] = [];
      fonts.forEach((f) => {
        names.push(f.get("BaseFont").asName());
      });
      expect(names).toContain("Helvetica");
    } finally {
      doc.destroy();
    }
    // Text the subset has stays in the embedded font.
    const plain = lineWith(engine, "Riverton 98765");
    expect(engine.checkTextEdit(0, plain.id, plain.text, "Riverton 56789").fallback).toBeNull();
  });

  it("refuses characters no font here can write", () => {
    const engine = open(fixture("generated/invoice.pdf"));
    const line = lineWith(engine, "7 Sample Road");
    expect(() => engine.editTextLine(0, line.id, line.text, "Жук")).toThrow(/can't be written/);
    expect(() => engine.editTextLine(0, line.id, line.text, "two\nlines")).toThrow(/one line/);
    expect(() => engine.editTextLine(0, line.id, line.text, "東京")).toThrow(
      /no standard font for Chinese, Japanese or Korean/,
    );
    expect(() => engine.editTextLine(0, line.id, line.text, "שלום")).toThrow(
      /only be written in a line that already reads right to left/,
    );
    expect(() => engine.editTextLine(0, line.id, line.text, "a\u202eb")).toThrow(
      /direction of text/,
    );
    expect(engine.history().canUndo).toBe(false);
  });

  it("warns when the new text runs into the next column", () => {
    const engine = open(fixture("generated/invoice.pdf"));
    const line = lineWith(engine, "Description");
    const long = "Description of every item supplied this month in great detail";
    const check = engine.checkTextEdit(0, line.id, line.text, long);
    expect(check.tooWide).toBe(true);
    expect(check.width).toBeGreaterThan(check.room);
    expect(engine.checkTextEdit(0, line.id, line.text, "Item").tooWide).toBe(false);
  });

  it("catches a stale line list", () => {
    const engine = open(fixture("generated/invoice.pdf"));
    const line = lineWith(engine, "7 Sample Road");
    expect(() => engine.editTextLine(0, line.id, "Something else", "x")).toThrow(/has changed/);
    edit(engine, "7 Sample Road", "8 Sample Road");
    expect(() => engine.editTextLine(0, line.id, "7 Sample Road", "9 Sample Road")).toThrow(
      /has changed/,
    );
  });

  it("can empty a line", () => {
    const engine = open(fixture("generated/invoice.pdf"));
    edit(engine, "PO ref: PO-88213", "");
    expect(engine.listTextLines(0).lines.some((l) => l.text.includes("PO-88213"))).toBe(false);
  });
});

describe("editing other producers' files", () => {
  it.each([
    ["generated/contract-libreoffice.pdf", 0],
    ["generated/contract-chromium.pdf", 0],
    ["generated/contract-chromium.pdf", 1],
    ["third-party/py-pdf/001-trivial_minimal-document.pdf", 0],
    ["third-party/py-pdf/006-pdflatex-outline_pdflatex-outline.pdf", 0],
  ])("%s page %i: a body line changes and nothing else moves", (name, page) => {
    const original = fixture(name);
    const engine = open(original);
    const before = engine.listTextLines(page).lines;
    // The longest editable line, usually a line of body text.
    const target = before
      .filter((l) => l.editable)
      .sort((a, b) => b.text.length - a.text.length)[0] as TextLineInfo;
    expect(target).toBeDefined();
    const words = target.text.trim().split(/\s+/);
    // Shorter than the line, so it fits wherever the line is.
    const replacement = `${words.slice(0, -1).join(" ")}.`;
    const renderBefore = engine.renderPage(page, 1);
    engine.editTextLine(page, target.id, target.text, replacement);
    const after = engine.listTextLines(page).lines;
    const edited = after.find(
      (l) => l.text.replace(/\s+/g, "") === replacement.replace(/\s+/g, ""),
    );
    expect(edited, `"${replacement}" not found`).toBeDefined();
    const rest = (lines: TextLineInfo[], skip: TextLineInfo | undefined) =>
      lines
        .filter((l) => l !== skip)
        .map(key)
        .sort();
    expect(rest(after, edited)).toEqual(rest(before, target));
    const diff = changedOutside(
      renderBefore,
      engine.renderPage(page, 1),
      union(target.rect, edited?.rect ?? target.rect, 2),
    );
    expect(diff.outside).toBe(0);
    const saved = engine.save();
    expect(Buffer.from(saved.subarray(0, original.length)).equals(Buffer.from(original))).toBe(
      true,
    );
    engine.undo();
    expect(contentBytes(engine.save(), page)).toBe(contentBytes(original, page));
  });

  it("refuses vertical CJK text and scanned text layers; signed files need no special path", () => {
    // Horizontal CJK lines can be edited (scripts.test.ts); the vertical block can't.
    const cjk = open(fixture("generated/cjk-text.pdf")).listTextLines(0);
    const vertical = cjk.lines.filter((l) => l.rect[1] > 480);
    expect(vertical.length).toBeGreaterThan(50);
    expect(vertical.every((l) => !l.editable && /vertical writing/.test(l.reason ?? ""))).toBe(
      true,
    );

    const scan = open(
      fixture("third-party/internet-archive/scan-typed-business-letter-1902.pdf"),
    ).listTextLines(0);
    expect(scan.lines.length).toBeGreaterThan(0);
    expect(scan.lines.every((l) => !l.editable && /invisible/.test(l.reason ?? ""))).toBe(true);

    expect(open(fixture("generated/signed.pdf")).listTextLines(0).signed).toBe(true);
    expect(open(fixture("generated/invoice.pdf")).listTextLines(0).signed).toBe(false);
  });

  it("refuses files that don't allow changes until their permissions are unlocked", () => {
    const engine = open(fixture("generated/restricted-permissions.pdf"));
    const { lines } = engine.listTextLines(0);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((l) => !l.editable && /doesn't allow changes/.test(l.reason ?? ""))).toBe(
      true,
    );
    const line = lines[0] as TextLineInfo;
    expect(() => engine.editTextLine(0, line.id, line.text, "x")).toThrow(/doesn't allow changes/);
    expect(engine.unlockPermissions("owner-secret")).not.toBeNull();
    expect(engine.listTextLines(0).lines.some((l) => l.editable)).toBe(true);
  });
});

describe("every fixture", () => {
  it("lists the lines of the first pages of every fixture without throwing, quickly", async () => {
    const { readdirSync, statSync } = await import("node:fs");
    const list = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) {
          return n === "scripts" ? [] : list(p);
        }
        return n.endsWith(".pdf") ? [p] : [];
      });
    const passwords: Record<string, string> = {
      "encrypted-aes256.pdf": "open-sesame",
      "encrypted-rc4-40.pdf": "open-sesame",
      "005-libreoffice-writer-password_libreoffice-writer-password.pdf": "openpassword",
    };
    let pages = 0;
    let editable = 0;
    const start = performance.now();
    for (const path of list(fixtures)) {
      const engine = new PdfEngine();
      try {
        const result = engine.open(new Uint8Array(readFileSync(path)));
        if (
          result.needsPassword &&
          !engine.authenticate(passwords[path.split("/").pop() as string] ?? "")
        ) {
          continue;
        }
      } catch {
        continue; // Files that can't be opened at all are covered by fixtures.test.ts.
      }
      try {
        let count = 0;
        try {
          count = engine.pageCount;
        } catch {
          continue;
        }
        for (let page = 0; page < Math.min(count, 2); page++) {
          let lines: TextLineInfo[];
          try {
            lines = engine.listTextLines(page).lines;
          } catch (err) {
            // Only "not a PDF" is acceptable (an HTML file named .pdf).
            expect((err as Error).message).toMatch(/Not a PDF/);
            continue;
          }
          pages++;
          editable += lines.filter((l) => l.editable).length;
          for (const l of lines) {
            expect(l.editable || (l.reason?.length ?? 0) > 10).toBe(true);
          }
        }
      } finally {
        engine.close();
      }
    }
    expect(pages).toBeGreaterThan(80);
    expect(editable).toBeGreaterThan(2000);
    expect(performance.now() - start).toBeLessThan(60_000);
  }, 120_000);

  it.each([
    "generated/invoice.pdf",
    "generated/contract-libreoffice.pdf",
    "generated/contract-chromium.pdf",
    "generated/report-500-pages.pdf",
    "third-party/py-pdf/004-pdflatex-4-pages_pdflatex-4-pages.pdf",
    "third-party/py-pdf/011-google-doc-document_google-doc-document.pdf",
    "third-party/py-pdf/026-latex-multicolumn_multicolumn.pdf",
    "public-domain/irs-form-w9.pdf",
  ])(
    "%s: editing each line changes pixels only around it",
    (name) => {
      const engine = open(fixture(name));
      const before = engine.listTextLines(0).lines;
      const base = engine.renderPage(0, 1);
      const editable = before.filter((l) => l.editable && l.text.trim().length > 1);
      // At most 25 lines per file, spread over the page, to keep the test quick.
      const step = Math.max(1, Math.ceil(editable.length / 25));
      let edited = 0;
      for (let i = 0; i < editable.length; i += step) {
        const line = editable[i] as TextLineInfo;
        // Letters the font may not have, so some lines use the standard font.
        const replacement = `${line.text.trim().slice(0, -1)}Q~`;
        try {
          engine.editTextLine(0, line.id, line.text, replacement);
        } catch (err) {
          // A line in a box that clips it (a table cell) can't grow past the box.
          expect((err as Error).message).toMatch(/its end would be hidden/);
          continue;
        }
        const after = engine.listTextLines(0).lines;
        const found = after.filter((l) =>
          l.text.replace(/\s+/g, "").includes(replacement.replace(/\s+/g, "")),
        );
        expect(found.length, `${name}: "${replacement}"`).toBeGreaterThan(0);
        const box = found.reduce((r, l) => union(r, l.rect, 0), union(line.rect, line.rect, 0));
        const diff = changedOutside(base, engine.renderPage(0, 1), union(box, box, 2));
        expect(diff.outside, `${name}: "${line.text}"`).toBe(0);
        engine.undo();
        edited++;
      }
      expect(edited).toBeGreaterThan(0);
      expect(engine.listTextLines(0).lines.map(key)).toEqual(before.map(key));
    },
    60_000,
  );
});
