// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A minimal ZIP writer, for downloading several exported files at once. Files are stored,
// not compressed: pictures (PNG, JPEG) are compressed already, and keeping it simple means no
// dependency. No ZIP64, so the whole archive must stay under 4 GB and 65,535 files.
//
// Also a minimal reader (readZip), for tidying the packages MuPDF's Word writer makes
// (word.ts): a part can be copied into a new archive still compressed, or inflated.

export interface ZipEntry {
  name: string;
  bytes: Uint8Array;
  /** The bytes' CRC-32, if worked out already (e.g. as each file was made). */
  crc?: number;
  /**
   * Set when `bytes` are already deflated (copied from another archive): their size once
   * inflated. `crc` must then be given, the CRC-32 of the inflated bytes.
   */
  inflatedSize?: number;
}

/** The largest archive written, in bytes (ZIP without ZIP64 counts to 4 GB). */
export const MAX_ZIP_BYTES = 0xff_ff_ff_fe;
/** The most files in one archive (without ZIP64). */
export const MAX_ZIP_FILES = 0xff_ff;

let crcTable: Uint32Array | null = null;

/** CRC-32 (the one ZIP and PNG use). */
export function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xed_b8_83_20 ^ (c >>> 1) : c >>> 1;
      }
      crcTable[n] = c >>> 0;
    }
  }
  const table = crcTable;
  let crc = 0xff_ff_ff_ff;
  for (let i = 0; i < bytes.length; i++) {
    crc = (table[(crc ^ (bytes[i] as number)) & 0xff] as number) ^ (crc >>> 8);
  }
  return (crc ^ 0xff_ff_ff_ff) >>> 0;
}

/** A date and time in MS-DOS format (local time, two-second steps, from 1980). */
function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.min(Math.max(date.getFullYear(), 1980), 2107);
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/** A ZIP archive of the files, in order. Names are stored as UTF-8. */
export function zipFiles(entries: readonly ZipEntry[], now = new Date()): Uint8Array {
  if (entries.length > MAX_ZIP_FILES) {
    throw new Error("Too many files for one ZIP archive");
  }
  const encoder = new TextEncoder();
  const names = entries.map((e) => encoder.encode(e.name));
  let total = 22;
  for (const [i, e] of entries.entries()) {
    const n = (names[i] as Uint8Array).length;
    if (n > 0xff_ff) {
      throw new Error("A file name is too long");
    }
    total += 30 + n + e.bytes.length + 46 + n;
    if (e.inflatedSize !== undefined && e.crc === undefined) {
      throw new Error("A deflated file needs its CRC-32");
    }
  }
  if (total > MAX_ZIP_BYTES) {
    throw new Error("That's too much for one ZIP archive (4 GB at most): choose fewer pages");
  }

  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  const { time, date } = dosDateTime(now);
  // Bit 11: the names are UTF-8.
  const FLAGS = 0x08_00;
  const offsets: number[] = [];
  const crcs: number[] = [];
  let p = 0;
  for (const [i, e] of entries.entries()) {
    const name = names[i] as Uint8Array;
    const crc = e.crc ?? crc32(e.bytes);
    offsets.push(p);
    crcs.push(crc);
    view.setUint32(p, 0x04_03_4b_50, true); // local file header
    view.setUint16(p + 4, 20, true); // version needed (2.0)
    view.setUint16(p + 6, FLAGS, true);
    view.setUint16(p + 8, e.inflatedSize === undefined ? 0 : 8, true); // stored or deflated
    view.setUint16(p + 10, time, true);
    view.setUint16(p + 12, date, true);
    view.setUint32(p + 14, crc, true);
    view.setUint32(p + 18, e.bytes.length, true);
    view.setUint32(p + 22, e.inflatedSize ?? e.bytes.length, true);
    view.setUint16(p + 26, name.length, true);
    view.setUint16(p + 28, 0, true);
    out.set(name, p + 30);
    out.set(e.bytes, p + 30 + name.length);
    p += 30 + name.length + e.bytes.length;
  }
  const directory = p;
  for (const [i, e] of entries.entries()) {
    const name = names[i] as Uint8Array;
    view.setUint32(p, 0x02_01_4b_50, true); // central directory header
    view.setUint16(p + 4, 20, true); // made by
    view.setUint16(p + 6, 20, true); // version needed
    view.setUint16(p + 8, FLAGS, true);
    view.setUint16(p + 10, e.inflatedSize === undefined ? 0 : 8, true);
    view.setUint16(p + 12, time, true);
    view.setUint16(p + 14, date, true);
    view.setUint32(p + 16, crcs[i] as number, true);
    view.setUint32(p + 20, e.bytes.length, true);
    view.setUint32(p + 24, e.inflatedSize ?? e.bytes.length, true);
    view.setUint16(p + 28, name.length, true);
    // Extra field, comment, disk number, internal and external attributes: all zero.
    view.setUint32(p + 42, offsets[i] as number, true);
    out.set(name, p + 46);
    p += 46 + name.length;
  }
  view.setUint32(p, 0x06_05_4b_50, true); // end of central directory
  view.setUint16(p + 8, entries.length, true);
  view.setUint16(p + 10, entries.length, true);
  view.setUint32(p + 12, p - directory, true);
  view.setUint32(p + 16, directory, true);
  return out;
}

