// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Service worker: keeps a local copy of the app so repeat visits don't download MuPDF's
// ~10 MB WebAssembly again, and the app still opens when the network is slow or down.
//
// - On install, the whole app (the page plus every built file) is cached, so it works
//   offline after the first visit, not only after the second.
// - Files under assets/ have a content hash in their name and never change: cache first.
// - Everything else (the HTML page, favicon): network first, cached copy when offline,
//   so a new deploy is picked up on the next visit. If the network doesn't answer the page
//   within a few seconds, or answers with an error, the cached copy is used.
// - A new version waits until every tab running the old one is closed, so open tabs never
//   lose files they still need. It then activates and deletes cached files it doesn't use, so
//   old versions don't pile up. The one exception is the user's own "Reload now" on the
//   update notice (serviceWorker.ts), which takes over at once, but only when that tab is the
//   only one open and has nothing unsaved (the page checks that, the worker counts the tabs).
// - An HTML page is never stored or served under another file's name: with single-page-app
//   fallback, a missing file comes back as the page with status 200 (it gets a 404 instead).
// - Caching is best effort: if storage is full, responses are still served from the network.
//
// Only same-origin GET requests are handled. PDFs never pass through here: they are read
// from disk by the page and never fetched.

// Every file the current build needs, written in by the build (see vite.config.ts). It also
// makes this file change on every deploy that changes the app, which is how the browser
// knows to install the new version.
const PRECACHE = /* __PRECACHE__ */ ["/"];

// Files the build leaves out of PRECACHE because most people never need them (the CJK
// fallback font). Cached when first used; a new version copies them from an earlier one's
// cache if it had them, so they stay available offline, but never downloads them itself.
const KEEP = /* __KEEP__ */ [];

// Where the app lives: "/", or "/app/" on pdfoctopus.app (the landing page has the root). The
// worker's scope is that folder, so every path below is taken from it.
const BASE = new URL(self.registration.scope).pathname;
const ASSETS = `${BASE}assets/`;

// A hash of this whole file as built, written in by the build. Each version of the service
// worker gets its own cache: a new version fills its cache during install without touching
// the one the running version serves from, and the switch happens only on activate. A
// failed install therefore can't leave a half-updated cache.
const VERSION = /* __VERSION__ */ "dev";
const CACHE = `pdfoctopus-${VERSION}`;

// Match on the URL alone. Files are cached during install by a plain fetch, while the page
// later requests them as module scripts (with an Origin header). If the server sends
// "Vary: Origin", a normal match would miss and the app would fail to load offline.
const MATCH = { ignoreVary: true };

/** Store a response, ignoring failures (e.g. storage full): caching is only an optimisation. */
async function tryPut(cache, key, response) {
  try {
    await cache.put(key, response);
  } catch (err) {
    console.warn("Service worker: could not cache", typeof key === "string" ? key : key.url, err);
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        await Promise.all(
          PRECACHE.map(async (path) => {
            // Hashed files never change, so one already cached by an earlier version is copied
            // instead of downloaded again (unless it is a stray copy of the HTML page). Other
            // files, like the page and the favicon, are always fetched fresh.
            if (path.startsWith(ASSETS)) {
              const existing = await caches.match(path, MATCH);
              const type = existing?.headers.get("content-type") ?? "";
              if (existing && !type.includes("text/html")) {
                return tryPut(cache, path, existing);
              }
            }
            // A failed download fails the install: the browser keeps the current version
            // and tries again later, rather than activating one that can't work offline.
            // Hashed files may come from the browser's HTTP cache: on a first visit the page
            // has just downloaded most of them (MuPDF's .wasm included), and they never change.
            const hashed = path.startsWith(ASSETS);
            const response = await fetch(path, { cache: hashed ? "default" : "no-cache" });
            if (!response.ok) {
              throw new Error(`Could not download ${path}: ${response.status}`);
            }
            // With single-page-app fallback, a missing file comes back as the HTML page with
            // status 200. Never store that under any name but the page's (BASE).
            const type = response.headers.get("content-type") ?? "";
            if (path !== BASE && type.includes("text/html")) {
              throw new Error(`Could not download ${path}: got an HTML page instead`);
            }
            // Storage being full is not a reason to fail: the app still works online.
            await tryPut(cache, path, response);
          }),
        );
        await Promise.all(
          KEEP.map(async (path) => {
            const existing = await caches.match(path, MATCH);
            const type = existing?.headers.get("content-type") ?? "";
            if (existing && !type.includes("text/html")) {
              await tryPut(cache, path, existing);
            }
          }),
        );
      } catch (err) {
        await caches.delete(CACHE);
        throw err;
      }
    })(),
  );
});

/**
 * Remove earlier versions' caches, unless another window could still be running an earlier
 * version. Normally none is: this worker only activates once they have all closed. But after
 * the update notice's "Reload now" (skipWaiting), a window opened just before it took over
 * may still need the old files, so they're kept until only one window is left: checked again
 * on every page load.
 */
