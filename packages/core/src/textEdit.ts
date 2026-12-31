// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Editing a line of text in place (Phase 6, step 1).
//
// MuPDF finds the lines of text on a page (structured text). The page's content stream is
// parsed here (contentStream.ts) and followed operator by operator, keeping the text state and
// transformation, to work out where every glyph it draws lands. Glyphs are matched to MuPDF's
// characters by position, which ties each line to the operators that draw it.
//
// An edit replaces only those operators. The first draws the new text, in the same font (or a
// standard font when the page's font lacks a character), from the same place, with the same
// colour, size and spacing, since everything else in the stream is left as it is. The others
// become a bare move ("[n] TJ") the length of what they drew, so any text after them in the
// same text object stays exactly where it was. Every other byte of the stream is unchanged.
//
// When anything is uncertain, the line is refused with a reason rather than risk the page.

import * as mupdf from "mupdf";
import { copyContainer } from "./annotationObjects";
import type { Operand, Operation } from "./contentStream";
import {
  ContentStreamError,
  formatName,
  formatNumber,
  hexString,
  parseContentStreams,
} from "./contentStream";
import {
  ARABIC,
  BIDI_CONTROL,
  CJK,
  isArabicForm,
  isolatedForm,
  isolatedLetter,
  needsShaping,
  RTL,
  shapeArabic,
  toLogical,
  toVisual,
  unshapeArabic,
} from "./scripts";
import type { FontInfo, FontStyle, StandardFont } from "./textFonts";
import {
  loadFont,
  readableFontName,
  standardFontFor,
  standardFontInfo,
  standardFontObject,
} from "./textFonts";
import { MAX_LINE_TEXT } from "./textLimits";

export type Matrix6 = [number, number, number, number, number, number];
export type Rect4 = [number, number, number, number];

/** A line of text on a page, as the Edit text tool shows it. */
export interface TextLineInfo {
  /** Its position in the page's list; pass it back with `text` to edit it. */
  id: number;
  text: string;
  /** Its box in points from the page's top-left corner as shown. */
  rect: Rect4;
  /** Which way it reads as shown: 0 is left to right, upright; 90 is downwards; and so on. */
  rotation: 0 | 90 | 180 | 270;
  /** Font size in points as shown. */
  size: number;
  /** The font's name, e.g. "DejaVu Sans Bold". */
  font: string;
  bold: boolean;
  italic: boolean;
  serif: boolean;
  mono: boolean;
  /** Text colour as red, green and blue from 0 to 1. */
  color: [number, number, number];
  /** "rtl" for a line read right to left (Hebrew, Arabic): `text` is then in reading order. */
  direction: "ltr" | "rtl";
  /** Whether it can be edited, and if not, why not (in plain words). */
  editable: boolean;
  reason: string | null;
}

/** What an edit will do, worked out before it's made, so the user can be warned. */
export interface TextEditCheck {
  /** The font the new text will use, as people would name it. */
  font: string;
  /** Set when the line's own font lacks characters: the standard font used instead. */
  fallback: string | null;
  /** The characters the line's own font doesn't have. */
  missing: string[];
  /** The new text runs into the next thing on the line or off the page. */
  tooWide: boolean;
  /** The line used more than one font or size; the new text uses the first one. */
  mixedFonts: boolean;
  /** Width of the new text and the room it has, in points. */
  width: number;
  room: number;
}

/** Caps, so a hostile page can't make analysis take for ever. */
const MAX_STREAMS = 1000;
const MAX_STREAM_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;
const MAX_GLYPHS = 400_000;
const MAX_LINES = 20_000;
const MAX_STATE_DEPTH = 256;
const MAX_MARKS = 50_000;

// ---------------------------------------------------------------------------------------------
// Matrices

const IDENTITY: Matrix6 = [1, 0, 0, 1, 0, 0];

/** The colour space each device colour operator selects (and a later sc/scn then uses). */
const DEVICE_SPACE: Record<string, string> = {
  g: "/DeviceGray cs",
  rg: "/DeviceRGB cs",
  k: "/DeviceCMYK cs",
};

export function mul(a: Matrix6, b: Matrix6): Matrix6 {
  return [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4],
    a[4] * b[1] + a[5] * b[3] + b[5],
  ];
}

export function apply(m: Matrix6, x: number, y: number): [number, number] {
  return [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
}

function finiteMatrix(m: readonly number[]): boolean {
  return m.length === 6 && m.every((v) => Number.isFinite(v) && Math.abs(v) < 1e7);
}

/** Which way a text rendering matrix reads as shown, or null if it's skewed or mirrored. */
export function readingRotation(m: Matrix6): 0 | 90 | 180 | 270 | null {
  const [a, b, c, d] = m;
  const size = Math.max(Math.hypot(a, b), Math.hypot(c, d));
  if (!(size > 0)) {
    return null;
  }
  const eps = 1e-3 * size;
  // Device space has y going down, so upright text has a > 0 and d < 0.
  if (Math.abs(b) <= eps && Math.abs(c) <= eps) {
    if (a > 0 && d < 0) {
      return 0;
    }
    if (a < 0 && d > 0) {
      return 180;
    }
    return null;
  }
  if (Math.abs(a) <= eps && Math.abs(d) <= eps) {
    if (b > 0 && c > 0) {
      return 90;
    }
    if (b < 0 && c < 0) {
      return 270;
    }
  }
  return null;
}

/**
 * Whether a path's points (in order) are an upright rectangle as shown: four corners (a fifth
 * back at the start is allowed), each side straight across or straight down.
 */
export function uprightRectangle(points: readonly (readonly [number, number])[]): boolean {
  const eps = 1e-3;
  const pts = [...points];
  const [fx, fy] = pts[0] ?? [0, 0];
  const last = pts.at(-1);
  if (pts.length === 5 && last && Math.abs(last[0] - fx) < eps && Math.abs(last[1] - fy) < eps) {
    pts.pop();
  }
  if (pts.length !== 4) {
    return false;
  }
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = pts[i] as [number, number];
    const [bx, by] = pts[(i + 1) % 4] as [number, number];
    const across = Math.abs(ay - by) < eps && Math.abs(ax - bx) >= eps;
    const down = Math.abs(ax - bx) < eps && Math.abs(ay - by) >= eps;
    if (!across && !down) {
      return false;
    }
    // Sides alternate: across, down, across, down (or the other way).
    const cy = (pts[(i + 2) % 4] as [number, number])[1];
    const nextAcross = Math.abs(by - cy) < eps;
    if (across === nextAcross) {
      return false;
    }
  }
  return true;
}

/** A point in a frame where x runs along the text and y across it, for a reading rotation. */
export function toFrame(rotation: number, x: number, y: number): [number, number] {
  switch (rotation) {
    case 90:
      return [y, -x];
    case 180:
      return [-x, -y];
    case 270:
      return [-y, x];
    default:
      return [x, y];
  }
}

/** A point in a line's frame back in page space (the reverse of toFrame). */
function fromFrame(rotation: number, x: number, y: number): [number, number] {
  switch (rotation) {
    case 90:
      return [-y, x];
    case 180:
      return [-x, -y];
    case 270:
      return [y, -x];
    default:
      return [x, y];
  }
}

/** A box in a line's frame back in page space. */
export function rectFromFrame(rotation: number, r: Rect4): Rect4 {
  const [ax, ay] = fromFrame(rotation, r[0], r[1]);
  const [bx, by] = fromFrame(rotation, r[2], r[3]);
  return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
}

export function rectToFrame(rotation: number, r: Rect4): Rect4 {
  const [ax, ay] = toFrame(rotation, r[0], r[1]);
  const [bx, by] = toFrame(rotation, r[2], r[3]);
  return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
}

function intersect(a: Rect4 | null, b: Rect4): Rect4 {
  if (!a) {
    return b;
  }
  return [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
}

export function contains(outer: Rect4, inner: Rect4, slack: number): boolean {
  return (
    inner[0] >= outer[0] - slack &&
    inner[1] >= outer[1] - slack &&
    inner[2] <= outer[2] + slack &&
    inner[3] <= outer[3] + slack
  );
}

export function overlaps(a: Rect4, b: Rect4): boolean {
  return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
}

// ---------------------------------------------------------------------------------------------
// The page's lines, as MuPDF sees them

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

// ---------------------------------------------------------------------------------------------
// Following the content stream

export interface Place {
  stream: number;
  start: number;
  end: number;
}

export interface Glyph {
  op: ShowOp;
  code: number;
  text: string;
  /** Where it's drawn (its origin) and where the next glyph would go, in page space. */
  x: number;
  y: number;
  ex: number;
  ey: number;
  /** The line it was matched to, or -1. */
  line: number;
}

/** One step of a text-showing operator: a glyph, or a move in a TJ array. Each moves `tx`. */
export type Item = { glyph: Glyph; bytes: Uint8Array; tx: number } | { value: number; tx: number };

export interface Marked {
  begin: Place;
  end: Place | null;
  actualText: boolean;
  ops: ShowOp[];
}

export interface ShowOp extends Place {
  op: string;
  operands: Operand[];
  font: FontInfo | null;
  fontResource: string | null;
  fs: number;
  tc: number;
  tw: number;
  th: number;
  ts: number;
  tr: number;
  /**
   * The operators that set how it's painted (fill colour, stroke colour, render mode), as text
   * ready to write, or null when they couldn't be read back (an odd operand).
   */
  paint: string | null;
  /** Text rendering matrix where the op starts drawing (after any line move), or null. */
  trm: Matrix6 | null;
  /** The text line matrix where the op starts (after any line move), and how far along the line
   * from it (in text space) the op starts drawing: the text matrix is that far along it. */
  tlm: Matrix6;
  lineX: number;
  /** Text space to page space, without the text matrix (the CTM and the page's transform). */
  device: Matrix6;
  /** How far it moves along the line, in text space. */
  advance: number;
  glyphs: Glyph[];
  /** What it shows, in order: glyphs (with their code's bytes) and TJ moves. */
  items: Item[];
  clip: Rect4 | null;
  /** Clipped by a shape that isn't an upright rectangle (`clip` is only its bounding box). */
  clipShaped: boolean;
  textClip: boolean;
  marked: Marked[];
  /** False when where it draws isn't known (an unreadable font, an unknown position). */
  known: boolean;
}

interface State {
  ctm: Matrix6;
  clip: Rect4 | null;
  /** Clipped by a shape that isn't an upright rectangle (`clip` is only its bounding box). */
  clipShaped: boolean;
  textClip: boolean;
  font: FontInfo | null;
  fontResource: string | null;
  fs: number;
  tc: number;
  tw: number;
  th: number;
  tl: number;
  tr: number;
  ts: number;
  /** Fill and stroke colour as operators ("" while never set, null when unreadable), and the
   * colour space chosen by cs/CS that sc/scn go with. */
  fill: string | null;
  fillCs: string;
  stroke: string | null;
  strokeCs: string;
}

/** Operands as text for writing back: numbers and names only (what colours are made of). */
function operandText(operands: Operand[]): string | null {
  const parts: string[] = [];
  for (const o of operands) {
    if (o.kind === "number" && Number.isFinite(o.value)) {
      parts.push(formatNumber(o.value));
    } else if (o.kind === "name") {
      parts.push(formatName(o.value));
    } else {
      return null;
    }
  }
  return parts.join(" ");
}

export class Unreadable extends Error {}

function num(o: Operand | undefined): number {
  if (o?.kind !== "number" || !Number.isFinite(o.value)) {
    throw new Unreadable("");
  }
  return o.value;
}

function nums(op: Operation, count: number): number[] {
  if (op.operands.length !== count) {
    throw new Unreadable("");
  }
  return op.operands.map(num);
}

/** Everything known about one page's text, for listing its lines and editing one. */
export interface PageAnalysis {
  /** Lines as listed: MuPDF's lines, with parts drawn by one operator joined up. */
  lines: PageLine[];
  /** MuPDF's lines as it found them, and which listed line each is part of. */
  raw: PageLine[];
  groupOf: number[];
  infos: TextLineInfo[];
  /** The show ops that draw each line (for editable lines). */
  lineOps: Map<number, ShowOp[]>;
  streams: { object: mupdf.PDFObject; bytes: Uint8Array }[];
  bounds: Rect4;
  /** Why nothing on the page can be edited, or null. */
  problem: string | null;
  /** The page's font resources: name to BaseFont. */
  fontNames: Map<string, string>;
  /** Every glyph the page's content draws, with the listed line it's part of (or -1). */
  glyphs: Glyph[];
  /** Boxes of what else is drawn (shapes, lines, images, form XObjects), and whether some were
   * left out because there were too many. */
  marks: Rect4[];
  marksFull: boolean;
  /** The page's paragraphs, worked out when first asked for (paragraphs.ts). */
  paragraphs?: unknown;
}

/** Read a page's text and work out which lines can be edited. */
export function analysePage(pdf: mupdf.PDFDocument, index: number): PageAnalysis {
  const page = pdf.loadPage(index);
  try {
    const pageBox = page.getBounds();
    const bounds: Rect4 = [pageBox[0], pageBox[1], pageBox[2], pageBox[3]];
    const transform = page.getTransform() as Matrix6;
    const raw = contentLines(page);
    const pageObj = pdf.findPage(index);
    const resources = pageObj.getInheritable("Resources");
    const analysis: PageAnalysis = {
      lines: raw,
      raw,
      groupOf: raw.map((_, i) => i),
      infos: [],
      lineOps: new Map(),
      streams: [],
      bounds,
      problem: null,
      fontNames: new Map(),
      glyphs: [],
      marks: [],
      marksFull: false,
    };
    const fonts = resources.isDictionary() ? resources.get("Font") : null;
    if (fonts?.isDictionary()) {
      fonts.forEach((_, name) => {
        const font = fonts.get(String(name));
        const base = font.isDictionary() ? font.get("BaseFont") : null;
        analysis.fontNames.set(String(name), base?.isName() ? base.asName() : "");
      });
    }
    let walk: Walk | null = null;
    try {
      analysis.streams = readStreams(pageObj);
      walk = new Walk(resources.isDictionary() ? resources : null, transform);
      const parsed = parseContentStreams(analysis.streams.map((s) => s.bytes));
      for (const { operation, stream } of parsed) {
        walk.step(operation, stream);
      }
    } catch (err) {
      if (!(err instanceof Unreadable || err instanceof ContentStreamError)) {
        throw err;
      }
      analysis.problem =
        err instanceof Unreadable && err.message
          ? err.message
          : "This page's drawing instructions couldn't be read, so its text can't be edited.";
      walk = null;
    }
    if (walk) {
      matchGlyphs(walk.glyphs, raw);
      const merged = mergeLines(raw, walk.ops);
      analysis.lines = merged.lines;
      analysis.groupOf = merged.groupOf;
      for (const g of walk.glyphs) {
        if (g.line >= 0) {
          g.line = merged.groupOf[g.line] as number;
        }
      }
      analysis.glyphs = walk.glyphs;
      analysis.marks = [...walk.marks, ...walk.forms];
      analysis.marksFull = walk.marksFull;
    }
    const lines = analysis.lines;
    const stacked = verticalStacks(lines);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] as PageLine;
      const verdict = analysis.problem
        ? { reason: analysis.problem, ops: [] }
        : judgeLine(walk as Walk, lines, i, stacked);
      if (verdict.reason === null) {
        analysis.lineOps.set(i, verdict.ops);
      }
      analysis.infos.push(describeLine(line, i, bounds, verdict.reason, verdict.ops));
    }
    return analysis;
  } finally {
    page.destroy();
  }
}

