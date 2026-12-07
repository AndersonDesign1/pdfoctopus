// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The web app used to live at the root, with its service worker here (/sw.js, scope "/"). It
// now lives at /app/ with a worker of its own (/app/sw.js). Browsers that still have the old
// worker get this file as its update, and it removes itself, so the landing page is never
// served from an old copy of the app.
//
// It takes over the normal way, once every tab running the old app has closed (no
// skipWaiting): an open tab keeps the worker it started with, so files it still needs keep
// coming from its cache and no unsaved work is lost. It deletes no caches: the app's new
// worker clears the old version's files once it runs (deleteOldCaches in apps/web/public/sw.js).

self.addEventListener("activate", (event) => {
  event.waitUntil(self.registration.unregister());
});
