// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Matrices and boxes for editing text: page space, and a frame turned so the text reads along x.

export type Matrix6 = [number, number, number, number, number, number];

export type Rect4 = [number, number, number, number];

export const IDENTITY: Matrix6 = [1, 0, 0, 1, 0, 0];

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

export function finiteMatrix(m: readonly number[]): boolean {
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
export function fromFrame(rotation: number, x: number, y: number): [number, number] {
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

export function intersect(a: Rect4 | null, b: Rect4): Rect4 {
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