/**
 * The glyphs a page's content draws now, from its operators alone (no MuPDF text), or null if
 * the content can't be followed. Used to check an edit left every other glyph where it was.
 */
export function drawnGlyphs(pdf: mupdf.PDFDocument, index: number): Glyph[] | null {
  const page = pdf.loadPage(index);
  try {
    const pageObj = pdf.findPage(index);
    const resources = pageObj.getInheritable("Resources");
    const walk = new Walk(
      resources.isDictionary() ? resources : null,
      page.getTransform() as Matrix6,
    );
    const streams = readStreams(pageObj);
    for (const { operation, stream } of parseContentStreams(streams.map((s) => s.bytes))) {
      walk.step(operation, stream);
    }
    return walk.glyphs;
  } catch (err) {
    if (err instanceof Unreadable || err instanceof ContentStreamError) {
      return null;
    }
    throw err;
  } finally {
    page.destroy();
  }
}

export function readStreams(
  pageObj: mupdf.PDFObject,
): { object: mupdf.PDFObject; bytes: Uint8Array }[] {
  const contents = pageObj.get("Contents");
  const objects: mupdf.PDFObject[] = [];
  if (contents.isArray()) {
    if (contents.length > MAX_STREAMS) {
      throw new Unreadable("This page has too many content streams to edit.");
    }
    for (let i = 0; i < contents.length; i++) {
      objects.push(contents.get(i));
    }
  } else if (!contents.isNull()) {
    objects.push(contents);
  }
  let total = 0;
  return objects.map((object) => {
    if (!object.isStream()) {
      throw new Unreadable("This page's content can't be read, so its text can't be edited.");
    }
    const buffer = object.readStream();
    try {
      const bytes = buffer.asUint8Array().slice();
      total += bytes.length;
      if (bytes.length > MAX_STREAM_BYTES || total > MAX_TOTAL_BYTES) {
        throw new Unreadable("This page's content is too large to edit.");
      }
      return { object, bytes };
    } finally {
      buffer.destroy();
    }
  });
}

/** Follows a page's operators, recording each text-showing operator and its glyphs. */
export class Walk {
  readonly ops: ShowOp[] = [];
  readonly glyphs: Glyph[] = [];
  /** Boxes (in page space) of form XObjects drawn on the page. */
  readonly forms: Rect4[] = [];
  /** Boxes (in page space) of everything else drawn that isn't text: shapes, lines, images. */
  readonly marks: Rect4[] = [];
  /** Set when there were too many to keep. */
  marksFull = false;
  private state: State = {
    ctm: IDENTITY,
    clip: null,
    clipShaped: false,
    textClip: false,
    font: null,
    fontResource: null,
    fs: 0,
    tc: 0,
    tw: 0,
    th: 1,
    tl: 0,
    tr: 0,
    ts: 0,
    fill: "",
    fillCs: "",
    stroke: "",
    strokeCs: "",
  };
  private readonly stack: State[] = [];
  private tm: Matrix6 = IDENTITY;
  private tlm: Matrix6 = IDENTITY;
  /** How far the text matrix is along the line from the text line matrix, in text space. */
  private lineX = 0;
  /** Whether the text matrix is known (it isn't after text in an unreadable font). */
  private tmKnown = true;
  private inText = false;
  private clipInText = false;
  private path: Rect4 | null = null;
  private pathBroken = false;
  /** The current path's points in page space, while it could still be an upright rectangle. */
  private pathPoints: [number, number][] = [];
  /** False once the path has a curve, a second part, or more points than a rectangle. */
  private pathRect = true;
  private pendingClip = false;
  private readonly marked: Marked[] = [];
  private readonly fonts = new Map<string, FontInfo | null>();

  constructor(
    private readonly resources: mupdf.PDFObject | null,
    private readonly page: Matrix6,
  ) {}

  private device(): Matrix6 {
    return mul(this.state.ctm, this.page);
  }

  step(op: Operation, stream: number): void {
    const s = this.state;
    switch (op.op) {
      case "q":
        if (this.stack.length >= MAX_STATE_DEPTH) {
          throw new Unreadable("This page's content is nested too deeply to edit.");
        }
        this.stack.push({ ...s });
        break;
      case "Q":
        this.state = this.stack.pop() ?? this.state;
        break;
      case "cm": {
        const m = nums(op, 6) as Matrix6;
        if (!finiteMatrix(m)) {
          throw new Unreadable("");
        }
        s.ctm = mul(m, s.ctm);
        break;
      }
      case "BT":
        this.inText = true;
        this.tm = IDENTITY;
        this.tlm = IDENTITY;
        this.lineX = 0;
        this.tmKnown = true;
        this.clipInText = false;
        break;
      case "ET":
        this.inText = false;
        if (this.clipInText) {
          s.textClip = true;
        }
        break;
      case "Tc":
        s.tc = nums(op, 1)[0] as number;
        break;
      case "Tw":
        s.tw = nums(op, 1)[0] as number;
        break;
      case "Tz":
        s.th = (nums(op, 1)[0] as number) / 100;
        break;
      case "TL":
        s.tl = nums(op, 1)[0] as number;
        break;
      case "Ts":
        s.ts = nums(op, 1)[0] as number;
        break;
      case "Tr":
        s.tr = nums(op, 1)[0] as number;
        break;
      // These set the device colour space too, which a later sc/scn then uses.
      case "g":
      case "rg":
      case "k":
        s.fill = this.colour(op, "");
        s.fillCs = DEVICE_SPACE[op.op] as string;
        break;
      case "G":
      case "RG":
      case "K":
        s.stroke = this.colour(op, "");
        s.strokeCs = DEVICE_SPACE[op.op.toLowerCase()] as string;
        break;
      case "cs":
        s.fillCs = this.colour(op, "") ?? "";
        s.fill = s.fillCs ? s.fillCs : null;
        break;
      case "CS":
        s.strokeCs = this.colour(op, "") ?? "";
        s.stroke = s.strokeCs ? s.strokeCs : null;
        break;
      case "sc":
      case "scn":
        s.fill = this.colour(op, s.fillCs);
        break;
      case "SC":
      case "SCN":
        s.stroke = this.colour(op, s.strokeCs);
        break;
      case "Tf":
        this.setFont(op);
        break;
      case "Td": {
        const [tx, ty] = nums(op, 2) as [number, number];
        this.moveLine(tx, ty);
        break;
      }
      case "TD": {
        const [tx, ty] = nums(op, 2) as [number, number];
        s.tl = -ty;
        this.moveLine(tx, ty);
        break;
      }
      case "Tm": {
        const m = nums(op, 6) as Matrix6;
        if (!finiteMatrix(m)) {
          throw new Unreadable("");
        }
        this.tm = m;
        this.tlm = m;
        this.lineX = 0;
        this.tmKnown = true;
        break;
      }
      case "T*":
        nums(op, 0);
        this.moveLine(0, -s.tl);
        break;
      case "Tj":
      case "TJ":
      case "'":
      case '"':
        this.show(op, stream);
        break;
      case "m":
        // A second part (subpath) means the clip isn't one rectangle.
        if (this.path) {
          this.pathRect = false;
        }
        this.addPoints(op, 2, true);
        break;
      case "l":
        this.addPoints(op, 2, true);
        break;
      case "c":
        this.pathRect = false;
        this.addPoints(op, 6);
        break;
      case "v":
      case "y":
        this.pathRect = false;
        this.addPoints(op, 4);
        break;
      case "re":
        this.addRectangle(op);
        break;
      case "h":
        break;
      case "W":
      case "W*":
        this.pendingClip = true;
        break;
      case "n":
      case "f":
      case "F":
      case "f*":
      case "S":
      case "s":
      case "B":
      case "B*":
      case "b":
      case "b*":
        this.endPath(op.op !== "n");
        break;
      case "BMC":
      case "BDC":
        this.marked.push({
          begin: { stream, start: op.start, end: op.end },
          end: null,
          actualText: op.op === "BDC" && this.hasActualText(op.operands[1]),
          ops: [],
        });
        break;
      case "EMC": {
        const m = this.marked.pop();
        if (m) {
          m.end = { stream, start: op.start, end: op.end };
        }
        break;
      }
      case "Do":
        this.drawObject(op);
        break;
      case "BI":
        this.mark(this.unitSquare(this.device()));
        break;
      case "sh":
        this.mark(this.state.clip ?? [-1e9, -1e9, 1e9, 1e9]);
        break;
      case "gs":
        this.graphicsState(op);
        break;
    }
  }

  /** The end of a path: painted or not, and made the clip if W came before. */
  private endPath(painted: boolean): void {
    const s = this.state;
    if (painted && this.path && !this.pathBroken) {
      this.mark(this.path);
    }
    if (this.pendingClip) {
      // An unreadable path clips to who knows what: nothing under it is edited.
      s.clip = this.pathBroken || !this.path ? [0, 0, 0, 0] : intersect(s.clip, this.path);
      // Any other shape (a curve, a slanted or rotated rectangle, several parts) is only
      // known by its bounding box, which may show more than the shape does.
      if (!this.pathRect || !uprightRectangle(this.pathPoints)) {
        s.clipShaped = true;
      }
    }
    this.path = null;
    this.pathBroken = false;
    this.pathPoints = [];
    this.pathRect = true;
    this.pendingClip = false;
  }