async function deleteOldCaches() {
  // A newer version installing or waiting has a cache of its own, which isn't an old one.
  if (self.registration.installing || self.registration.waiting) {
    return;
  }
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  if (windows.length > 1) {
    return;
  }
  for (const key of await caches.keys()) {
    if (key.startsWith("pdfoctopus-") && key !== CACHE) {
      await caches.delete(key);
    }
  }
}

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      await deleteOldCaches();
      await self.clients.claim();
    })(),
  );
});

/** Whether a response is an HTML page. */
function isHtml(response) {
  return (response.headers.get("content-type") ?? "").includes("text/html");
}

/** What a missing file gets instead of the HTML page the server falls back to. */
function notFound() {
  return new Response("Not found", {
    status: 404,
    statusText: "Not Found",
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}

/**
 * A saved copy of a file: this version's, or else another version's. When a new version is
 * waiting to take over, a tab reloaded meanwhile gets the new page (network first) while this
 * worker still runs, and the waiting version has already cached every file that page needs;
 * and after "Reload now" a window still on the old version is served the old version's files.
 * Never an HTML page (an earlier version may have stored one under a file's name).
 */
async function savedCopy(request) {
  const own = await (await caches.open(CACHE)).match(request, MATCH);
  if (own && !isHtml(own)) {
    return own;
  }
  for (const key of await caches.keys()) {
    if (key === CACHE || !key.startsWith("pdfoctopus-")) {
      continue;
    }
    const other = await (await caches.open(key)).match(request, MATCH);
    if (other && !isHtml(other)) {
      return other;
    }
  }
}

async function cacheFirst(request) {
  const cached = await savedCopy(request);
  if (cached) {
    return cached;
  }
  const response = await fetch(request);
  // The page in place of a missing file. (An error keeps its status, even as an HTML page.)
  if (response.ok && isHtml(response)) {
    return notFound();
  }
  if (response.ok) {
    await tryPut(await caches.open(CACHE), request, response.clone());
  }
  return response;
}

/** How long the page may take from the network before the cached copy is used instead. */
const PAGE_TIMEOUT_MS = 4000;

/**
 * The page: from the network, so a new deploy is picked up, and the cached copy when the
 * network fails, answers with an error, or is too slow to answer (a flaky connection).
 */
async function pageNetworkFirst(request, event) {
  const cache = await caches.open(CACHE);
  // A page load is when a window may have closed: see whether old caches can go now.
  event.waitUntil(deleteOldCaches());
  const cached = await cache.match(BASE, MATCH);
  const network = fetch(request).then(async (response) => {
    if (response.ok && isHtml(response)) {
      await tryPut(cache, BASE, response.clone());
    }
    return response;
  });
  if (!cached) {
    return network;
  }
  network.catch(() => {}); // Handled below; this only stops a late failure being reported.
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(cached), PAGE_TIMEOUT_MS);
  });
  try {
    const response = await Promise.race([network, timeout]);
    return response.ok ? response : cached;
  } catch {
    return cached;
  } finally {
    clearTimeout(timer);
  }
}

/** Other files (the favicon, the manifest and its icons): network first, cached copy offline. */
async function networkFirst(request) {
  let response;
  try {
    response = await fetch(request);
  } catch (err) {
    const cached = await savedCopy(request);
    if (cached) {
      return cached;
    }
    throw err;
  }
  // The page in place of a missing file: not served, and not stored under its name.
  if (response.ok && isHtml(response)) {
    return notFound();
  }
  if (response.ok) {
    await tryPut(await caches.open(CACHE), request, response.clone());
  }
  return response;
}

// The update notice's "Reload now" (serviceWorker.ts): take over straight away if the tab
// asking is the only one open, as no other tab can then be left running an old page. (If one
// opens in the meantime, deleteOldCaches keeps the old files for it.) The tab has already
// checked that it has nothing unsaved.
self.addEventListener("message", (event) => {
  if (event.data?.type !== "update-now") {
    return;
  }
  const port = event.ports[0];
  event.waitUntil(
    (async () => {
      const tabs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const alone = tabs.length <= 1;
      if (alone) {
        await self.skipWaiting();
      }
      port?.postMessage({ updating: alone });
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") {
    return;
  }
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }
  if (url.pathname === `${BASE}sw.js`) {
    return;
  }
  // The conversion API (services/convert): always the network, never cached.
  if (url.pathname.startsWith("/api/")) {
    return;
  }

  if (url.pathname.startsWith(ASSETS)) {
    event.respondWith(cacheFirst(request));
  } else if (request.mode === "navigate") {
    // Every route of the single-page app is the same HTML, so keep one copy under BASE.
    event.respondWith(pageNetworkFirst(request, event));
  } else {
    event.respondWith(networkFirst(request));
  }
});
