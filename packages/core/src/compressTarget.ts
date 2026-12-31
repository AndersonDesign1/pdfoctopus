// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Compress to a target size: try the presets from lossless upward, then search settings below
// "smallest" for the least lossy copy that fits. No MuPDF in here, so the UI thread can use it
// (the compressions themselves run in the worker, one at a time).

import type { CompressSetting, CustomCompress } from "./compress";

/**
 * Most compressions tried for one target: up to 3 presets, 1 check of the lowest setting
 * there is, and 4 steps of a binary search over 16 settings between them (log2 16 = 4).
 * Each one rebuilds the file, so this keeps a large file to a bounded time.
 */
export const MAX_ATTEMPTS = 8;

/**
 * Settings below "smallest", from least to most lossy: 16 steps, dpi falling from 105 to 36 and
 * JPEG quality from 55 to 25. Smaller files come from higher steps, so a binary search over
 * the steps finds the least lossy one that fits.
 */
const LADDER: CustomCompress[] = Array.from({ length: 16 }, (_, i) => ({
  dpi: Math.round(105 - (69 * i) / 15),
  quality: Math.round(55 - (30 * i) / 15),
}));

/** What one compression produced. */
export interface Attempt {
  bytes: Uint8Array;
  images: number;
}

/** The outcome of a search for a target size. */
export interface TargetResult extends Attempt {
  /** Whether the copy is under the target. */
  reached: boolean;
  /** Bytes over the target when it wasn't reached (0 when it was). */
  over: number;
  /** The setting used. */
  setting: CompressSetting;
  /** How many compressions were tried. */
  attempts: number;
}

/** Thrown when the user cancels a search for a target size. */
export class CompressCancelled extends Error {
  constructor() {
    super("Compression cancelled");
    this.name = "CompressCancelled";
  }
}

export interface TargetOptions {
  /** Checked before each compression: abort to stop the search (it can't stop one in progress). */
  signal?: AbortSignal;
  /** Called as each compression starts, with how many were tried so far. */
  onAttempt?: (attempt: number, setting: CompressSetting) => void;
}

/**
 * Find the best-looking copy under `target` bytes. Presets are tried from lossless upward, and
 * the first that fits wins. If none does, the settings below "smallest" are binary searched
 * for the least lossy one that fits. When nothing fits, the smallest copy made is returned
 * with `reached: false` and how far over it is. `compress` makes one copy; it's passed in so
 * that it can run in the worker one step at a time, which keeps the page responsive and lets a
 * cancel take effect between steps. Always a new copy: nothing here touches the open file.
 */
export async function compressToTarget(
  compress: (setting: CompressSetting) => Promise<Attempt>,
  target: number,
  options: TargetOptions = {},
): Promise<TargetResult> {
  if (!Number.isFinite(target) || target < 1) {
    throw new Error("Choose a size above zero");
  }
  let attempts = 0;
  const seen: { smallest: TargetResult | null } = { smallest: null };

  const tryIt = async (setting: CompressSetting): Promise<TargetResult> => {
    if (options.signal?.aborted) {
      throw new CompressCancelled();
    }
    options.onAttempt?.(attempts + 1, setting);
    const made = await compress(setting);
    attempts++;
    const result: TargetResult = {
      ...made,
      reached: made.bytes.byteLength <= target,
      over: Math.max(0, made.bytes.byteLength - target),
      setting,
      attempts,
    };
    const { smallest } = seen;
    if (!smallest || result.bytes.byteLength < smallest.bytes.byteLength) {
      seen.smallest = result;
    }
    return result;
  };
  const final = (best: TargetResult): TargetResult => ({ ...best, attempts });

  let last: TargetResult | null = null;
  for (const preset of ["high", "balanced", "smallest"] as const) {
    last = await tryIt(preset);
    if (last.reached) {
      return final(last);
    }
  }

  // The lowest step first: if even that doesn't fit, nothing will. This is tried even when
  // "smallest" shrank no pictures: its pixel limit is far higher than the lowest step's, so a
  // picture it left alone can still shrink here.
  const lowest = await tryIt(LADDER.at(-1) as CustomCompress);
  if (!lowest.reached) {
    return final(seen.smallest ?? lowest);
  }

  let best = lowest;
  let lo = 0;
  let hi = LADDER.length - 1; // known to fit
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const tried = await tryIt(LADDER[mid] as CustomCompress);
    if (tried.reached) {
      best = tried;
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  return final(best);
}