  private addRectangle(op: Operation): void {
    if (op.operands.length !== 4 || !op.operands.every((o) => o.kind === "number")) {
      this.pathBroken = true;
      return;
    }
    const [x, y, w, h] = op.operands.map(num) as [number, number, number, number];
    if (this.path) {
      this.pathRect = false;
    }
    // Corners in order round the rectangle.
    this.addPoint(x, y, true);
    this.addPoint(x + w, y, true);
    this.addPoint(x + w, y + h, true);
    this.addPoint(x, y + h, true);
  }

  private setFont(op: Operation): void {
    const s = this.state;
    const [name, size] = op.operands;
    if (op.operands.length !== 2 || name?.kind !== "name") {
      throw new Unreadable("");
    }
    s.fs = num(size);
    s.fontResource = name.value;
    s.font = this.font(name.value);
  }

  /** A colour operator as text to write back, after its colour space's operator if any. */
  private colour(op: Operation, space: string): string | null {
    const operands = operandText(op.operands);
    if (operands === null) {
      return null;
    }
    return [space, operands, op.op].filter(Boolean).join(" ");
  }

  private mark(box: Rect4): void {
    if (this.marks.length < MAX_MARKS) {
      this.marks.push(box);
    } else {
      this.marksFull = true;
    }
  }

  private unitSquare(m: Matrix6): Rect4 {
    const pts = [apply(m, 0, 0), apply(m, 1, 0), apply(m, 0, 1), apply(m, 1, 1)];
    return [
      Math.min(...pts.map((p) => p[0])),
      Math.min(...pts.map((p) => p[1])),
      Math.max(...pts.map((p) => p[0])),
      Math.max(...pts.map((p) => p[1])),
    ];
  }

  private moveLine(tx: number, ty: number): void {
    this.tlm = mul([1, 0, 0, 1, tx, ty], this.tlm);
    this.tm = this.tlm;
    this.lineX = 0;
    this.tmKnown = true;
  }

  private addPoints(op: Operation, count: number, corner = false): void {
    if (op.operands.length !== count || !op.operands.every((o) => o.kind === "number")) {
      this.pathBroken = true;
      return;
    }
    const v = op.operands.map(num);
    for (let i = 0; i < count; i += 2) {
      this.addPoint(v[i] as number, v[i + 1] as number, corner);
    }
  }

  private addPoint(x: number, y: number, corner = false): void {
    const [px, py] = apply(this.device(), x, y);
    if (corner && this.pathRect) {
      if (this.pathPoints.length < 5) {
        this.pathPoints.push([px, py]);
      } else {
        this.pathRect = false;
      }
    }
    if (this.path) {
      this.path = [
        Math.min(this.path[0], px),
        Math.min(this.path[1], py),
        Math.max(this.path[2], px),
        Math.max(this.path[3], py),
      ];
    } else {
      this.path = [px, py, px, py];
    }
  }

  private font(name: string): FontInfo | null {
    if (this.fonts.has(name)) {
      return this.fonts.get(name) ?? null;
    }
    let info: FontInfo | null = null;
    const fonts = this.resources?.get("Font");
    const object = fonts?.isDictionary() ? fonts.get(name) : null;
    if (object?.resolve().isDictionary()) {
      info = loadFont(object);
    }
    this.fonts.set(name, info);
    return info;
  }

  private hasActualText(props: Operand | undefined): boolean {
    if (props?.kind === "dict") {
      return props.entries.has("ActualText");
    }
    if (props?.kind === "name") {
      const properties = this.resources?.get("Properties");
      const p = properties?.isDictionary() ? properties.get(props.value) : null;
      return p?.isDictionary() === true && !p.get("ActualText").isNull();
    }
    return false;
  }

  private drawObject(op: Operation): void {
    const name = op.operands[0];
    if (name?.kind !== "name") {
      return;
    }
    const xobjects = this.resources?.get("XObject");
    const object = xobjects?.isDictionary() ? xobjects.get(name.value) : null;
    if (!object?.isStream()) {
      return;
    }
    const subtype = object.get("Subtype");
    if (subtype.isName() && subtype.asName() === "Image") {
      this.mark(this.unitSquare(this.device()));
      return;
    }
    if (!subtype.isName() || subtype.asName() !== "Form") {
      return;
    }
    const bbox = object.get("BBox");
    const matrix = object.get("Matrix");
    let m: Matrix6 = IDENTITY;
    if (matrix.isArray() && matrix.length === 6) {
      const v = [0, 1, 2, 3, 4, 5].map((i) =>
        matrix.get(i).isNumber() ? matrix.get(i).asNumber() : 0,
      );
      if (finiteMatrix(v)) {
        m = v as Matrix6;
      }
    }
    const d = mul(m, this.device());
    if (bbox.isArray() && bbox.length === 4) {
      const b = [0, 1, 2, 3].map((i) => (bbox.get(i).isNumber() ? bbox.get(i).asNumber() : 0));
      const pts = [
        apply(d, b[0] as number, b[1] as number),
        apply(d, b[2] as number, b[1] as number),
        apply(d, b[0] as number, b[3] as number),
        apply(d, b[2] as number, b[3] as number),
      ];
      this.forms.push([
        Math.min(...pts.map((p) => p[0])),
        Math.min(...pts.map((p) => p[1])),
        Math.max(...pts.map((p) => p[0])),
        Math.max(...pts.map((p) => p[1])),
      ]);
    } else {
      this.forms.push([-1e9, -1e9, 1e9, 1e9]);
    }
  }

  private graphicsState(op: Operation): void {
    const name = op.operands[0];
    if (name?.kind !== "name") {
      return;
    }
    const states = this.resources?.get("ExtGState");
    const gs = states?.isDictionary() ? states.get(name.value) : null;
    if (gs?.isDictionary() && !gs.get("Font").isNull()) {
      // A font set this way is rare; text drawn with it isn't followed.
      this.state.font = null;
      this.state.fontResource = null;
    }
  }

  private show(op: Operation, stream: number): void {
    const s = this.state;
    if (!this.inText) {
      throw new Unreadable("");
    }
    const shown = this.shownText(op);
    const font = s.font?.measurable ? s.font : null;
    const known = this.tmKnown && font !== null && s.fs !== 0 && s.th !== 0 && !op.split;
    const record = this.record(op, stream, known);
    for (const m of this.marked) {
      m.ops.push(record);
    }
    this.ops.push(record);
    if (s.tr >= 4) {
      this.clipInText = true;
    }
    if (!known || !font) {
      // Where later text in this text object goes isn't known until it's positioned again.
      this.tmKnown = false;
      return;
    }
    record.trm = mul(mul(this.glyphScale(), this.tm), this.device());
    const items = shown.kind === "array" ? shown.items : [shown];
    for (const item of items) {
      if (item.kind === "number") {
        const tx = (-item.value / 1000) * s.fs * s.th;
        this.advance(record, tx);
        record.items.push({ value: item.value, tx });
        continue;
      }
      if (item.kind !== "string") {
        throw new Unreadable("");
      }
      if (!this.drawString(record, font, item.bytes)) {
        return;
      }
    }
  }

  /** What a show operator shows, after the moves and spacing ' and " set first. */
  private shownText(op: Operation): Operand {
    const s = this.state;
    if (op.op === "'" || op.op === '"') {
      if (op.op === '"') {
        if (op.operands.length !== 3) {
          throw new Unreadable("");
        }
        s.tw = num(op.operands[0]);
        s.tc = num(op.operands[1]);
      }
      this.moveLine(0, -s.tl);
    }
    const shown = op.operands.at(-1);
    const expected = op.op === '"' ? 3 : 1;
    if (op.operands.length !== expected || !shown) {
      throw new Unreadable("");
    }
    if (shown.kind !== (op.op === "TJ" ? "array" : "string")) {
      throw new Unreadable("");
    }
    return shown;
  }

  private record(op: Operation, stream: number, known: boolean): ShowOp {
    const s = this.state;
    return {
      stream,
      start: op.start,
      end: op.end,
      op: op.op,
      operands: op.operands,
      font: s.font,
      fontResource: s.fontResource,
      fs: s.fs,
      tc: s.tc,
      tw: s.tw,
      th: s.th,
      ts: s.ts,
      tr: s.tr,
      paint:
        s.fill === null || s.stroke === null
          ? null
          : `${s.fill || "0 g"} ${s.stroke || "0 G"} ${formatNumber(s.tr)} Tr`,
      trm: null,
      tlm: this.tlm,
      lineX: this.lineX,
      device: this.device(),
      advance: 0,
      glyphs: [],
      items: [],
      clip: s.clip,
      clipShaped: s.clipShaped,
      textClip: s.textClip,
      marked: [...this.marked],
      known,
    };
  }

  /** Record a string's glyphs. False when its bytes don't make whole codes for the font. */
  private drawString(record: ShowOp, font: FontInfo, bytes: Uint8Array): boolean {
    const s = this.state;
    const device = this.device();
    const scale = this.glyphScale();
    const step = font.twoByte ? 2 : 1;
    if (bytes.length % step !== 0) {
      record.known = false;
      this.tmKnown = false;
      return false;
    }
    for (let i = 0; i < bytes.length; i += step) {
      const code =
        step === 2 ? ((bytes[i] as number) << 8) | (bytes[i + 1] as number) : (bytes[i] as number);
      const w = font.width(code) / 1000;
      const tx = (w * s.fs + s.tc + (step === 1 && code === 32 ? s.tw : 0)) * s.th;
      const [x, y] = apply(mul(mul(scale, this.tm), device), 0, 0);
      this.advance(record, tx);
      const [ex, ey] = apply(mul(mul(scale, this.tm), device), 0, 0);
      if (this.glyphs.length >= MAX_GLYPHS) {
        throw new Unreadable("This page has too much text to edit.");
      }
      const glyph: Glyph = { op: record, code, text: font.unicode(code), x, y, ex, ey, line: -1 };
      record.glyphs.push(glyph);
      record.items.push({ glyph, bytes: bytes.subarray(i, i + step), tx });
      this.glyphs.push(glyph);
    }
    return true;
  }

  /** From glyph space (a size of 1) to text space. */
  private glyphScale(): Matrix6 {
    const s = this.state;
    return [s.fs * s.th, 0, 0, s.fs, 0, s.ts];
  }

  private advance(record: ShowOp, tx: number): void {
    this.tm = mul([1, 0, 0, 1, tx, 0], this.tm);
    this.lineX += tx;
    record.advance += tx;
  }
}

// ---------------------------------------------------------------------------------------------
// Matching glyphs to MuPDF's characters

export const MATCH_TOLERANCE = 0.25;

function matchGlyphs(glyphs: Glyph[], lines: PageLine[]): void {
  const grid = new Map<string, PageChar[]>();
  for (const line of lines) {
    for (const ch of line.chars) {
      const key = `${Math.round(ch.x)}:${Math.round(ch.y)}`;
      const cell = grid.get(key);
      if (cell) {
        cell.push(ch);
      } else {
        grid.set(key, [ch]);
      }
    }
  }
  for (const g of glyphs) {
    const best = nearestChar(grid, g);
    if (best) {
      g.line = best.line;
    }
  }
}

/** MuPDF's character where a glyph starts, or null. `grid` has them by rounded position. */
function nearestChar(grid: ReadonlyMap<string, PageChar[]>, g: Glyph): PageChar | null {
  let best: PageChar | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  const cx = Math.round(g.x);
  const cy = Math.round(g.y);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (const ch of grid.get(`${cx + dx}:${cy + dy}`) ?? []) {
        const d = Math.hypot(ch.x - g.x, ch.y - g.y);
        if (d > MATCH_TOLERANCE) {
          continue;
        }
        // The same character wins over a nearer different one (text drawn over text).
        const score = d + (g.text && g.text[0] === ch.c ? 0 : 1);
        if (score < bestScore) {
          bestScore = score;
          best = ch;
        }
      }
    }
  }
  return best;
}

/**
 * Where a line's glyphs are in an op's items: the first and last, or null if other text is
 * drawn in between. Glyphs MuPDF didn't list (text drawn twice for a bold look, say) count as
 * the line's when they're on it.
 */
