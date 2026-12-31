// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Large PDFs for the performance checks, written byte by byte (no PDF library), so the tests
// need no big files in the repository. Each page has a few lines of text and, optionally, a
// picture of pseudo-random pixels (which doesn't compress, so the file is as big as asked).

import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

export interface BigPdfOptions {
  pages: number;
  /** A picture on every page, `width` × `height` RGB pixels. */
  image?: { width: number; height: number };
}

/** Deterministic noise (xorshift32), so every run makes the same file. */
function noise(length: number, seed: number): Buffer {
  const out = Buffer.alloc(length);
  let x = seed | 1;
  for (let i = 0; i < length; i += 4) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    // The last word may be cut short: write only the bytes that fit.
    for (let b = 0; b < 4 && i + b < length; b++) {
      out[i + b] = (x >>> (b * 8)) & 0xff;
    }
  }
  return out;
}

const LINES = [
  "The quick brown fox jumps over the lazy dog. Pack my box with five dozen liquor jugs.",
  "Sphinx of black quartz, judge my vow. How vexingly quick daft zebras jump!",
  "The five boxing wizards jump quickly. Jackdaws love my big sphinx of quartz.",
];

/** A PDF with `options.pages` letter-size pages, as bytes. */
export function bigPdf(options: BigPdfOptions): Buffer {
  const chunks: Buffer[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (data: Buffer | string) => {
    const buffer = typeof data === "string" ? Buffer.from(data, "latin1") : data;
    chunks.push(buffer);
    length += buffer.length;
  };
  const object = (num: number, body: string, stream?: Buffer) => {
    offsets[num] = length;
    push(`${num} 0 obj\n${body}\n`);
    if (stream) {
      push("stream\n");
      push(stream);
      push("\nendstream\n");
    }
    push("endobj\n");
  };

  const { pages, image } = options;
  // 1: catalog, 2: page tree, 3: font, then per page: page, content (and picture).
  const per = image ? 3 : 2;
  const pageNum = (i: number) => 4 + i * per;
  push("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  const kids = Array.from({ length: pages }, (_, i) => `${pageNum(i)} 0 R`).join(" ");
  object(2, `<< /Type /Pages /Count ${pages} /Kids [${kids}] >>`);
  object(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (let i = 0; i < pages; i++) {
    const num = pageNum(i);
    const resources = image
      ? `<< /Font << /F1 3 0 R >> /XObject << /Im1 ${num + 2} 0 R >> >>`
      : "<< /Font << /F1 3 0 R >> >>";
    object(
      num,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources ${resources} /Contents ${num + 1} 0 R >>`,
    );
    let text = `BT /F1 28 Tf 72 720 Td (Page ${i + 1}) Tj ET\n`;
    for (let line = 0; line < 30; line++) {
      text += `BT /F1 10 Tf 72 ${680 - line * 14} Td (${LINES[line % LINES.length]}) Tj ET\n`;
    }
    if (image) {
      text += "q 468 0 0 200 72 40 cm /Im1 Do Q\n";
    }
    const content = deflateSync(Buffer.from(text, "latin1"));
    object(num + 1, `<< /Length ${content.length} /Filter /FlateDecode >>`, content);
    if (image) {
      const pixels = noise(image.width * image.height * 3, i + 1);
      object(
        num + 2,
        `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} ` +
          `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${pixels.length} >>`,
        pixels,
      );
    }
  }
  const count = 4 + pages * per;
  const xref = length;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n++) {
    push(`${String(offsets[n]).padStart(10, "0")} 00000 n \n`);
  }
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(chunks, length);
}

/** Write a big PDF to `path` and return the path. */
export function writeBigPdf(path: string, options: BigPdfOptions): string {
  writeFileSync(path, bigPdf(options));
  return path;
}
