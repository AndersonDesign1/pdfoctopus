// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Hebrew and Arabic in PDF to Word (word.ts). A PDF draws a line glyph by glyph where each one
// is seen, and MuPDF's writer writes them from left to right, so a line read from right to left
// came out backwards. `readingOrderOf` works out, from where the glyphs are, each such line in
// the order it's read, and lays it out again from left to right inside the same space; the
// writer then writes it the right way round. This is done before the writer sees the page, not
// to the text it wrote, because it joins the lines of some paragraphs and the breaks are lost.
//
// `rightToLeftWord` and `rightToLeftOpenDocument` then mark those paragraphs in the document as
// read from right to left, so they start at the right and punctuation goes on the correct side.

import * as mupdf from "mupdf";
import type { ReadingTools } from "./scripts";

/** Hebrew, Arabic and the other scripts read from right to left (as RTL in scripts.ts). */
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;
/** Arabic letters (as ARABIC in scripts.ts). */
const ARABIC = /[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\ufb50-\ufdff\ufe70-\ufeff]/;
/** Vowel points (as MARK in scripts.ts). */
const MARK = /[\u0591-\u05c7\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u08d3-\u08ff]/;

/** A glyph as it's drawn, in page space. */
interface Glyph {
  font: mupdf.Font;
  trm: mupdf.Matrix;
  gid: number;
  /** Its character, then any others it stands for (a ligature). */
  chars: number[];
  wmode: number;
}

interface Placed {
  glyph: Glyph;
  /** Which glyph of the page it is. */
  index: number;
  /** Along the line: where it starts and how wide it is. */
  at: number;
  width: number;
  marks: Placed[];
}

/** What to draw instead of the page's own glyphs, by their number on the page. */
export class LineChanges {
  constructor(
    /** Glyphs drawn as part of a line in `lines`, which are left out where they were. */
    private readonly taken: ReadonlySet<number>,
    /** Lines in reading order, by the number of the first of their glyphs drawn. */
    private readonly lines: ReadonlyMap<number, Glyph[]>,
  ) {}

  private next = 0;

  /**
   * The text to draw, in page space, for the next text of the page; undefined when it has no
   * changes. Texts must come in the order they came to `readingOrderOf`. The caller destroys it.
   */
  apply(text: mupdf.Text, ctm: mupdf.Matrix): mupdf.Text | undefined {
    const glyphs = glyphsOf(text, ctm);
    const first = this.next;
    this.next += glyphs.length;
    if (!glyphs.some((_glyph, i) => this.taken.has(first + i))) {
      return undefined;
    }
    const changed = new mupdf.Text();
    glyphs.forEach((glyph, i) => {
      if (!this.taken.has(first + i)) {
        show(changed, glyph);
      }
      for (const moved of this.lines.get(first + i) ?? []) {
        show(changed, moved);
      }
    });
    return changed;
  }
}

/**
 * Adds a glyph to a text. The other characters of a ligature go at its far end: at its start,
 * the writer would take the room up to the next glyph for a space.
 */
function show(text: mupdf.Text, glyph: Glyph): void {
  const { font, trm, gid, chars, wmode } = glyph;
  const width = gid >= 0 && wmode === 0 ? font.advanceGlyph(gid, 0) : 0;
  const end: mupdf.Matrix = [
    trm[0],
    trm[1],
    trm[2],
    trm[3],
    trm[4] + width * trm[0],
    trm[5] + width * trm[1],
  ];
  chars.forEach((char, i) => {
    text.showGlyph(font, i === 0 ? trm : end, i === 0 ? gid : -1, char, wmode);
  });
}

/**
 * A text with ligatures in it, in page space, with their other characters at their far ends (see
 * show); undefined for a text without any. PDFs from LaTeX draw "ff" as one glyph, and
 * "difference" came out as "diff erence". Also undefined when the font's widths aren't the ones the
 * text was set with (see setWithFontWidths): it's then written as it was. The caller destroys it.
 */