function rangeIn(op: ShowOp, id: number, line: PageLine): [number, number] | null {
  const near: Rect4 = [
    line.bbox[0] - line.size,
    line.bbox[1] - line.size / 2,
    line.bbox[2] + line.size,
    line.bbox[3] + line.size / 2,
  ];
  let from = -1;
  let to = -1;
  op.items.forEach((item, i) => {
    if ("glyph" in item && item.glyph.line === id) {
      if (from < 0) {
        from = i;
      }
      to = i;
    }
  });
  if (from < 0) {
    return null;
  }
  for (let i = from; i <= to; i++) {
    const item = op.items[i] as Item;
    if (!("glyph" in item) || item.glyph.line === id) {
      continue;
    }
    const g = item.glyph;
    if (g.line >= 0 || !(g.x >= near[0] && g.x <= near[2] && g.y >= near[1] && g.y <= near[3])) {
      return null;
    }
  }
  return [from, to];
}

/** The lines an operator draws together, close enough on one baseline to join; none if not. */
function drawnTogether(raw: PageLine[], op: ShowOp): number[] {
  if (!op.trm || readingRotation(op.trm) === null) {
    return [];
  }
  const touched = [...new Set(op.glyphs.map((g) => g.line).filter((l) => l >= 0))];
  if (touched.length < 2) {
    return [];
  }
  const rotation = readingRotation(op.trm) as number;
  const boxes = touched
    .map((l) => ({ l, box: rectToFrame(rotation, (raw[l] as PageLine).bbox) }))
    .sort((a, b) => a.box[0] - b.box[0]);
  const size = Math.max(...touched.map((l) => (raw[l] as PageLine).size), 1);
  for (let i = 1; i < boxes.length; i++) {
    const prev = (boxes[i - 1] as { box: Rect4 }).box;
    const next = (boxes[i] as { box: Rect4 }).box;
    if (
      next[0] - prev[2] > 3 * size ||
      (raw[(boxes[i] as { l: number }).l] as PageLine).wmode !== 0
    ) {
      return [];
    }
  }
  return touched;
}

/** Parts of a line as one, listed as line `index`. */
function joinParts(parts: PageLine[], index: number): PageLine {
  const first = parts[0] as PageLine;
  const dx = (first.chars[1]?.x ?? first.chars[0]?.x ?? 0) - (first.chars[0]?.x ?? 0);
  const dy = (first.chars[1]?.y ?? first.chars[0]?.y ?? 0) - (first.chars[0]?.y ?? 0);
  const along = (l: PageLine) => (l.chars[0] ? l.chars[0].x * dx + l.chars[0].y * dy : 0);
  // In reading order: by where each part starts along the line.
  if (dx !== 0 || dy !== 0) {
    parts.sort((a, b) => along(a) - along(b));
  } else {
    parts.sort((a, b) => a.bbox[0] - b.bbox[0]);
  }
  let text = "";
  const chars: PageChar[] = [];
  for (const part of parts) {
    if (text && !/\s$/.test(text) && !/^\s/.test(part.text)) {
      text += " ";
    }
    text += part.text;
    for (const c of part.chars) {
      chars.push({ ...c, line: index });
    }
  }
  const lead = parts[0] as PageLine;
  return {
    ...lead,
    text,
    chars,
    bbox: [
      Math.min(...parts.map((p) => p.bbox[0])),
      Math.min(...parts.map((p) => p.bbox[1])),
      Math.max(...parts.map((p) => p.bbox[2])),
      Math.max(...parts.map((p) => p.bbox[3])),
    ],
    rtl: parts.some((p) => p.rtl),
  };
}

/**
 * Join lines that one operator draws together on one baseline: MuPDF splits a line where there's
 * a wide gap ("1   Introduction", or justified text), but it's one piece of text in the file.
 * Parts further apart than a few characters (columns, say) aren't joined.
 */
function mergeLines(raw: PageLine[], ops: ShowOp[]): { lines: PageLine[]; groupOf: number[] } {
  const parent = raw.map((_, i) => i);
  const find = (i: number): number => {
    let r = i;
    while (parent[r] !== r) {
      r = parent[r] as number;
    }
    parent[i] = r;
    return r;
  };
  for (const op of ops) {
    const touched = drawnTogether(raw, op);
    for (const l of touched) {
      parent[find(l)] = find(touched[0] as number);
    }
  }
  const groups = new Map<number, number[]>();
  raw.forEach((_, i) => {
    const r = find(i);
    const g = groups.get(r);
    if (g) {
      g.push(i);
    } else {
      groups.set(r, [i]);
    }
  });
  const lines: PageLine[] = [];
  const groupOf = raw.map(() => 0);
  for (const members of groups.values()) {
    const index = lines.length;
    for (const m of members) {
      groupOf[m] = index;
    }
    if (members.length === 1) {
      const only = raw[members[0] as number] as PageLine;
      lines.push({ ...only, chars: only.chars.map((c) => ({ ...c, line: index })) });
      continue;
    }
    lines.push(
      joinParts(
        members.map((m) => raw[m] as PageLine),
        index,
      ),
    );
  }
  return { lines, groupOf };
}

/**
 * Lines of one Chinese, Japanese or Korean character stacked one under the other: vertical
 * writing drawn a character at a time (as browsers write it), which reads down the page.
 */
function verticalStacks(lines: PageLine[]): Set<number> {
  const single: number[] = [];
  lines.forEach((l, i) => {
    if (single.length < 5000 && [...l.text.trim()].length === 1 && CJK.test(l.text)) {
      single.push(i);
    }
  });
  const out = new Set<number>();
  for (const i of single) {
    const a = (lines[i] as PageLine).bbox;
    for (const j of single) {
      if (i === j) {
        continue;
      }
      const b = (lines[j] as PageLine).bbox;
      const size = Math.max(a[3] - a[1], b[3] - b[1]);
      const centres = Math.abs((a[1] + a[3]) / 2 - (b[1] + b[3]) / 2);
      if (a[0] < b[2] && b[0] < a[2] && centres <= 1.6 * size) {
        out.add(i);
      }
    }
  }
  return out;
}

export const VERTICAL_REASON =
  "This text runs down the page (vertical writing), which can't be edited yet.";

/** Whether a character comes from one of these glyphs (or is inside it: part of a ligature). */
function coveredBy(glyphs: Glyph[], ch: PageChar): boolean {
  return glyphs.some((g) => {
    if (Math.hypot(g.x - ch.x, g.y - ch.y) <= MATCH_TOLERANCE) {
      return true;
    }
    const minX = Math.min(g.x, g.ex) - MATCH_TOLERANCE;
    const maxX = Math.max(g.x, g.ex) + MATCH_TOLERANCE;
    const minY = Math.min(g.y, g.ey) - MATCH_TOLERANCE;
    const maxY = Math.max(g.y, g.ey) + MATCH_TOLERANCE;
    return ch.x >= minX && ch.x <= maxX && ch.y >= minY && ch.y <= maxY;
  });
}

/** Why a line one of whose operators is this can't be edited, or null. */
function opProblem(op: ShowOp, index: number, line: PageLine): string | null {
  if (!rangeIn(op, index, line)) {
    return "This line is drawn mixed in with other text, so it can't be edited on its own yet.";
  }
  if (!op.known || !op.trm || !op.font || op.font.problem) {
    return (
      op.font?.problem ??
      "This text's position or font couldn't be worked out, so it can't be edited."
    );
  }
  if (op.tr === 3) {
    return "This text is invisible (often the searchable text of a scan), so editing it wouldn't change what you see.";
  }
  if (op.tr > 3) {
    return "This text is used as a clipping shape, which can't be edited.";
  }
  if (readingRotation(op.trm) === null) {
    return "This text is slanted, stretched or mirrored, which can't be edited yet.";
  }
  return null;
}

/** Whether a line can be edited: null and its ops, or the reason it can't. */
function judgeLine(
  walk: Walk,
  lines: PageLine[],
  index: number,
  stacked: Set<number>,
): { reason: string | null; ops: ShowOp[] } {
  const line = lines[index] as PageLine;
  const no = (reason: string) => ({ reason, ops: [] });
  if (line.wmode !== 0) {
    return no("Vertical text can't be edited yet.");
  }
  if (stacked.has(index)) {
    return no(VERTICAL_REASON);
  }

  const glyphs = walk.glyphs.filter((g) => g.line === index);
  const inForm = () => walk.forms.some((f) => overlaps(f, line.bbox));
  if (glyphs.length === 0) {
    return no(
      inForm()
        ? "This text is part of a graphic placed on the page (a form XObject), which can't be edited yet."
        : "This text couldn't be matched to the page's drawing instructions, so it can't be edited.",
    );
  }
  // Every character must come from a glyph found here, except spaces MuPDF adds between words
  // and the extra letters of a ligature (which sit inside its glyph's width).
  if (line.chars.some((ch) => !(/\s/.test(ch.c) || coveredBy(glyphs, ch)))) {
    return no(
      inForm()
        ? "Part of this line is in a graphic placed on the page (a form XObject), which can't be edited yet."
        : "Part of this line couldn't be matched to the page's drawing instructions, so it can't be edited.",
    );
  }
  const ops: ShowOp[] = [];
  for (const g of glyphs) {
    if (!ops.includes(g.op)) {
      ops.push(g.op);
    }
  }
  ops.sort((a, b) => a.stream - b.stream || a.start - b.start);
  let rotation: number | null = null;
  for (const op of ops) {
    const reason = opProblem(op, index, line);
    if (reason) {
      return no(reason);
    }
    const r = readingRotation(op.trm as Matrix6) as number;
    if (rotation !== null && r !== rotation) {
      return no("This line turns part way along, which can't be edited.");
    }
    rotation = r;
    if (op.textClip || (op.clip && !contains(op.clip, line.bbox, 1))) {
      return no("Part of this text is hidden (clipped), so it can't be edited safely.");
    }
  }
  if (isRightToLeft(line)) {
    const reason = readRightToLeft(line, glyphs, rotation ?? 0);
    if (reason) {
      return no(reason);
    }
  }
  return { reason: null, ops };
}

/** Whether a line reads right to left (Hebrew, Arabic). */
export function isRightToLeft(line: PageLine): boolean {
  return line.rtl || RTL.test(line.text);
}

const MARKS = /[֑-ׇؐ-ًؚ-ٰٟۖ-ۭ]/;
export const RESHAPE_REASON =
  "This font's Arabic letters can't be reshaped here: the file doesn't say which joined form each glyph is, so this line can't be edited.";

/**
 * Read a line drawn right to left: its glyphs must be drawn left to right (visual order), and
 * its reading order must be clear. Sets `line.logical`, or returns why it can't be edited.
 */
function readRightToLeft(line: PageLine, glyphs: Glyph[], rotation: number): string | null {
  if (MARKS.test(line.text) || glyphs.some((g) => MARKS.test(g.text))) {
    return "This line has vowel marks, which can't be edited yet.";
  }
  const along = (x: number, y: number) => toFrame(rotation, x, y)[0];
  // Within each operator, the line's glyphs left to right, as they're seen.
  const byOp = new Map<ShowOp, Glyph[]>();
  for (const g of glyphs) {
    byOp.set(g.op, [...(byOp.get(g.op) ?? []), g]);
  }
  for (const list of byOp.values()) {
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1] as Glyph;
      const b = list[i] as Glyph;
      if (along(b.x, b.y) < along(a.x, a.y) - 0.01) {
        return "This right-to-left line is drawn in an order that can't be edited yet.";
      }
    }
  }
  const arabic = ARABIC.test(line.text) || glyphs.some((g) => ARABIC.test(g.text));
  if (glyphs.some((g) => g.text === "")) {
    return arabic
      ? RESHAPE_REASON
      : "Some of this line's letters can't be read from its font, so it can't be edited.";
  }
  // The glyphs left to right, with the spaces MuPDF found between words that aren't drawn.
  const items = glyphs.map((g) => ({ x: along(g.x, g.y), text: g.text }));
  for (const ch of line.chars) {
    if (ch.c !== " ") {
      continue;
    }
    if (glyphs.some((g) => Math.hypot(g.x - ch.x, g.y - ch.y) <= MATCH_TOLERANCE)) {
      continue;
    }
    items.push({ x: along(ch.x, ch.y), text: " " });
  }
  items.sort((a, b) => a.x - b.x);
  const visual = items.map((i) => i.text).join("");
  const logical = toLogical(visual);
  if (logical === null) {
    return "This line mixes right-to-left and left-to-right text in a way that can't be worked out safely, so it can't be edited yet.";
  }
  if (arabic) {
    // Arabic can only be written again where the font says which joined form each glyph is.
    // A plain letter is its isolated form (as a font draws it on its own); the forms must be
    // just the ones shaping the letters here gives, so new text comes out the same way.
    if (glyphs.some((g) => !g.op.font?.arabicForms)) {
      return RESHAPE_REASON;
    }
    const asDrawn = [...logical].map((c) => (needsShaping(c) ? isolatedForm(c) : c)).join("");
    if (shapeArabic(unshapeArabic(logical)) !== asDrawn) {
      return RESHAPE_REASON;
    }
  }
  line.logical = unshapeArabic(logical);
  return null;
}

