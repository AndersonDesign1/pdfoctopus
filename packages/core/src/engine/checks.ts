// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Checks on what the engine is given, shared by its modules. Each throws in plain words.

export const MAX_ANNOTATION_TEXT = 10_000;

/** Check a [left, top, right, bottom] rectangle: finite numbers, at least 1 point each way. */
export function checkRect(rect: readonly number[]): [number, number, number, number] {
  const [x0, y0, x1, y1] = rect;
  if (rect.length !== 4 || ![x0, y0, x1, y1].every((v) => Number.isFinite(v))) {
    throw new Error("The position isn't valid");
  }
  const r = [x0, y0, x1, y1] as [number, number, number, number];
  if (r[2] - r[0] < 1 || r[3] - r[1] < 1) {
    throw new Error("It's too small");
  }
  return r;
}

export function checkPoint(p: readonly number[]): void {
  if (p.length !== 2 || !p.every((v) => Number.isFinite(v))) {
    throw new Error("A position isn't valid");
  }
}

export function checkColor(c: readonly number[]): [number, number, number] {
  if (c.length !== 3 || !c.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) {
    throw new Error("A colour isn't valid");
  }
  return [c[0], c[1], c[2]] as [number, number, number];
}

export function checkWidth(w: number): number {
  if (!(Number.isFinite(w) && w > 0 && w <= 50)) {
    throw new Error("Line width must be 0 to 50 points");
  }
  return w;
}

export function checkOpacity(o: number): number {
  if (!(Number.isFinite(o) && o >= 0.1 && o <= 1)) {
    throw new Error("Opacity must be 10% to 100%");
  }
  return o;
}

export function checkText(text: string): string {
  const t = text.trim();
  if (!t) {
    throw new Error("Type some text first");
  }
  if (t.length > MAX_ANNOTATION_TEXT) {
    throw new Error("The text is too long");
  }
  return t;
}