export function withLigaturesClosed(text: mupdf.Text, ctm: mupdf.Matrix): mupdf.Text | undefined {
  const glyphs = glyphsOf(text, ctm);
  if (!glyphs.some((glyph) => glyph.chars.length > 1)) {
    return undefined;
  }
  if (!setWithFontWidths(glyphs)) {
    return undefined;
  }
  const closed = new mupdf.Text();
  for (const glyph of glyphs) {
    show(closed, glyph);
  }
  return closed;
}

/** How far a glyph's width may be from the room it was given, in font sizes. */
const WIDTH_SLACK = 0.01;

/**
 * Whether a text's glyphs are as far apart as their font's own widths say. The writer finds the
 * spaces between words from each glyph's width in the PDF, which MuPDF.js can't read or pass on: a
 * text made again gets the font's instead. Where the two differ (a font that isn't in the file and
 * was replaced, say) words would run together or split. Most pairs must agree, not all: kerning
 * and the gaps between words move some.
 */
function setWithFontWidths(glyphs: readonly Glyph[]): boolean {
  const off: number[] = [];
  glyphs.forEach(({ font, trm, gid, wmode }, i) => {
    const next = glyphs[i + 1];
    const size = Math.hypot(trm[0], trm[1]);
    if (!next || gid < 0 || wmode !== 0 || size === 0) {
      return;
    }
    const along = ((next.trm[4] - trm[4]) * trm[0] + (next.trm[5] - trm[5]) * trm[1]) / size ** 2;
    off.push(Math.abs(along - font.advanceGlyph(gid, 0)));
  });
  off.sort((a, b) => a - b);
  return off.length > 0 && (off[Math.floor(off.length / 2)] as number) <= WIDTH_SLACK;
}

/** (MuPDF.js hands out one object for a font used by many glyphs, so none is destroyed here.) */
function glyphsOf(text: mupdf.Text, ctm: mupdf.Matrix): Glyph[] {
  const glyphs: Glyph[] = [];
  text.walk({
    showGlyph(font, trm, gid, unicode, wmode) {
      const last = glyphs.at(-1);
      // The other characters of a ligature have no glyph of their own.
      if (gid < 0 && last) {
        last.chars.push(unicode);
        return;
      }
      glyphs.push({ font, trm: mupdf.Matrix.concat(trm, ctm), gid, chars: [unicode], wmode });
    },
  });
  return glyphs;
}

const charOf = (glyph: Glyph) => {
  const code = glyph.chars[0] as number;
  return code > 0 && code <= 0x10_ff_ff ? String.fromCodePoint(code) : "\ufffd";
};

/**
 * The lines of a page with Hebrew or Arabic in them, in reading order. Undefined for a page
 * without any, which is told quickly.
 */
export function readingOrderOf(page: mupdf.Page, tools: ReadingTools): LineChanges | undefined {
  const structured = page.toStructuredText("");
  try {
    if (!RTL.test(structured.asText())) {
      return undefined;
    }
  } finally {
    structured.destroy();
  }
  const glyphs: Glyph[] = [];
  const add = (text: mupdf.Text, ctm: mupdf.Matrix) => glyphs.push(...glyphsOf(text, ctm));
  const release = (...objects: { destroy(): void }[]) => {
    for (const object of objects) {
      object.destroy();
    }
  };
  // The same texts, in the same order, as toWordDevice passes on.
  const device = new mupdf.Device({
    fillText: (text, ctm, colorspace) => {
      add(text, ctm);
      release(text, colorspace);
    },
    strokeText: (text, stroke, ctm, colorspace) => {
      add(text, ctm);
      release(text, stroke, colorspace);
    },
    clipText: (text, ctm) => {
      add(text, ctm);
      release(text);
    },
    clipStrokeText: (text, stroke, ctm) => {
      add(text, ctm);
      release(text, stroke);
    },
    ignoreText: (text, ctm) => {
      add(text, ctm);
      release(text);
    },
  });
  try {
    // As in WordWriter: a damaged page gives what could be read.
    try {
      page.run(device, mupdf.Matrix.identity);
    } catch {}
    device.close();
  } finally {
    device.destroy();
  }
  const taken = new Set<number>();
  const lines = new Map<number, Glyph[]>();
  for (const line of linesOf(glyphs)) {
    if (!line.some((p) => RTL.test(charOf(p.glyph)))) {
      continue;
    }
    const all = line.flatMap((p) => [p, ...p.marks]);
    for (const p of all) {
      taken.add(p.index);
    }
    lines.set(Math.min(...all.map((p) => p.index)), inReadingOrder(line, tools));
  }
  return new LineChanges(taken, lines);
}