function describeLine(
  line: PageLine,
  id: number,
  bounds: Rect4,
  reason: string | null,
  ops: ShowOp[],
): TextLineInfo {
  const [x0, y0] = bounds;
  const first = ops[0];
  const rotation = (first?.trm ? readingRotation(first.trm) : 0) ?? 0;
  const font = first?.font;
  const style = font ? mergeStyle(font.style, line.style) : line.style;
  return {
    id,
    text: line.logical ?? line.text,
    rect: [line.bbox[0] - x0, line.bbox[1] - y0, line.bbox[2] - x0, line.bbox[3] - y0],
    rotation,
    size: line.size,
    font: readableFontName(font?.baseFont || line.fontName),
    bold: style.bold,
    italic: style.italic,
    serif: style.serif,
    mono: style.mono,
    color: line.color,
    direction: isRightToLeft(line) ? "rtl" : "ltr",
    editable: reason === null,
    reason,
  };
}

function mergeStyle(a: FontStyle, b: FontStyle): FontStyle {
  // MuPDF's flags for an embedded font aren't always right (it may call a sans font serif),
  // so the font's own description and name come first; MuPDF only adds bold and italic.
  return { serif: a.serif, mono: a.mono, bold: a.bold || b.bold, italic: a.italic || b.italic };
}

// ---------------------------------------------------------------------------------------------
// Planning an edit

/**
 * The new text as codes: a run of codes in one font (0 is the line's own font, 1 the standard
 * font standing in for it), or a gap where a space goes.
 */
type Piece = { font: number; codes: number[]; paint?: string } | { gap: number };

export interface Encoded {
  pieces: Piece[];
  /** Width along the line in text space, at the op's size and spacing. */
  advance: number;
  /** Characters none of the fonts has. */
  missing: string[];
  /** Whether any of it is in the line's own font. */
  usesOwn: boolean;
}

export interface EditPlan {
  check: TextEditCheck;
  /** Byte-range replacements per stream index. */
  edits: EditMap;
  /** A standard font to add to the page's resources, under this name. */
  addFont: { name: string; font: StandardFont } | null;
  /** Where the new text goes (page space): the old text's box and the new text's, together. */
  region: Rect4;
}

/** Check new text for a line: one line, no control characters, not too long. */
export function checkNewText(text: string): string {
  if (typeof text !== "string") {
    throw new Error("The new text must be text");
  }
  if (/[\r\n\u2028\u2029]/.test(text)) {
    throw new Error("Type one line only. Splitting a line isn't supported yet.");
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused.
  if (/[\u0000-\u001f\u007f]/.test(text)) {
    throw new Error("The new text has a character that can't be written.");
  }
  if ([...text].length > MAX_LINE_TEXT) {
    throw new Error(`The new text is too long (${MAX_LINE_TEXT} characters at most).`);
  }
  if (BIDI_CONTROL.test(text)) {
    throw new Error(
      "The new text has a character that sets the direction of text, which can't be written.",
    );
  }
  return text;
}

/** Refuse text a line can't take for its direction: right-to-left text in a left-to-right line,
 * and vowel marks (which would need placing over their letters). */
export function checkDirection(setup: Pick<LineSetup, "rtl">, text: string): void {
  if (MARKS.test(text)) {
    throw new Error("Vowel marks can't be written yet.");
  }
  if (!setup.rtl && RTL.test(text)) {
    throw new Error(
      "Right-to-left text can only be written in a line that already reads right to left.",
    );
  }
}

/**
 * New text in the order its glyphs are drawn: for a line read right to left, with Arabic
 * letters in their joined forms, left to right as it's seen.
 */
export function drawnOrder(rtl: boolean, text: string, font?: FontInfo): string {
  if (!rtl) {
    return text;
  }
  let shaped = shapeArabic(text);
  if (font?.arabicForms) {
    // A font that maps joined forms gives a letter's isolated form as the plain letter.
    shaped = [...shaped]
      .map((c) => {
        const letter = isolatedLetter(c);
        return letter && font.encode(c) === null && font.encode(letter) !== null ? letter : c;
      })
      .join("");
  }
  return toVisual(shaped);
}

// ---------------------------------------------------------------------------------------------
// Lines drawn in more than one colour
//
// A line can be several operators in different colours (a black label with grey hint letters).
// Rewriting all of it as one run would paint it in the first operator's colour, and would draw
// the grey part where the first operator is in the drawing order, which a shape drawn between
// them can cover. So every character of the new text is given to the operator that drew the
// character it matches (what's typed before and after the changed part is matched letter for
// letter; the changed part goes to the operator of the first character it replaces).

/** Each character (code point) of the line as listed, with the op that draws it. */
function lineOwners(setup: LineSetup): { c: string; op: ShowOp }[] | null {
  const { line, ops, id } = setup;
  const glyphs = ops.flatMap((op) => op.glyphs.filter((g) => g.line === id));
  const ownerOf = (ch: PageChar): ShowOp | null => {
    let best: Glyph | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const g of glyphs) {
      const d = Math.hypot(g.x - ch.x, g.y - ch.y);
      if (d > MATCH_TOLERANCE) {
        continue;
      }
      const score = d + (g.text && g.text[0] === ch.c ? 0 : 1);
      if (score < bestScore) {
        bestScore = score;
        best = g;
      }
    }
    if (best) {
      return best.op;
    }
    // The extra letters of a ligature sit inside their glyph's width.
    const inside = glyphs.find(
      (g) =>
        ch.x >= Math.min(g.x, g.ex) - MATCH_TOLERANCE &&
        ch.x <= Math.max(g.x, g.ex) + MATCH_TOLERANCE &&
        ch.y >= Math.min(g.y, g.ey) - MATCH_TOLERANCE &&
        ch.y <= Math.max(g.y, g.ey) + MATCH_TOLERANCE,
    );
    return inside?.op ?? null;
  };
  const entries: { c: string; op: ShowOp | null }[] = [];
  let at = 0;
  for (const ch of line.chars) {
    // A space put between joined parts has no character of its own.
    if (!line.text.startsWith(ch.c, at) && line.text[at] === " ") {
      entries.push({ c: " ", op: null });
      at++;
    }
    if (!line.text.startsWith(ch.c, at)) {
      return null;
    }
    for (const c of ch.c) {
      entries.push({ c, op: ownerOf(ch) });
    }
    at += ch.c.length;
  }
  if (at !== line.text.length) {
    return null;
  }
  // Spaces no glyph draws belong to the character before (or after, at the start).
  let known: ShowOp | null = null;
  for (const e of entries) {
    if (e.op) {
      known = e.op;
    } else {
      e.op = known;
    }
  }
  known = null;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i] as { c: string; op: ShowOp | null };
    if (e.op) {
      known = e.op;
    } else {
      e.op = known;
    }
  }
  return entries.every((e) => e.op) ? (entries as { c: string; op: ShowOp }[]) : null;
}

/**
 * For a line whose ops are painted differently: the op to draw each character of the new text
 * (`drawn`, as code points) and its paint. Null when the line is all one paint, or can't be
 * followed (then the new text is drawn in the first op's paint, as for any line).
 */
function lineColours(
  setup: LineSetup,
  drawn: string[],
): { owners: ShowOp[]; paints: string[] } | null {
  const paints = new Set(setup.ops.map((op) => op.paint));
  if (paints.size < 2 || paints.has(null)) {
    return null;
  }
  const old = lineOwners(setup);
  if (!old) {
    return null;
  }
  const was = old.map((e) => e.c);
  let p = 0;
  while (p < was.length && p < drawn.length && was[p] === drawn[p]) {
    p++;
  }
  let s = 0;
  while (s < was.length - p && s < drawn.length - p && was.at(-(1 + s)) === drawn.at(-(1 + s))) {
    s++;
  }
  // The changed part goes to whoever drew the first character it replaces. When it only adds,
  // it takes the paint of the character before it (so text typed before a grey word isn't
  // grey), or of the one after it at the very start of the line.
  const replaces = p + s < was.length;
  const middle = (replaces || p === 0 ? (old[p] ?? old.at(-1)) : old[p - 1]) as {
    op: ShowOp;
  };
  const owners = drawn.map((_, j) => {
    if (j < p) {
      return (old[j] as { op: ShowOp }).op;
    }
    if (j >= drawn.length - s) {
      return (old[was.length - (drawn.length - j)] as { op: ShowOp }).op;
    }
    return middle.op;
  });
  return { owners, paints: owners.map((op) => op.paint as string) };
}

/**
 * How far a line can grow, along it: up to the next text beside it, or the page's edge. A line
 * read right to left grows to the left.
 */
function roomLimit(analysis: PageAnalysis, setup: LineSetup): number {
  const { rotation, line } = setup;
  const lineBox = rectToFrame(rotation, line.bbox);
  const page = rectToFrame(rotation, analysis.bounds);
  let limit = setup.rtl ? page[0] : page[2];
  for (let i = 0; i < analysis.lines.length; i++) {
    if (i === setup.id) {
      continue;
    }
    const other = rectToFrame(rotation, (analysis.lines[i] as PageLine).bbox);
    const overlap = Math.min(other[3], lineBox[3]) - Math.max(other[1], lineBox[1]);
    const smaller = Math.min(other[3] - other[1], lineBox[3] - lineBox[1]);
    if (overlap <= smaller / 2) {
      continue;
    }
    if (!setup.rtl && other[0] >= lineBox[2] - 1) {
      limit = Math.min(limit, other[0]);
    }
    if (setup.rtl && other[2] <= lineBox[0] + 1) {
      limit = Math.max(limit, other[2]);
    }
  }
  return limit;
}

/** How far an op moves along the line for the part of it that draws the line, in text space. */
function drawnWidth(setup: LineSetup, op: ShowOp): number {
  const [from, to] = setup.ranges.get(op) as [number, number];
  let width = 0;
  for (let i = from; i <= to; i++) {
    width += (op.items[i] as Item).tx;
  }
  return width;
}

/** A line's setup for rewriting one of its ops alone. */
function setupForOp(setup: LineSetup, op: ShowOp): LineSetup {
  const range = setup.ranges.get(op) as [number, number];
  const startItem = op.items[range[0]] as Item & { glyph: Glyph };
  const trm = op.trm as Matrix6;
  return {
    ...setup,
    ops: [op],
    ranges: new Map([[op, range]]),
    first: op,
    font: op.font as FontInfo,
    trm,
    startItem,
    unit: Math.hypot(trm[0], trm[1]) / (op.fs * op.th),
    start: toFrame(setup.rotation, startItem.glyph.x, startItem.glyph.y)[0],
  };
}

/** What an edit will do, for the user: in the line's font (`own`) or the one standing in. */
function describeEdit(
  setup: LineSetup,
  own: FontInfo,
  usesOwn: boolean,
  plan: Pick<TextEditCheck, "missing" | "tooWide" | "width" | "room"> & {
    fallback: StandardFont | null;
  },
): TextEditCheck {
  const { fallback, missing, tooWide, width, room } = plan;
  const keys = new Set(setup.ops.map((op) => `${op.fontResource}@${op.fs}`));
  return {
    font: readableFontName(usesOwn || !fallback ? own.baseFont : fallback),
    fallback: fallback ? readableFontName(fallback) : null,
    missing,
    tooWide,
    mixedFonts: keys.size > 1,
    width,
    room,
  };
}

/**
 * Rewrite only the ops whose text changes, each in its own font and paint and where it was in
 * the drawing order, or null if that can't be done (an op that would have to grow past ones
 * drawn after it on the line, or two different stand-in fonts): then the whole line is rewritten
 * as one run with colour changes.
 */