/** A file in an archive read by readZip, as stored there. */
export interface ZipPart {
  name: string;
  /** 0: stored, 8: deflated. */
  method: number;
  /** The CRC-32 of the inflated bytes. */
  crc: number;
  /** The size once inflated. */
  size: number;
  /** The bytes as stored (deflated when `method` is 8). */
  data: Uint8Array;
}

/**
 * The files in a ZIP archive, in the order of its central directory. Only what the writers
 * here and MuPDF's make: no ZIP64, encryption or multi-disk archives. Throws if the archive
 * isn't readable as one.
 */
export function readZip(archive: Uint8Array): ZipPart[] {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const bad = (why: string) => new Error(`Not a readable ZIP archive: ${why}`);
  // The end of central directory record: the last 22 bytes, or more with a comment.
  let end = -1;
  for (let p = archive.length - 22; p >= Math.max(0, archive.length - 22 - 0xff_ff); p--) {
    if (view.getUint32(p, true) === 0x06_05_4b_50) {
      end = p;
      break;
    }
  }
  if (end < 0) {
    throw bad("no end of central directory");
  }
  const count = view.getUint16(end + 10, true);
  let p = view.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  const parts: ZipPart[] = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > archive.length || view.getUint32(p, true) !== 0x02_01_4b_50) {
      throw bad("a damaged central directory");
    }
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const crc = view.getUint32(p + 16, true);
    const stored = view.getUint32(p + 20, true);
    const size = view.getUint32(p + 24, true);
    const nameLength = view.getUint16(p + 28, true);
    const extra = view.getUint16(p + 30, true);
    const comment = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = decoder.decode(archive.subarray(p + 46, p + 46 + nameLength));
    if (flags & 1) {
      throw bad(`${name} is encrypted`);
    }
    if (method !== 0 && method !== 8) {
      throw bad(`${name} is compressed in an unknown way`);
    }
    if (local + 30 > archive.length || view.getUint32(local, true) !== 0x04_03_4b_50) {
      throw bad(`${name} is missing`);
    }
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (start + stored > archive.length) {
      throw bad(`${name} is cut short`);
    }
    parts.push({ name, method, crc, size, data: archive.subarray(start, start + stored) });
    p += 46 + nameLength + extra + comment;
  }
  return parts;
}

/** A part's bytes, inflated if they're deflated, and checked against its size and CRC-32. */
export async function inflatePart(part: ZipPart, limit = MAX_ZIP_BYTES): Promise<Uint8Array> {
  if (part.size > limit) {
    throw new Error(`${part.name} is too large`);
  }
  const bytes =
    part.method === 0
      ? part.data
      : new Uint8Array(
          await new Response(
            new Blob([part.data as Uint8Array<ArrayBuffer>])
              .stream()
              .pipeThrough(new DecompressionStream("deflate-raw")),
          ).arrayBuffer(),
        );
  if (bytes.length !== part.size || crc32(bytes) !== part.crc) {
    throw new Error(`${part.name} is damaged`);
  }
  return bytes;
}

/** Deflates bytes (raw DEFLATE, as ZIP stores them). */
export async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(
    await new Response(
      new Blob([bytes as Uint8Array<ArrayBuffer>])
        .stream()
        .pipeThrough(new CompressionStream("deflate-raw")),
    ).arrayBuffer(),
  );
}
