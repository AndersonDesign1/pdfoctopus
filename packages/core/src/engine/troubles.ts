// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What MuPDF reports through its log.

import * as mupdf from "mupdf";

// MuPDF reports trouble with a file (damage it repaired, data it couldn't decode, errors it
// threw) through its log. Once it has, its memory is no longer trusted for the next file: the
// fuzzer found damaged files that leave MuPDF's memory subtly corrupted, so that a later, good
// file crashes it. The worker tells the app (onEngineTrouble), which starts a fresh engine
// before opening another file. The messages themselves aren't printed.
let troubles = 0;
const troubleListeners = new Set<() => void>();
function noteTrouble(): void {
  if (troubles++ > 0) {
    return;
  }
  for (const listener of troubleListeners) {
    listener();
  }
  troubleListeners.clear();
}
mupdf.setLog({ error: noteTrouble, warning: noteTrouble });

/** How many errors and warnings MuPDF has reported since it was loaded. */
export function engineTroubles(): number {
  return troubles;
}

/** Call `listener` once, when MuPDF first reports trouble (at once if it already has). */
export function onEngineTrouble(listener: () => void): void {
  if (troubles > 0) {
    listener();
  } else {
    troubleListeners.add(listener);
  }
}