function planLayered(
  analysis: PageAnalysis,
  text: string,
  setup: LineSetup,
  owners: ShowOp[],
): EditPlan | null {
  const old = lineOwners(setup) as { c: string; op: ShowOp }[];
  const cps = [...text];
  const { rotation, line } = setup;
  const along = (op: ShowOp) => {
    const g = (op.items[(setup.ranges.get(op) as [number, number])[0]] as Item & { glyph: Glyph })
      .glyph;
    return toFrame(rotation, g.x, g.y)[0];
  };
  const lastStart = Math.max(...setup.ops.map(along));
  const lineBox = rectToFrame(rotation, line.bbox);
  const limit = roomLimit(analysis, setup);

  const subs: LineSetup[] = [];
  const edits: EditMap = new Map();
  let fallback: StandardFont | null = null;
  const missing: string[] = [];
  // Where each op's text ends once edited, along the line: the unchanged ops count too, so the
  // width is that of the whole new line.
  const ends: number[] = [];
  let tooWide = false;
  let reach = lineBox[2];
  let usesOwn = false;
  const work: { sub: LineSetup; encoded: Encoded }[] = [];
  for (const op of setup.ops) {
    const mine = cps.filter((_, j) => owners[j] === op).join("");
    const was = old
      .filter((e) => e.op === op)
      .map((e) => e.c)
      .join("");
    if (mine === was) {
      const kept = drawnWidth(setup, op);
      const trm = op.trm as Matrix6;
      const unit = Math.hypot(trm[0], trm[1]) / (op.fs * op.th);
      ends.push(along(op) + Math.abs(kept * unit));
      continue;
    }
    const sub = setupForOp(setup, op);
    const fonts = pickFonts(sub, mine);
    if (fonts.fallback) {
      if (fallback && fallback !== fonts.fallback) {
        return null;
      }
      fallback = fonts.fallback;
    }
    missing.push(...fonts.missing.filter((c) => !missing.includes(c)));
    const encoded = encode(mine, fonts.fonts, op, setup.spaceGap, sub.font.twoByte);
    if (encoded.usesOwn) {
      usesOwn = true;
    }
    const wide = Math.abs(encoded.advance * sub.unit);
    const oldWide = Math.abs(drawnWidth(setup, op) * sub.unit);
    const last = sub.start >= lastStart - 1e-6;
    // Ops drawn after it stay where they are: this one can't grow into them.
    if (!last && wide > oldWide + 0.5) {
      return null;
    }
    const space = last ? Math.max(0, limit - sub.start - 1) : oldWide + 0.5;
    if (wide > space && wide > oldWide + 0.5) {
      tooWide = true;
    }
    checkClips(sub, wide, oldWide);
    ends.push(sub.start + wide);
    reach = Math.max(reach, sub.start + wide);
    subs.push(sub);
    work.push({ sub, encoded });
  }
  if (work.length === 0) {
    return null;
  }
  const fontName = fallback ? freeFontName(analysis, fallback) : null;
  for (const { sub, encoded } of work) {
    lineReplacements(sub, encoded, fontName, edits);
  }
  const first = (work[0] as { sub: LineSetup }).sub;
  // The whole new line, from where it starts, and the room it has from the same place.
  const width = Math.max(...ends) - setup.start;
  const room = Math.max(0, limit - setup.start - 1);
  const check = describeEdit(setup, first.font, usesOwn, {
    fallback,
    missing,
    tooWide,
    width,
    room,
  });
  const region = rectFromFrame(rotation, [
    Math.min(lineBox[0], ...subs.map((s) => s.start)),
    lineBox[1],
    reach,
    lineBox[3],
  ]);
  return {
    check,
    edits: finishEdits(edits, subs),
    addFont: fallback && fontName ? { name: fontName, font: fallback } : null,
    region,
  };
}

/**
 * Work out an edit of a line: which font, whether it fits, and the replacement for each
 * operator. Throws (in plain words) when it can't be done.
 */
export function planLineEdit(analysis: PageAnalysis, id: number, newText: string): EditPlan {
  const text = checkNewText(newText);
  const setup = prepareLine(analysis, id);
  checkDirection(setup, text);
  const { first, line, rotation, start } = setup;
  const drawn = drawnOrder(setup.rtl, text, setup.font);
  // A line drawn in more than one colour keeps each glyph's own: see lineColours.
  const colours = setup.rtl ? null : lineColours(setup, [...drawn]);
  if (colours) {
    const layered = planLayered(analysis, text, setup, colours.owners);
    if (layered) {
      return layered;
    }
  }
  const fonts = pickFonts(setup, drawn);
  let encoded = encode(drawn, fonts.fonts, first, setup.spaceGap, setup.font.twoByte, {
    paints: colours?.paints,
  });

  // Width and room, along the line in page space. A line read right to left keeps its right
  // edge and grows to the left.
  const width = Math.abs(encoded.advance * setup.unit);
  const lineBox = rectToFrame(rotation, line.bbox);
  const limit = roomLimit(analysis, setup);
  const room = Math.max(0, setup.rtl ? setup.end - limit - 1 : limit - start - 1);
  const oldWidth = (setup.rtl ? setup.end : lineBox[2]) - start;
  const tooWide = width > room && width > oldWidth + 0.5;
  checkClips(setup, width, oldWidth);
  if (setup.rtl) {
    // Moved along so it ends where the line did.
    const lead = ((oldWidth - width) * 1000) / (setup.unit * first.fs * first.th);
    encoded = encode(drawn, fonts.fonts, first, setup.spaceGap, setup.font.twoByte, { lead });
  }

  const check = describeEdit(setup, setup.font, encoded.usesOwn, {
    fallback: fonts.fallback,
    missing: fonts.missing,
    tooWide,
    width,
    room,
  });
  const fontName = fonts.fallback ? freeFontName(analysis, fonts.fallback) : null;
  const edits: EditMap = new Map();
  lineReplacements(setup, encoded, fontName, edits);
  // The old text's box and where the new text will be, along the line (right to left text is
  // kept at its right end).
  const along: [number, number] = setup.rtl
    ? [Math.min(lineBox[0], setup.end - width), Math.max(lineBox[2], setup.end)]
    : [Math.min(lineBox[0], start), Math.max(lineBox[2], start + width)];
  const region = rectFromFrame(rotation, [along[0], lineBox[1], along[1], lineBox[3]]);
  return {
    check,
    edits: finishEdits(edits, [setup]),
    addFont: fonts.fallback && fontName ? { name: fontName, font: fonts.fallback } : null,
    region,
  };
}

/** Byte-range replacements, per stream index. */
export type EditMap = Map<number, { start: number; end: number; text: string }[]>;

/** What's known about an editable line, for rewriting it. */
export interface LineSetup {
  id: number;
  line: PageLine;
  /** The operators that draw it, and where its glyphs are in each one's items. */
  ops: ShowOp[];
  ranges: Map<ShowOp, [number, number]>;
  /** The op with its first glyph, which draws the new text, and that op's font. */
  first: ShowOp;
  font: FontInfo;
  trm: Matrix6;
  rotation: number;
  /** The first glyph's item in `first`. */
  startItem: Item & { glyph: Glyph };
  /** A space's width (thousandths of the font size), for fonts that leave a gap instead. */
  spaceGap: number;
  /** Page units per unit of text space along the line, at the first op. */
  unit: number;
  /** Where the line starts, along it (x in the line's frame): its left end as it's seen. */
  start: number;
  /** Whether it reads right to left, and (for such a line) where its glyphs end on the right. */
  rtl: boolean;
  end: number;
}

/** Everything needed to rewrite an editable line. Throws (in plain words) if it can't be. */
export function prepareLine(analysis: PageAnalysis, id: number): LineSetup {
  const info = analysis.infos[id];
  const ops = analysis.lineOps.get(id);
  if (!info || !ops || ops.length === 0) {
    throw new Error(info?.reason ?? "That line isn't on the page");
  }
  const line = analysis.lines[id] as PageLine;
  const rtl = isRightToLeft(line);
  const glyphs = ops.flatMap((op) => op.glyphs.filter((g) => g.line === id));
  const along = (g: Glyph, end = false) =>
    toFrame(readingRotation(g.op.trm as Matrix6) ?? 0, end ? g.ex : g.x, end ? g.ey : g.y)[0];
  // Text read right to left is drawn left to right: the new text starts at its left end.
  const first = (
    rtl ? glyphs.reduce((a, b) => (along(b) < along(a) ? b : a)) : firstGlyphOf(line, ops, id)
  ).op;
  const trm = first.trm as Matrix6;
  const rotation = readingRotation(trm) ?? 0;
  const ranges = new Map<ShowOp, [number, number]>();
  for (const op of ops) {
    const range = rangeIn(op, id, line);
    if (!range) {
      throw new Error(
        "This line is drawn mixed in with other text, so it can't be edited on its own yet.",
      );
    }
    ranges.set(op, range);
  }
  // Where the new text starts: the first of the line's glyphs in the first op.
  const startItem = first.items[(ranges.get(first) as [number, number])[0]] as Item & {
    glyph: Glyph;
  };
  return {
    id,
    line,
    ops,
    ranges,
    first,
    font: first.font as FontInfo,
    trm,
    rotation,
    startItem,
    spaceGap: estimateSpace(line, ops, id),
    unit: Math.hypot(trm[0], trm[1]) / (first.fs * first.th),
    start: toFrame(rotation, startItem.glyph.x, startItem.glyph.y)[0],
    rtl,
    end: Math.max(...glyphs.map((g) => along(g, true))),
  };
}

/** The fonts to write new text in, and the standard font standing in, if any. */
export interface FontChoice {
  fonts: [number, FontInfo][];
  fallback: StandardFont | null;
  /** The characters the line's own font doesn't have. */
  missing: string[];
}

/**
 * In the line's own font if it has every character. If not, in a standard font that looks like
 * it: all of the text if the standard font has every character, else only the characters the
 * line's font lacks. Throws if neither has some character.
 */
export function pickFonts(
  setup: LineSetup,
  text: string,
  { mixFirst = false, where = "this line" } = {},
): FontChoice {
  const { font, first, spaceGap } = setup;
  const own = encode(text, [[0, font]], first, spaceGap, font.twoByte);
  if (own.missing.length === 0) {
    return { fonts: [[0, font]], fallback: null, missing: [] };
  }
  const fallback = pickStandardFont(font, setup.line, setup.ops, setup.id);
  const standard = standardFontInfo(fallback);
  // A paragraph keeps its own font for the characters it has (mixFirst).
  let fonts: [number, FontInfo][] = mixFirst
    ? [
        [0, font],
        [1, standard],
      ]
    : [[1, standard]];
  let encoded = encode(text, fonts, first, spaceGap, font.twoByte);
  if (encoded.missing.length > 0 && !mixFirst) {
    fonts = [
      [0, font],
      [1, standard],
    ];
    encoded = encode(text, fonts, first, spaceGap, font.twoByte);
  }
  if (encoded.missing.length > 0) {
    throw missingError(encoded.missing, where);
  }
  return { fonts, fallback, missing: own.missing };
}

/** Why characters can't be written, in plain words (by the kind of writing they are). */
export function missingError(missing: string[], where: string): Error {
  const them = (list: string[]) => (list.length === 1 ? "it" : "them");
  const cjk = missing.filter((c) => CJK.test(c));
  if (cjk.length > 0) {
    return new Error(
      `${quoteList(cjk)} can't be written in ${where}: its font doesn't have ${them(cjk)} (fonts are often embedded with only the characters used), and there's no standard font for Chinese, Japanese or Korean to use instead.`,
    );
  }
  const arabic = [
    ...new Set(missing.filter((c) => isArabicForm(c) || ARABIC.test(c)).map(unshapeArabic)),
  ];
  if (arabic.length > 0) {
    return new Error(
      `${quoteList(arabic)} can't be written in ${where}: its font doesn't have ${them(arabic)} in the joined form needed here, and there's no standard font for Arabic to use instead.`,
    );
  }
  const rtl = missing.filter((c) => RTL.test(c));
  if (rtl.length > 0) {
    return new Error(
      `${quoteList(rtl)} can't be written in ${where}: its font doesn't have ${them(rtl)}, and there's no standard font for Hebrew to use instead.`,
    );
  }
  return new Error(
    `${quoteList(missing)} can't be written in ${where}: neither its font nor the standard fonts have ${them(missing)}.`,
  );
}