/** The page's glyphs as lines, each from left to right as seen, with marks on their letters. */
function linesOf(glyphs: Glyph[]): Placed[][] {
  // Along its line and across lines, for text at the same angle.
  const byAngle = new Map<number, { placed: Placed; across: number; size: number }[]>();
  glyphs.forEach((glyph, index) => {
    const [a, b, , , e, f] = glyph.trm;
    const size = Math.hypot(a, b);
    if (!(size > 0) || glyph.wmode !== 0) {
      return;
    }
    const [ux, uy] = [a / size, b / size];
    const angle = Math.round((Math.atan2(uy, ux) * 180) / Math.PI);
    const width = glyph.gid >= 0 ? glyph.font.advanceGlyph(glyph.gid, 0) * size : 0;
    const placed = { glyph, index, at: e * ux + f * uy, width, marks: [] };
    const entry = { placed, across: f * ux - e * uy, size };
    byAngle.set(angle, [...(byAngle.get(angle) ?? []), entry]);
  });
  const lines: Placed[][] = [];
  for (const entries of byAngle.values()) {
    entries.sort((p, q) => p.across - q.across);
    for (let i = 0; i < entries.length; ) {
      const row = [entries[i] as (typeof entries)[number]];
      for (i++; i < entries.length; i++) {
        const last = row.at(-1) as (typeof entries)[number];
        const entry = entries[i] as (typeof entries)[number];
        if (entry.across - last.across > 0.2 * Math.min(entry.size, last.size)) {
          break;
        }
        row.push(entry);
      }
      lines.push(...splitRow(row));
    }
  }
  return lines;
}

/** One row of the page as lines: columns and table cells, a wide gap apart, are separate. */
function splitRow(row: { placed: Placed; size: number }[]): Placed[][] {
  row.sort((p, q) => p.placed.at - q.placed.at || p.placed.index - q.placed.index);
  const marks = row.filter((p) => MARK.test(charOf(p.placed.glyph)));
  const letters = row.filter((p) => !MARK.test(charOf(p.placed.glyph)));
  const lines: Placed[][] = [];
  let line: Placed[] = [];
  let end = 0;
  for (const { placed, size } of letters) {
    const last = line.at(-1);
    // Drawn twice in the same place, to look bold or with an outline: once is enough.
    if (
      last &&
      placed.at - last.at < 0.1 * size &&
      placed.glyph.gid === last.glyph.gid &&
      placed.glyph.chars[0] === last.glyph.chars[0]
    ) {
      last.marks.push({ ...placed, glyph: { ...placed.glyph, chars: [] } });
      continue;
    }
    if (last && placed.at - end > 2 * size) {
      lines.push(line);
      line = [];
    }
    line.push(placed);
    end = line.length === 1 ? placed.at + placed.width : Math.max(end, placed.at + placed.width);
  }
  if (line.length > 0) {
    lines.push(line);
  }
  // A vowel point goes with the letter it's drawn over.
  for (const { placed } of marks) {
    let nearest: Placed | undefined;
    let distance = Number.POSITIVE_INFINITY;
    const middle = placed.at + placed.width / 2;
    for (const letter of lines.flat()) {
      const away = Math.abs(letter.at + letter.width / 2 - middle);
      if (away < distance && charOf(letter.glyph).trim()) {
        nearest = letter;
        distance = away;
      }
    }
    nearest?.marks.push(placed);
  }
  return lines;
}

