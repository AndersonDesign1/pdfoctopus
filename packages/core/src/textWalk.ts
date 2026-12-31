// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Following a page's content stream operator by operator, keeping the text state and
// transformation, to work out where every glyph it draws lands and which operator draws it.

import type * as mupdf from "mupdf";
import type { Operand, Operation } from "./contentStream";
import { formatName, formatNumber } from "./contentStream";
import type { FontInfo } from "./textFonts";
import { loadFont } from "./textFonts";
import type { Matrix6, Rect4 } from "./textGeometry";
import { apply, finiteMatrix, IDENTITY, intersect, mul, uprightRectangle } from "./textGeometry";

export const MAX_GLYPHS = 400_000;

const MAX_STATE_DEPTH = 256;

const MAX_MARKS = 50_000;

/** The colour space each device colour operator selects (and a later sc/scn then uses). */
const DEVICE_SPACE: Record<string, string> = {
  g: "/DeviceGray cs",
  rg: "/DeviceRGB cs",
  k: "/DeviceCMYK cs",
};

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

export function num(o: Operand | undefined): number {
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