/** Refuse new text that would be cut off by a clipping area. */
export function checkClips(setup: LineSetup, width: number, oldWidth: number): void {
  // Under a clipping shape that isn't an upright rectangle, only its bounding box is known, and
  // longer text could go where the shape hides it: refused.
  if (setup.ops.some((op) => op.clipShaped) && width > oldWidth + 0.5) {
    throw new Error(
      "This line is inside a shaped area that hides what's outside it, so the new text can't be longer than the old.",
    );
  }
  // Past the edge of a clipping area, the end of the text would be cut off: refused. (Text read
  // right to left grows to the left, from where it ends.)
  if (setup.first.clip) {
    const clip = rectToFrame(setup.rotation, setup.first.clip);
    const past = setup.rtl
      ? setup.end - width < clip[0] - 0.5
      : setup.start + width > clip[2] + 0.5;
    if (past && width > oldWidth + 0.5) {
      throw new Error(
        "The new text is too long for the space this line is in: its end would be hidden. Try something shorter.",
      );
    }
  }
}

/**
 * The replacements that redraw a line with encoded text. `tail` is drawn straight after the new
 * text in the first op (more lines of a paragraph), and must leave the text state as it found it.
 */
export function lineReplacements(
  setup: LineSetup,
  encoded: Pick<Encoded, "pieces" | "advance">,
  standardName: string | null,
  edits: EditMap,
  tail = "",
): void {
  for (const op of setup.ops) {
    const [from, to] = setup.ranges.get(op) as [number, number];
    // Before and after the line, the op's own glyphs and moves are kept as they were.
    const before = showItems(op.items.slice(0, from));
    const after = op.items.slice(to + 1);
    let drawn = 0;
    for (let i = from; i <= to; i++) {
      drawn += (op.items[i] as Item).tx;
    }
    const parts: string[] = [];
    const prefix = linePrefix(op);
    if (prefix) {
      parts.push(prefix);
    }
    if (before) {
      parts.push(`[${before}] TJ`);
    }
    let advance = 0;
    if (op === setup.first) {
      parts.push(...drawRuns(encoded.pieces, op, setup.font, standardName));
      advance = encoded.advance;
    }
    // A move the length of what's gone, so whatever comes next stays where it was.
    const n = (-(drawn - advance) * 1000) / (op.fs * op.th);
    const rest = [Math.abs(n) > 1e-4 ? formatNumber(n) : "", showItems(after)]
      .filter(Boolean)
      .join(" ");
    if (rest) {
      parts.push(`[${rest}] TJ`);
    }
    if (op === setup.first && tail) {
      parts.push(tail);
    }
    addEdit(edits, op, parts.join(" "));
  }
}

export function addEdit(edits: EditMap, place: Place, text: string): void {
  const list = edits.get(place.stream) ?? [];
  list.push({ start: place.start, end: place.end, text });
  edits.set(place.stream, list);
}

/**
 * Drop marked content giving the old text of rewritten lines as "actual text" (it would still
 * read as the old words), sort the replacements and refuse overlapping ones.
 */
export function finishEdits(edits: EditMap, setups: LineSetup[]): EditMap {
  const ranges = new Map<ShowOp, [number, number]>();
  for (const s of setups) {
    for (const [op, r] of s.ranges) {
      ranges.set(op, r);
    }
  }
  const whole = (o: ShowOp) => {
    const r = ranges.get(o);
    return r !== undefined && r[0] === 0 && r[1] === o.items.length - 1;
  };
  const seen = new Set<Marked>();
  for (const op of ranges.keys()) {
    for (const m of op.marked) {
      if (seen.has(m) || !m.actualText || !m.end) {
        continue;
      }
      seen.add(m);
      if (m.ops.every(whole)) {
        addEdit(edits, m.begin, "");
        addEdit(edits, m.end, "");
      }
    }
  }
  for (const list of edits.values()) {
    list.sort((a, b) => a.start - b.start);
    for (let i = 1; i < list.length; i++) {
      if ((list[i] as { start: number }).start < (list[i - 1] as { end: number }).end) {
        throw new Error("This text's drawing instructions overlap, so it can't be edited safely.");
      }
    }
  }
  return edits;
}

export function firstGlyphOf(line: PageLine, ops: ShowOp[], id: number): Glyph {
  // The glyph drawing the line's first character; the new text starts where its op starts.
  const all = ops.flatMap((op) => op.glyphs.filter((g) => g.line === id));
  for (const ch of line.chars) {
    if (/\s/.test(ch.c)) {
      continue;
    }
    const g = all.find((g) => Math.hypot(g.x - ch.x, g.y - ch.y) <= MATCH_TOLERANCE);
    if (g) {
      return g;
    }
  }
  return all[0] as Glyph;
}

/** Operators that an op does before drawing (a line move for ' and "), kept as they were. */
export function linePrefix(op: ShowOp): string {
  if (op.op === "'") {
    return "T* ";
  }
  if (op.op === '"') {
    const [aw, ac] = op.operands as [Operand, Operand];
    return `${formatNumber(num(aw))} Tw ${formatNumber(num(ac))} Tc T* `;
  }
  return "";
}

/** Items of a text-showing operator, as the inside of a TJ array. */
export function showItems(items: Item[]): string {
  const parts: string[] = [];
  let run: number[] = [];
  for (const item of items) {
    if ("glyph" in item) {
      run.push(...item.bytes);
      continue;
    }
    if (run.length > 0) {
      parts.push(hexString(run));
    }
    run = [];
    parts.push(formatNumber(item.value));
  }
  if (run.length > 0) {
    parts.push(hexString(run));
  }
  return parts.join(" ");
}

function showPieces(pieces: Piece[], twoByte: boolean): string {
  const parts: string[] = [];
  for (const p of pieces) {
    if ("gap" in p) {
      parts.push(formatNumber(-p.gap));
      continue;
    }
    const bytes: number[] = [];
    for (const code of p.codes) {
      if (twoByte) {
        bytes.push(code >> 8, code & 0xff);
      } else {
        bytes.push(code);
      }
    }
    parts.push(hexString(bytes));
  }
  return parts.join(" ");
}

/** The first font that has a character, and its code there. */
function firstWith(
  fonts: [number, FontInfo][],
  ch: string,
): { font: number; info: FontInfo; code: number } | null {
  for (const [font, info] of fonts) {
    const code = info.encode(ch);
    if (code !== null) {
      return { font, info, code };
    }
  }
  return null;
}

/**
 * The new text in fonts: each character in the first font that has it. A space no font can
 * draw (common in TeX fonts, which leave gaps instead) becomes a gap of `spaceGap` thousandths
 * of the font size. Fonts come with their number in Piece (0 own, 1 standard).
 *
 * Word spacing (Tw) applies to one-byte spaces. The standard font keeps the line's word
 * spacing when the line's own font showed it (a simple font); when the line's font is a
 * two-byte one, where Tw never applied, it's turned off for the standard font (drawRuns).
 */
export function encode(
  text: string,
  fonts: [number, FontInfo][],
  op: Pick<ShowOp, "fs" | "tc" | "tw" | "th">,
  spaceGap: number,
  ownTwoByte: boolean,
  extra: { lead?: number; space?: number; letter?: number; paints?: (string | null)[] } = {},
): Encoded {
  const pieces: Piece[] = [];
  const missing: string[] = [];
  let advance = 0;
  let usesOwn = false;
  // A move before the text (to align it) and after each space or each character (to justify
  // it), in thousandths of the font size.
  const gap = (value: number) => {
    if (Math.abs(value) < 1e-3) {
      return;
    }
    const last = pieces.at(-1);
    if (last && "gap" in last) {
      last.gap += value;
    } else {
      pieces.push({ gap: value });
    }
    advance += (value / 1000) * op.fs * op.th;
  };
  gap(extra.lead ?? 0);
  const chars = [...text];
  chars.forEach((ch, i) => {
    const normal = ch === "\u00a0" ? " " : ch;
    encodeChar(ch, normal, extra.paints?.[i] ?? undefined);
    if (normal === " " && extra.space) {
      gap(extra.space);
    }
    if (extra.letter && i < chars.length - 1) {
      gap(extra.letter);
    }
  });
  return { pieces, advance, missing, usesOwn };

  function encodeChar(ch: string, normal: string, paint?: string): void {
    const found = firstWith(fonts, normal);
    if (!found) {
      if (normal === " ") {
        gap(spaceGap);
      } else if (!missing.includes(ch)) {
        missing.push(ch);
      }
      return;
    }
    const { font, info, code } = found;
    if (font === 0) {
      usesOwn = true;
    }
    const last = pieces.at(-1);
    if (last && "codes" in last && last.font === font && last.paint === paint) {
      last.codes.push(code);
    } else {
      pieces.push(paint === undefined ? { font, codes: [code] } : { font, codes: [code], paint });
    }
    // Word spacing: only for a one-byte space, and not while a standard font stands in.
    const tw = !info.twoByte && code === 32 && !(font === 1 && ownTwoByte) ? op.tw : 0;
    advance += ((info.width(code) / 1000) * op.fs + op.tc + tw) * op.th;
  }
}

/**
 * Where the glyphs are that an edit of the lines in `lines` redraws (page space): those of the
 * lines drawn by an operator the plan rewrites. The new text goes where they were.
 */
export function rewrittenGlyphs(
  analysis: PageAnalysis,
  plan: Pick<EditPlan, "edits">,
  lines: number[],
): { x: number; y: number }[] {
  const mine = new Set(lines);
  return analysis.glyphs
    .filter(
      (g) => mine.has(g.line) && plan.edits.get(g.op.stream)?.some((e) => e.start === g.op.start),
    )
    .map((g) => ({ x: g.x, y: g.y }));
}

let hideNewText = false;

/**
 * Run `fn` (which plans an edit) so that the new text it plans is drawn invisibly (render mode
 * 3) and everything else is as planned. The page made from that plan, drawn, is the page as the
 * edit leaves it but for the new glyphs: what differs from the real edit is their ink.
 */
export function withHiddenNewText<T>(fn: () => T): T {
  hideNewText = true;
  try {
    return fn();
  } finally {
    hideNewText = false;
  }
}

/**
 * The operators that draw encoded text: TJ arrays, switching to the standard font (and back)
 * where it's used. Word spacing is turned off while the standard font is in use.
 */
export function drawRuns(
  pieces: Piece[],
  op: ShowOp,
  own: FontInfo,
  standardName: string | null,
): string[] {
  const parts: string[] = [];
  let current = 0;
  let run: Piece[] = [];
  // The paint (colours, render mode) the op had; pieces of another paint switch to theirs and
  // the op's own is put back after, for what follows.
  let paint = op.paint;
  const size = formatNumber(op.fs);
  const flush = () => {
    if (run.length > 0) {
      parts.push(`[${showPieces(run, current === 0 && own.twoByte)}] TJ`);
    }
    run = [];
  };
  // Word spacing never applied to the two-byte font's spaces, so it's off for the standard one.
  const resetTw = own.twoByte && op.tw !== 0;
  const switchTo = (font: number) => {
    flush();
    if (font === current || !standardName) {
      return;
    }
    if (font === 1) {
      if (resetTw) {
        parts.push("0 Tw");
      }
      parts.push(`${formatName(standardName)} ${size} Tf`);
    } else {
      parts.push(`${formatName(op.fontResource as string)} ${size} Tf`);
      if (resetTw) {
        parts.push(`${formatNumber(op.tw)} Tw`);
      }
    }
    current = font;
  };
  for (const piece of pieces) {
    if ("codes" in piece && piece.font !== current) {
      switchTo(piece.font);
    }
    if ("codes" in piece && piece.paint !== undefined && piece.paint !== paint) {
      flush();
      parts.push(piece.paint);
      if (hideNewText) {
        parts.push("3 Tr");
      }
      paint = piece.paint;
    }
    run.push(piece);
  }
  switchTo(0);
  flush();
  if (paint !== op.paint && op.paint !== null) {
    parts.push(op.paint);
  }
  if (hideNewText) {
    parts.unshift("3 Tr");
    if (paint === op.paint || op.paint === null) {
      parts.push(op.paint ?? `${formatNumber(op.tr)} Tr`);
    }
  }
  return parts;
}

