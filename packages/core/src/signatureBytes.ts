// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The signature's place in the file's bytes: its /ByteRange, the hex string it leaves out, and
// where saved versions of the file end.

import type { ByteRange } from "./signature";

/** The largest signature (CMS, in bytes) that's read. */
export const MAX_CONTENTS = 1_048_576;

const LT = 0x3c;

const GT = 0x3e;

const latin1 = new TextDecoder("latin1");

/** The end of a saved version: "startxref", the offset, "%%EOF" and at most a line end. */
const REVISION_END = /startxref\s+\d+\s*%%EOF(?:\r\n|\r|\n)?$/;

/**
 * Whether a saved version of the file ends at `end`: the bytes just before it are "startxref",
 * a number and "%%EOF" (perhaps with a line end). A "%%EOF" anywhere else, such as inside a
 * string or stream, doesn't count.
 */
export function endsRevisionAt(bytes: Uint8Array, end: number): boolean {
  if (end < 5 || end > bytes.length) {
    return false;
  }
  return REVISION_END.test(latin1.decode(bytes.subarray(Math.max(0, end - 64), end)));
}

/**
 * Where the saved versions of the file end: just after each "%%EOF" that follows "startxref"
 * and a number. Only used to number the versions; at most 100,000 "%%EOF"s are looked at.
 */
export function revisionEnds(bytes: Uint8Array): number[] {
  const out: number[] = [];
  const marker = [0x25, 0x25, 0x45, 0x4f, 0x46]; // %%EOF
  let seen = 0;
  for (let i = 0; i + 5 <= bytes.length && seen < 100_000; i++) {
    if (bytes[i] !== 0x25) {
      continue;
    }
    let k = 1;
    while (k < 5 && bytes[i + k] === marker[k]) {
      k++;
    }
    if (k < 5) {
      continue;
    }
    seen++;
    if (endsRevisionAt(bytes, i + 5)) {
      out.push(i + 5);
    }
  }
  return out;
}

function isHexDigit(c: number): boolean {
  return (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
}

function isWhite(c: number): boolean {
  return c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0x00;
}

function hexValue(c: number): number {
  if (c <= 0x39) {
    return c - 0x30;
  }
  if (c <= 0x46) {
    return c - 0x41 + 10;
  }
  return c - 0x61 + 10;
}

/** Decode a hex string's digits (between "<" and ">"), or null if it isn't one. */
export function decodeHex(bytes: Uint8Array, from: number, to: number): Uint8Array | null {
  const digits: number[] = [];
  for (let i = from; i < to; i++) {
    const c = bytes[i] as number;
    if (isHexDigit(c)) {
      digits.push(hexValue(c));
    } else if (!isWhite(c)) {
      return null;
    }
  }
  if (digits.length % 2) {
    digits.push(0);
  }
  const out = new Uint8Array(digits.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = ((digits[2 * i] as number) << 4) | (digits[2 * i + 1] as number);
  }
  return out;
}

/** The length of the DER element at the start of `der` (tag, length and value), or null. */
export function derLength(der: Uint8Array): number | null {
  if (der.length < 2) {
    return null;
  }
  const first = der[1] as number;
  if (first < 0x80) {
    return 2 + first <= der.length ? 2 + first : null;
  }
  const n = first & 0x7f;
  if (n === 0 || n > 4 || der.length < 2 + n) {
    return null;
  }
  let length = 0;
  for (let i = 0; i < n; i++) {
    length = length * 256 + (der[2 + i] as number);
  }
  const total = 2 + n + length;
  return total <= der.length ? total : null;
}

/**
 * Check a byte range against the file: it must start at 0, leave out exactly one hex string
 * (the signature), and end where a saved version of the file ends. Returns the signature's
 * bytes and any problems.
 */
export function checkByteRange(
  bytes: Uint8Array,
  range: ByteRange,
): { contents: Uint8Array; problems: string[] } {
  const [a, aLength, b, bLength] = range;
  const problems: string[] = [];
  const none = new Uint8Array(0);
  if (!range.every((v) => Number.isSafeInteger(v) && v >= 0)) {
    return { contents: none, problems: ["Its byte range isn't valid."] };
  }
  if (a !== 0) {
    problems.push("Its byte range doesn't start at the beginning of the file.");
  }
  const end = b + bLength;
  if (aLength < 1 || b <= aLength || end > bytes.length) {
    problems.push("Its byte range doesn't fit the file.");
    return { contents: none, problems };
  }
  if (bytes[aLength] !== LT || bytes[b - 1] !== GT) {
    problems.push("Its byte range leaves out more than the signature.");
    return { contents: none, problems };
  }
  if (b - aLength - 2 > MAX_CONTENTS * 2) {
    problems.push("The signature is too large to check.");
    return { contents: none, problems };
  }
  const decoded = decodeHex(bytes, aLength + 1, b - 1);
  if (!decoded) {
    problems.push("Its byte range leaves out more than the signature.");
    return { contents: none, problems };
  }
  // BER with an indefinite length (0x80) is kept whole: its end isn't known until parsed.
  const indefinite = decoded[1] === 0x80;
  const length = indefinite ? decoded.length : derLength(decoded);
  if (decoded[0] !== 0x30 || length === null) {
    problems.push("The signature can't be read.");
    return { contents: none, problems };
  }
  if (!endsRevisionAt(bytes, end)) {
    problems.push("Its byte range doesn't end where a saved version ends.");
  }
  return { contents: decoded.slice(0, length), problems };
}

/** A PDF date ("D:20261119143000Z", "D:20230104120000-05'00'") in ms since 1970. */
export function parsePdfDate(text: string): number | undefined {
  const m =
    /^(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?\s*(?:([Zz+-])(\d{2})?'?(\d{2})?'?)?/.exec(
      text.trim(),
    );
  if (!m) {
    return undefined;
  }
  const n = (s: string | undefined, d: number) => (s === undefined ? d : Number(s));
  let t = Date.UTC(n(m[1], 0), n(m[2], 1) - 1, n(m[3], 1), n(m[4], 0), n(m[5], 0), n(m[6], 0));
  if (m[7] === "+" || m[7] === "-") {
    const offset = (n(m[8], 0) * 60 + n(m[9], 0)) * 60_000;
    t += m[7] === "+" ? -offset : offset;
  }
  return Number.isNaN(t) ? undefined : t;
}
