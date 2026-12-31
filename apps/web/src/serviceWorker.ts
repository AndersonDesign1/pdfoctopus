// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Registers the service worker (public/sw.js), which keeps a copy of the app, MuPDF's
// WebAssembly included, for repeat visits and offline use, and tells the app when a new
// version has been downloaded and is waiting.

import { isTauri } from "@tauri-apps/api/core";

let registered = false;
let updateReady = false;
const listeners = new Set<() => void>();

/** How often an open tab asks whether a new version has been deployed. */
const UPDATE_CHECK_MS = 60 * 60 * 1000;

function announceUpdate(): void {
  if (updateReady) {
    return;
  }
  updateReady = true;
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Call `listener` once a new version of the app has installed and is waiting to take over
 * (straight away if one already is). Not for the first install: that's the version running.
 * Returns a function that stops listening.
 */
export function onUpdateReady(listener: () => void): () => void {
  listeners.add(listener);
  if (updateReady) {
    listener();
  }
  return () => listeners.delete(listener);
}

/** Watch a registration for a new version that finishes installing. */
function watch(registration: ServiceWorkerRegistration): void {
  // A worker that's installed while another version is active is a new version, waiting.
  // (With none active, it's the first install, which takes over by itself.) Not the page's
  // controller: after a hard reload the page has none, but an update still waits.
  const follow = (worker: ServiceWorker | null) => {
    worker?.addEventListener("statechange", () => {
      if (worker.state === "installed" && registration.active) {
        announceUpdate();
      }
    });
  };
  if (registration.waiting && registration.active) {
    announceUpdate();
  }
  // One already installing (register() normally resolves only after it has finished, but
  // to be safe), and later ones.
  follow(registration.installing);
  registration.addEventListener("updatefound", () => follow(registration.installing));
  // Browsers only look for a new version when a page loads (or about once a day), and a PDF
  // can stay open for hours. Look now and then, and when the connection comes back.
  const check = () => {
    registration.update().catch(() => {
      // Offline, or the server is down: the next check tries again.
    });
  };
  setInterval(check, UPDATE_CHECK_MS);
  window.addEventListener("online", check);
}

/**
 * Register the service worker, once. Called when a PDF engine has finished loading, not at
 * page load (nor when one fails to load, as a fresh one may then be downloading): installing
 * copies every file of the app, and on a first visit that would compete with the engine's own
 * download. Afterwards the files are in the browser's cache, so installing costs little. Production web only: the desktop app already loads
 * everything from disk, and in development it would serve stale files.
 */
export function registerServiceWorker(): void {
  if (registered || !import.meta.env.PROD || isTauri() || !("serviceWorker" in navigator)) {
    return;
  }
  registered = true;
  // The app's own folder: "/", or "/app/" on pdfoctopus.app (vite.config.ts).
  const base = import.meta.env.BASE_URL;
  navigator.serviceWorker.register(`${base}sw.js`, { scope: base }).then(watch, (err) => {
    // Let the next engine load try again.
    registered = false;
    console.warn("Service worker registration failed", err);
  });
}

/** Ask the waiting version to take over; true if it will (this is the only tab open). */
function askToTakeOver(waiting: ServiceWorker): Promise<boolean> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    // A worker that doesn't answer (an older one, without this message) leaves things as
    // they are, and the reload is then an ordinary one.
    const timer = setTimeout(() => resolve(false), 3000);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(event.data?.updating === true);
    };
    waiting.postMessage({ type: "update-now" }, [channel.port2]);
  });
}

/**
 * Reload into the new version. The caller makes sure nothing unsaved is lost first. If this is
 * the only tab open, the waiting version takes over before the reload, so the new version and
 * its offline copy are used straight away. With other tabs open, it only reloads: the new
 * page still comes from the network (when online), and the new version's offline copy takes
 * over once the other tabs are closed, so they keep every file they need meanwhile.
 */
export async function reloadToUpdate(): Promise<void> {
  const sw = navigator.serviceWorker;
  const waiting = (await sw?.getRegistration())?.waiting;
  if (waiting) {
    // Listening before asking, so the change can't be missed.
    const controllerChanged = new Promise<void>((resolve) => {
      sw.addEventListener("controllerchange", () => resolve(), { once: true });
    });
    if (await askToTakeOver(waiting)) {
      // Reload once the new version controls this page (or after a while regardless).
      await Promise.race([controllerChanged, new Promise((r) => setTimeout(r, 5000))]);
    }
  }
  window.location.reload();
}