/** A space's width on this line in thousandths of the font size, from the gaps between words. */
function estimateSpace(line: PageLine, ops: ShowOp[], id: number): number {
  const op = ops[0] as ShowOp;
  const unit = Math.hypot((op.trm as Matrix6)[0], (op.trm as Matrix6)[1]);
  const space = op.font?.encode(" ");
  if (space !== null && space !== undefined && op.font) {
    return op.font.width(space);
  }
  const glyphs = ops.flatMap((o) => o.glyphs.filter((g) => g.line === id));
  const gaps: number[] = [];
  for (let i = 0; i + 1 < line.chars.length; i++) {
    const ch = line.chars[i] as PageChar;
    if (ch.c !== " ") {
      continue;
    }
    const before = glyphs.find((g) => Math.hypot(g.ex - ch.x, g.ey - ch.y) <= 0.5);
    const next = line.chars[i + 1] as PageChar;
    if (!before) {
      continue;
    }
    const gap = Math.hypot(next.x - before.ex, next.y - before.ey);
    if (gap > 0 && unit > 0) {
      gaps.push((gap / unit) * 1000);
    }
  }
  if (gaps.length === 0) {
    return 300;
  }
  gaps.sort((a, b) => a - b);
  return Math.min(Math.max(gaps[Math.floor(gaps.length / 2)] as number, 150), 600);
}

/**
 * The standard font closest to a line's font: the same weight and slant, and of Helvetica,
 * Times and Courier the family that matches its style and comes closest to its widths.
 */
function pickStandardFont(font: FontInfo, line: PageLine, ops: ShowOp[], id: number): StandardFont {
  const style = mergeStyle(font.style, line.style);
  const glyphs = ops.flatMap((o) => o.glyphs.filter((g) => g.line === id));
  const original = glyphs.reduce((sum, g) => sum + (g.op.font?.width(g.code) ?? 0), 0);
  const text = glyphs.map((g) => g.text).join("");
  let best: StandardFont = standardFontFor("Helvetica", style);
  let bestScore = Number.POSITIVE_INFINITY;
  for (const family of ["Helvetica", "Times", "Courier"] as const) {
    const name = standardFontFor(family, style);
    const info = standardFontInfo(name);
    let width = 0;
    for (const ch of text) {
      const code = info.encode(ch);
      width += code === null ? 500 : info.width(code);
    }
    const ratio = original > 0 && width > 0 ? Math.abs(Math.log(width / original)) : 0;
    const wanted = style.mono ? "Courier" : style.serif ? "Times" : "Helvetica";
    const score = ratio + (family === wanted ? 0 : 0.35);
    if (score < bestScore) {
      bestScore = score;
      best = name;
    }
  }
  return best;
}

/** A resource name for a standard font: ours if the page has it already, else one not in use. */
export function freeFontName(analysis: PageAnalysis, font: StandardFont): string {
  const base = `PdfoStd${font.replace(/[^A-Za-z]/g, "")}`;
  let name = base;
  for (let i = 2; analysis.fontNames.has(name) && analysis.fontNames.get(name) !== font; i++) {
    name = `${base}${i}`;
  }
  return name;
}

export function quoteList(chars: string[]): string {
  const q = chars.map((c) => `“${c}”`);
  if (q.length === 1) {
    return q[0] as string;
  }
  return `${q.slice(0, -1).join(", ")} and ${q.at(-1)}`;
}

// ---------------------------------------------------------------------------------------------
// Making the edit

export interface MadeEdit {
  contents: mupdf.PDFObject;
  resources: mupdf.PDFObject | null;
  /** Objects created, to delete if the edit is dropped. */
  created: mupdf.PDFObject[];
}

/** Create the new content streams (and font) for a plan. Nothing on the page changes yet. */
export function makeEdit(
  pdf: mupdf.PDFDocument,
  index: number,
  analysis: PageAnalysis,
  plan: Pick<EditPlan, "edits" | "addFont">,
): MadeEdit {
  const pageObj = pdf.findPage(index);
  const created: mupdf.PDFObject[] = [];
  const replaced = new Map<number, mupdf.PDFObject>();
  for (const [s, list] of plan.edits) {
    const original = (analysis.streams[s] as { bytes: Uint8Array }).bytes;
    const bytes = splice(original, list);
    const stream = pdf.addStream(bytes, pdf.newDictionary());
    created.push(stream);
    replaced.set(s, stream);
  }
  const old = pageObj.get("Contents");
  let contents: mupdf.PDFObject;
  if (old.isArray()) {
    contents = pdf.newArray();
    for (let i = 0; i < old.length; i++) {
      contents.push(replaced.get(i) ?? old.get(i));
    }
  } else {
    contents = replaced.get(0) ?? old;
  }
  let resources: mupdf.PDFObject | null = null;
  if (plan.addFont) {
    const current = pageObj.getInheritable("Resources");
    resources = current.isDictionary() ? copyContainer(pdf, current) : pdf.newDictionary();
    const fonts = resources.get("Font");
    const fontDict = fonts.isDictionary() ? copyContainer(pdf, fonts) : pdf.newDictionary();
    const existing = fontDict.get(plan.addFont.name);
    const base = existing.isDictionary() ? existing.get("BaseFont") : null;
    if (!(base?.isName() && base.asName() === plan.addFont.font)) {
      const font = standardFontObject(pdf, plan.addFont.font);
      created.push(font);
      fontDict.put(plan.addFont.name, font);
    }
    resources.put("Font", fontDict);
  }
  return { contents, resources, created };
}

/** Apply byte-range replacements (sorted, not overlapping) to a stream's bytes. */
export function splice(
  bytes: Uint8Array,
  edits: readonly { start: number; end: number; text: string }[],
): Uint8Array {
  const parts: Uint8Array[] = [];
  let at = 0;
  const regular = (c: number | undefined) =>
    c !== undefined &&
    !(c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32) &&
    !"()<>[]{}/%".includes(String.fromCharCode(c));
  for (const e of edits) {
    parts.push(bytes.subarray(at, e.start));
    let text = e.text;
    // Keep tokens apart from whatever is next to them.
    if (text && regular(bytes[e.start - 1]) && regular(text.charCodeAt(0))) {
      text = ` ${text}`;
    }
    if (text && regular(bytes[e.end]) && regular(text.charCodeAt(text.length - 1))) {
      text = `${text} `;
    }
    parts.push(latin1Bytes(text));
    at = e.end;
  }
  parts.push(bytes.subarray(at));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function latin1Bytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) {
    out[i] = s.charCodeAt(i) & 0xff;
  }
  return out;
}

/**
 * The characters of `a` with no partner in `b`: the same character, within a tenth of a point
 * (or `within`, up to a point; a cell grid keeps it quick).
 */
export function partnerless(a: PageChar[], b: PageChar[], within = 0.1): Set<PageChar> {
  const cell = (v: number) => Math.floor(v);
  const grid = new Map<string, PageChar[]>();
  for (const ch of b) {
    const key = `${cell(ch.x)}:${cell(ch.y)}`;
    const list = grid.get(key);
    if (list) {
      list.push(ch);
    } else {
      grid.set(key, [ch]);
    }
  }
  const used = new Set<PageChar>();
  const missing = new Set<PageChar>();
  for (const ch of a) {
    const partner = freePartner(grid, ch, used, within);
    if (partner) {
      used.add(partner);
    } else {
      missing.add(ch);
    }
  }
  return missing;
}

/** The same character as `ch` within a distance of it that has no partner yet, or null. */
function freePartner(
  grid: ReadonlyMap<string, PageChar[]>,
  ch: PageChar,
  used: ReadonlySet<PageChar>,
  within: number,
): PageChar | null {
  const cx = Math.floor(ch.x);
  const cy = Math.floor(ch.y);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (const h of grid.get(`${cx + dx}:${cy + dy}`) ?? []) {
        const near = Math.abs(h.x - ch.x) <= within && Math.abs(h.y - ch.y) <= within;
        if (near && h.c === ch.c && !used.has(h)) {
          return h;
        }
      }
    }
  }
  return null;
}

/**
 * The text of `lines` (in the order given) that isn't text which was already on the page and
 * is still where it was: what an edit of the lines in `group` put there, without spaces. Text
 * beside the edited line that MuPDF now lists in the same line is left out.
 */
export function replacementReadback(
  before: PageAnalysis,
  group: ReadonlySet<number>,
  lines: PageLine[],
): string {
  const kept = before.raw
    .filter((_, i) => !group.has(before.groupOf[i] as number))
    .flatMap((l) => l.chars);
  const added = partnerless(
    lines.flatMap((l) => l.chars),
    kept,
  );
  return lines
    .map((l) =>
      l.chars
        .filter((ch) => added.has(ch))
        .map((ch) => ch.c)
        .join(""),
    )
    .join(" ")
    .normalize("NFKC")
    .replace(/\s+/g, "");
}

const squash = (s: string) => s.replace(/\s+/g, "");

/** Whether text (without spaces) is on the page in the box it had. */
function isStillAt(after: PageLine[], text: string, box: Rect4): boolean {
  return after.some((l) => squash(l.text).includes(text) && contains(l.bbox, box, 0.6));
}

/** Whether every line but the edited one is where it was. */
function othersStillThere(before: PageAnalysis, id: number, after: PageLine[]): boolean {
  return before.raw.every((old, i) => {
    const want = before.groupOf[i] === id ? "" : squash(old.text);
    return !want || isStillAt(after, want, old.bbox);
  });
}

/**
 * Whether the edited line's old words are still where they were, though the new text doesn't
 * have them (shortening "Paper Co." to "Paper" must not leave the old line behind).
 */
function oldWordsLeft(
  before: PageAnalysis,
  id: number,
  after: PageLine[],
  wanted: string,
): boolean {
  if (before.infos[id]?.direction === "rtl") {
    return false;
  }
  return before.raw.some((old, i) => {
    const was = before.groupOf[i] === id ? squash(old.text) : "";
    return was !== "" && !wanted.includes(was) && isStillAt(after, was, old.bbox);
  });
}

/**
 * After an edit: every other line must still be there, where it was (it may have joined the
 * edited line), and the new text must be on the page.
 */
export function editLooksRight(
  before: PageAnalysis,
  id: number,
  after: PageLine[],
  newText: string,
  /** The lines' text in reading order, when that isn't MuPDF's (right-to-left text). */
  givenTexts?: string[],
): boolean {
  const afterTexts = givenTexts ?? after.map((l) => l.text);
  const wanted = squash(newText);
  if (!othersStillThere(before, id, after) || oldWordsLeft(before, id, after, wanted)) {
    return false;
  }
  if (!wanted) {
    return true;
  }
  // Text read right to left or turned can't be isolated in reading order: it only has to be
  // somewhere in the lines.
  const loose = givenTexts !== undefined;
  const turned = (before.infos[id]?.rotation ?? 0) !== 0;
  if ((loose || turned) && afterTexts.some((t) => squash(t).includes(wanted))) {
    return true;
  }
  const rows = before.raw.filter((_, i) => before.groupOf[i] === id).map((l) => l.bbox);
  const top = Math.min(...rows.map((r) => r[1]));
  const bottom = Math.max(...rows.map((r) => r[3]));
  // The lines of the edited row that weren't there as they were (the slashes between hints).
  // Pieces of the line that now sit further apart can be listed as lines of their own (a label
  // and its hint, once the label is shorter): the new text is then across those, in order.
  const near = after
    .map((l, i) => ({ l, t: afterTexts[i] as string }))
    .filter(({ l }) => (l.bbox[1] + l.bbox[3]) / 2 >= top && (l.bbox[1] + l.bbox[3]) / 2 <= bottom)
    .filter(
      ({ l }) =>
        !before.raw.some(
          (o, i) =>
            before.groupOf[i] !== id &&
            o.text === l.text &&
            o.bbox.every((v, k) => Math.abs(v - (l.bbox[k] as number)) < 0.5),
        ),
    )
    .sort((a, b) => a.l.bbox[0] - b.l.bbox[0]);
  if (loose || turned) {
    return squash(near.map((n) => n.t).join(" ")).includes(wanted);
  }
  // Exactly what was typed, once the text already beside it is taken out: "Hix" is not "Hi".
  const ordered = near
    .map((n) => n.l)
    .sort((a, b) => a.bbox[3] - b.bbox[3] || a.bbox[0] - b.bbox[0]);
  return replacementReadback(before, new Set([id]), ordered) === wanted.normalize("NFKC");
}
