// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The lines of text on a page as MuPDF sees them (structured text).

import * as mupdf from "mupdf";
import type { FontStyle } from "./textFonts";
import type { Rect4 } from "./textGeometry";
import { MAX_GLYPHS } from "./textWalk";

const MAX_LINES = 20_000;

export interface PageChar {
  c: string;
  x: number;
  y: number;
  line: number;
  /** The box MuPDF gives it (page space), for checking it was really drawn. */
  box: Rect4;
  /** Its colour, as red, green and blue from 0 to 1. */
  color: [number, number, number];
}

export interface PageLine {
  text: string;
  bbox: Rect4;
  wmode: number;
  chars: PageChar[];
  size: number;
  fontName: string;
  style: FontStyle;
  color: [number, number, number];
  rtl: boolean;
  /** For a line read right to left: its text in reading order (worked out when it's judged). */
  logical?: string;
}

/** The lines of text in a page's own content (not annotations or form fields). */
export function contentLines(page: mupdf.PDFPage): PageLine[] {
  const list = new mupdf.DisplayList(page.getBounds());
  try {
    const device = new mupdf.DisplayListDevice(list);
    try {
      page.runPageContents(device, mupdf.Matrix.identity);
      device.close();
    } finally {
      device.destroy();
    }
    const stext = list.toStructuredText("preserve-whitespace");
    try {
      return readLines(stext);
    } finally {
      stext.destroy();
    }
  } finally {
    list.destroy();
  }
}

function readLines(stext: mupdf.StructuredText): PageLine[] {
  const lines: PageLine[] = [];
  let line: PageLine | null = null;
  let count = 0;
  stext.walk({
    beginLine(bbox, wmode) {
      line = {
        text: "",
        bbox: [bbox[0], bbox[1], bbox[2], bbox[3]],
        wmode,
        chars: [],
        size: 0,
        fontName: "",
        style: { serif: false, mono: false, bold: false, italic: false },
        color: [0, 0, 0],
        rtl: false,
      };
    },
    onChar(c, origin, font, size, quad, color, bidi) {
      const l = line as PageLine | null;
      if (!l || ++count > MAX_GLYPHS) {
        return;
      }
      if (l.chars.length === 0) {
        l.size = size;
        l.fontName = font.getName();
        l.style = {
          serif: font.isSerif(),
          mono: font.isMono(),
          bold: font.isBold(),
          italic: font.isItalic(),
        };
        l.color = rgb(color);
      }
      if (bidi % 2 === 1) {
        l.rtl = true;
      }
      l.text += c;
      const xs = [quad[0], quad[2], quad[4], quad[6]] as number[];
      const ys = [quad[1], quad[3], quad[5], quad[7]] as number[];
      l.chars.push({
        c,
        x: origin[0],
        y: origin[1],
        line: lines.length,
        box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
        color: rgb(color),
      });
    },
    endLine() {
      const l = line as PageLine | null;
      if (l && l.chars.length > 0 && lines.length < MAX_LINES) {
        lines.push(l);
      }
      line = null;
    },
  });
  return lines;
}

function rgb(color: readonly number[]): [number, number, number] {
  const clamp = (v: number) => Math.min(Math.max(Number.isFinite(v) ? v : 0, 0), 1);
  if (color.length === 3) {
    return [clamp(color[0] as number), clamp(color[1] as number), clamp(color[2] as number)];
  }
  if (color.length === 1) {
    const g = clamp(color[0] as number);
    return [g, g, g];
  }
  if (color.length === 4) {
    const [c, m, y, k] = color.map(clamp) as [number, number, number, number];
    return [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
  }
  return [0, 0, 0];
}
