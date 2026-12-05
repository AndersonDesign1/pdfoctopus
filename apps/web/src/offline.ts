// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Clear messages for what can't work offline. Nearly everything in PDFoctopus runs on the
// device and works offline once the service worker has saved the app (after the first visit,
// once the PDF engine has loaded). What can still need the network:
// - Parts of the app loaded only when first used (the signing code), on a first visit that
//   went offline before the app was saved.
// - The PDF engine itself, in that same case.
// - Trusted timestamps for digital signatures (desktop app only), which ask a timestamp
//   server on the internet.

/** Whether the browser knows it has no network connection. */
export function isOffline(nav: Pick<Navigator, "onLine"> | undefined = globalThis.navigator) {
  return nav?.onLine === false;
}

/** What to say when the PDF engine couldn't be loaded. */
export function engineLoadMessage(offline = isOffline()): string {
  return offline
    ? "You're offline, and the PDF engine hasn't been saved on this device yet. Connect to the " +
        "internet and try again. After one visit online, PDFoctopus works offline."
    : "The PDF engine could not be loaded. Check your connection and try again.";
}

/**
 * Load a part of the app that's only downloaded when first used, with a clear message if it
 * can't be: `what` names it, e.g. "The signing tools".
 */
export async function loadPart<T>(
  what: string,
  load: () => Promise<T>,
  offline: () => boolean = isOffline,
): Promise<T> {
  try {
    return await load();
  } catch (err) {
    const message = offline()
      ? `${what} couldn't be loaded: you're offline, and they haven't been saved on this ` +
        "device yet. Connect to the internet and try again."
      : // Online it may still be the network, or PDFoctopus was updated since the page was
        // loaded (the old files are gone), or the file is damaged: reloading fixes the last two.
        `${what} couldn't be loaded. Check your connection and try again, or reload the page.`;
    throw new Error(message, { cause: err });
  }
}

/** The signing and signature-checking code (PKI.js), loaded when first needed. */
export function loadSigning() {
  return loadPart("The signing tools", () => import("@pdfoctopus/sign"));
}
