// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Registers the service worker (public/sw.js), which keeps a copy of the app, MuPDF's
// WebAssembly included, for repeat visits and offline use.

import { isTauri } from "@tauri-apps/api/core";

let registered = false;

/**
 * Register the service worker, once. Called when a PDF engine has finished loading, not at
 * page load (nor when one fails to load, as a fresh one may then be downloading): installing
 * copies every file of the app, and on a first visit that would compete with the engine's own
 * download. Afterwards the files are in the browser's cache, so installing costs little. Production web only: the desktop app already loads
 * everything from disk, and in development it would serve stale files.
 */
export function registerServiceWorker(): void {
  if (registered || !import.meta.env.PROD || isTauri() || !("serviceWorker" in navigator)) return;
  registered = true;
  navigator.serviceWorker.register("/sw.js").catch((err) => {
    // Let the next engine load try again.
    registered = false;
    console.warn("Service worker registration failed", err);
  });
}