/**
 * The order a line's characters, given as they're drawn from left to right, are read in, for
 * copying its text out. Unlike `toLogical` it always gives an answer, the likeliest one, and in
 * a line that starts and ends in left-to-right text it turns only the right-to-left words round.
 * `order` has positions in `visual`, `chars` the characters there (brackets mirrored), and
 * `leftToRight` says which positions in `visual` are read from left to right.
 */
export function readingOrder(
  visual: string[],
  { bidiClass, levels, reorder }: ReadingTools,
): {
  order: number[];
  chars: string[];
  leftToRight: boolean[];
} {
  const order = visual.map((_ch, i) => i);
  const chars = [...visual];
  const leftToRight = visual.map(() => true);
  const strong = order.filter((i) => ["L", "R"].includes(bidiClass(visual[i] as string)));
  const isRight = (i: number) => bidiClass(visual[i] as string) === "R";
  const turn = (from: number, to: number) => {
    const part = visual.slice(from, to);
    const lv = levels(part);
    // The positions, reordered as the characters are.
    const positions = part.map((_ch, i) => String.fromCodePoint(0x1_00_00 + i));
    const read = reorder(positions, lv).map((p) => (p.codePointAt(0) as number) - 0x1_00_00);
    reorder(part, lv).forEach((ch, i) => {
      chars[from + i] = ch;
      order[from + i] = from + (read[i] as number);
    });
    lv.forEach((level, i) => {
      leftToRight[from + i] = level === 2;
    });
  };
  if (!strong.some(isRight)) {
    return { order, chars, leftToRight };
  }
  if (isRight(strong[0] as number) || isRight(strong.at(-1) as number)) {
    turn(0, visual.length);
  } else {
    for (let s = 0; s < strong.length; s++) {
      if (!isRight(strong[s] as number)) {
        continue;
      }
      const from = strong[s] as number;
      while (s + 1 < strong.length && isRight(strong[s + 1] as number)) {
        s++;
      }
      turn(from, (strong[s] as number) + 1);
    }
  }
  return { order, chars, leftToRight };
}

/** A line's glyphs in the order they're read, laid out from its left end in that order. */
function inReadingOrder(line: Placed[], tools: ReadingTools): Glyph[] {
  const { order, chars, leftToRight } = readingOrder(
    line.map((p) => charOf(p.glyph)),
    tools,
  );
  const get = (i: number) => line[i] as Placed;
  /** The space between a glyph and the one to its right. */
  const gap = (i: number) => {
    const next = line[i + 1];
    return next ? next.at - (get(i).at + get(i).width) : 0;
  };
  const glyphs: Glyph[] = [];
  let at = get(0).at;
  order.forEach((i, k) => {
    const previous = order[k - 1];
    if (previous !== undefined) {
      if (previous === i - 1) {
        at += gap(previous);
      } else {
        at += leftToRight[i] && !leftToRight[previous] ? gap(previous - 1) : gap(i);
      }
    }
    const placed = get(i);
    for (const part of [placed, ...placed.marks]) {
      if (part.glyph.chars.length === 0) {
        continue;
      }
      const by = at - placed.at;
      const [a, b, c, d, e, f] = part.glyph.trm;
      const size = Math.hypot(a, b);
      const trm: mupdf.Matrix = [a, b, c, d, e + (by * a) / size, f + (by * b) / size];
      const codes =
        part === placed
          ? [...plainLetters(chars[k] as string)].map((ch) => ch.codePointAt(0) as number)
          : part.glyph.chars.slice(0, 1);
      glyphs.push({ ...part.glyph, trm, chars: [...codes, ...part.glyph.chars.slice(1)] });
    }
    at += placed.width;
  });
  return glyphs;
}

/** The letters themselves, not the shapes they take in a word, which a word processor picks. */
const plainLetters = (ch: string) => (ARABIC.test(ch) ? ch.normalize("NFKC") : ch);

// ---------------------------------------------------------------------------------------------
// The document

/** Whether a paragraph's XML has more letters read from right to left than from left to right. */
function readsRightToLeft(xml: string): boolean {
  const text = xml
    .replace(/<[^>]+>/g, "")
    .replace(/&#x([\da-f]+);/gi, (_whole, hex: string) => safeChar(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_whole, code: string) => safeChar(Number(code)))
    .replace(/&\w+;/g, "");
  let balance = 0;
  for (const ch of text) {
    if (RTL.test(ch)) {
      balance++;
    } else if (/\p{L}/u.test(ch)) {
      balance--;
    }
  }
  return balance > 0;
}

const safeChar = (code: number) => (code <= 0x10_ff_ff ? String.fromCodePoint(code) : "");

/** A paragraph's opening tag, and what follows up to the next paragraph's start or end. */
const paragraphs = (tag: string) =>
  new RegExp(`(<${tag}(?: [^>]*[^>/])?>)((?:(?!</?${tag}[ />])[\\s\\S])*)`, "g");

/**
 * Marks the paragraphs of a Word text part that are read from right to left (`w:bidi`), and
 * the runs in them (`w:rtl`). Word uses separate settings for the font, bold and italics of
 * such runs, so those are given too. In such a paragraph Word's "left" means the right.
 */
export function rightToLeftWord(xml: string): string {
  return xml.replace(paragraphs("w:p"), (whole, open: string, inside: string) => {
    if (!readsRightToLeft(inside)) {
      return whole;
    }
    const sides: Record<string, string> = { left: "right", right: "left" };
    const marked = /^\s*<w:pPr>/.test(inside)
      ? inside
          .replace("<w:pPr>", "<w:pPr><w:bidi/>")
          .replace(
            /(<w:jc w:val=")(left|right)"/,
            (_jc, jc: string, side: string) => `${jc}${sides[side]}"`,
          )
      : `<w:pPr><w:bidi/></w:pPr>${inside}`;
    return (
      open +
      marked.replace(/<w:rPr>([\s\S]*?)<\/w:rPr>/g, (_run, properties: string) => {
        const both = properties
          .replace(/(<w:rFonts w:ascii="([^"]*)"[^>]*?)\/>/, '$1 w:cs="$2"/>')
          .replace("<w:b/>", "<w:b/><w:bCs/>")
          .replace("<w:i/>", "<w:i/><w:iCs/>");
        return `<w:rPr>${both}<w:rtl/></w:rPr>`;
      })
    );
  });
}

/**
 * The same for an OpenDocument text part, after withoutWordMarkup: such paragraphs get a style
 * read from right to left, and the text styles also give their settings for these scripts.
 */
export function rightToLeftOpenDocument(xml: string): string {
  const used = new Map<string, string>();
  const text = xml.replace(paragraphs("text:p"), (whole, open: string, inside: string) => {
    if (!readsRightToLeft(inside)) {
      return whole;
    }
    const align = /text:style-name="align\.(\w+)"/.exec(open)?.[1] ?? "start";
    const name = `rtl.${align}`;
    used.set(name, align);
    return `<text:p text:style-name="${name}">${inside}`;
  });
  if (used.size === 0) {
    return xml;
  }
  const end = "</office:automatic-styles>";
  const styles = [...used].map(
    ([name, align]) =>
      `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="Standard"><style:paragraph-properties fo:text-align="${align}" style:writing-mode="rl-tb"/></style:style>`,
  );
  return text
    .replace(
      /<style:text-properties style:font-name="([^"]*)"([^>]*?)\s*\/>/g,
      (_whole, font, rest) => {
        const complex = (rest as string).replace(
          /\bfo:font-(size|weight|style)=/g,
          "style:font-$1-complex=",
        );
        return `<style:text-properties style:font-name="${font}"${rest} style:font-name-complex="${font}"${complex}/>`;
      },
    )
    .replace(end, `${styles.join("")}${end}`);
}
