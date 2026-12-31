// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Offline support (apps/web/public/sw.js, apps/web/src/serviceWorker.ts), against the built app
// served the way the live site serves it (server.ts: its _headers, single-page-app fallback).
// Each test has a server of its own, so it can be stopped (offline), switched to another build
// (a new deploy) or made to fail. Nothing here sleeps: the tests wait on the service worker's
// own states and on what the page shows.

import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import {
  audit,
  engineReady,
  fixture,
  openFileMenu,
  openFixture,
  pickJob,
  report,
  serious,
  start,
} from "./helpers";
import type { TestServer } from "./server";
import { serve } from "./server";

const DIST = fileURLToPath(new URL("../../web/dist", import.meta.url));

// The rest of the tests block the service worker, so it doesn't cache the app between them.
test.use({ serviceWorkers: "allow" });

const UPDATE_NOTICE = "A new version of PDFoctopus is ready. Reload the page to update.";

/** The version the build wrote into sw.js. */
function versionOf(dir: string): string {
  const match = /const VERSION = "([^"]+)"/.exec(readFileSync(join(dir, "sw.js"), "utf8"));
  if (!match?.[1]) {
    throw new Error(`No version in ${dir}/sw.js`);
  }
  return match[1];
}

/** The built file holding the signing code, which the app loads only when first needed. */
function signingChunk(dir: string): string {
  const found = readdirSync(join(dir, "assets")).filter(
    (name) =>
      name.endsWith(".js") &&
      !name.startsWith("index-") &&
      readFileSync(join(dir, "assets", name), "utf8").includes("TimestampError"),
  );
  if (found.length !== 1) {
    throw new Error(`Expected one signing chunk, found ${found.join(", ")}`);
  }
  return found[0] as string;
}

/**
 * A copy of the build as a new deploy would be: another service worker version and a page that
 * says which build it is.
 * - `renameSigning`: the signing chunk gets a new name, as a real deploy that changed it would
 *   give it, and so does every file that refers to it (and every file referring to those),
 *   with their contents, the page and the service worker's list rewritten. The old name is
 *   then gone from the server, and the new one is only on the server and in the new version's
 *   cache.
 * - `missingFile`: a new file (a path) listed in the service worker but missing from the
 *   server, which then falls back to the page.
 */
function newDeploy({
  renameSigning = false,
  missingFile,
}: {
  renameSigning?: boolean;
  missingFile?: string;
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pdfoctopus-deploy-"));
  cpSync(DIST, dir, { recursive: true });
  const assets = join(dir, "assets");
  const swPath = join(dir, "sw.js");
  const indexPath = join(dir, "index.html");
  const version = `${versionOf(DIST)}-next`;
  let sw = readFileSync(swPath, "utf8").replace(
    /const VERSION = "[^"]+"/,
    `const VERSION = "${version}"`,
  );
  let index = readFileSync(indexPath, "utf8").replace(
    "</head>",
    '<meta name="test-build" content="next" /></head>',
  );
  const renamed = new Map<string, string>();
  if (renameSigning) {
    const nextName = (name: string) => name.replace(/\.js$/, "-next.js");
    renamed.set(signingChunk(dir), nextName(signingChunk(dir)));
    // A file whose content changes gets a new name too, until nothing else refers to one.
    for (let grew = true; grew; ) {
      grew = false;
      for (const name of readdirSync(assets)) {
        if (!name.endsWith(".js") || renamed.has(name)) {
          continue;
        }
        const text = readFileSync(join(assets, name), "utf8");
        if ([...renamed.keys()].some((old) => text.includes(old))) {
          renamed.set(name, nextName(name));
          grew = true;
        }
      }
    }
    const rewrite = (text: string) => {
      for (const [old, now] of renamed) {
        // biome-ignore lint/style/noParameterAssign: a counter used up as it goes
        text = text.replaceAll(old, now);
      }
      return text;
    };
    for (const [old, now] of renamed) {
      writeFileSync(join(assets, now), rewrite(readFileSync(join(assets, old), "utf8")));
      rmSync(join(assets, old));
    }
    sw = rewrite(sw);
    index = rewrite(index);
  }
  if (missingFile) {
    sw = sw.replace('"/assets/', `"${missingFile}","/assets/`);
  }
  writeFileSync(swPath, sw);
  writeFileSync(indexPath, index);
  return { dir, version, renamed };
}

/** Wait until the service worker has cached the app and controls the page. */
async function waitForServiceWorker(page: Page): Promise<void> {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
}

function cacheNames(page: Page): Promise<string[]> {
  return page.evaluate(() => caches.keys());
}

/** Ask the browser to look for a new service worker now (the app does it hourly). */
async function checkForUpdate(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    await registration?.update();
  });
}

/** Chromium has the File System Access API; use the download path instead, which tests can see. */
async function useDownloads(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
    delete (Window.prototype as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
}

let server: TestServer;
const cleanup: string[] = [];

test.beforeEach(async () => {
  server = await serve(DIST);
});

test.afterEach(async () => {
  await server.stop();
  for (const dir of cleanup.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("after one visit the app works offline: engine, opening, editing, saving, signatures", async ({
  page,
  context,
}) => {
  await useDownloads(context);
  await start(page, server.url);
  await waitForServiceWorker(page);
  // With nothing to say, the status bar (and the update notice in it) takes no room.
  expect(await page.locator(".notices").evaluate((el) => el.getBoundingClientRect().height)).toBe(
    0,
  );

  // Offline as far as the page knows, and the server really gone.
  await context.setOffline(true);
  await server.stop();
  await page.reload();
  await engineReady(page);
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);

  const original = readFileSync(fixture("generated/annotated-contract.pdf"));
  await openFixture(page, "generated/annotated-contract.pdf");
  await pickJob(page, "Pages");
  await page.getByRole("button", { name: "Rotate right" }).click();
  await expect(page.getByRole("status")).toHaveText("Rotated 1 page.");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save (unsaved changes)" }).click();
  const saved = readFileSync(await (await download).path());
  await expect(page.getByRole("status")).toHaveText(/^Downloaded /);
  // An incremental save: the original bytes, then the change.
  expect(saved.length).toBeGreaterThan(original.length);
  expect(saved.subarray(0, original.length).equals(original)).toBe(true);

  // The signing code is loaded only when first needed: it was cached for offline use too.
  await openFixture(page, "public-domain/gpo-public-law-118-1-signed.pdf");
  const banner = page.locator(".sig-banner-text");
  await expect(banner).toBeVisible();
  await expect(banner).not.toContainText("Checking", { timeout: 30_000 });
  await expect(banner).not.toContainText("couldn't be checked");
});

test("a first visit that goes offline before the app is saved says so", async ({
  page,
  context,
}) => {
  // The connection drops while MuPDF's .wasm downloads, before anything was saved (the service
  // worker is only registered once the engine has loaded).
  await context.route("**/*.wasm", async (route) => {
    await context.setOffline(true);
    await route.abort("internetdisconnected");
  });
  await page.goto(server.url);
  await expect(page.getByRole("alert").filter({ hasText: "You're offline" })).toHaveText(
    /^You're offline, and the PDF engine hasn't been saved on this device yet\./,
    { timeout: 30_000 },
  );
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("a new deploy waits, is announced, keeps open tabs working, then takes over", async ({
  context,
}) => {
  const a = await context.newPage();
  await start(a, server.url);
  await waitForServiceWorker(a);
  const oldCache = `pdfoctopus-${versionOf(DIST)}`;
  expect(await cacheNames(a)).toEqual([oldCache]);

  await openFixture(a, "generated/annotated-contract.pdf");

  // Deploy a new version; its signing chunk has a new name, so the old one is gone.
  const next = newDeploy({ renameSigning: true });
  cleanup.push(next.dir);
  expect(next.renamed.size).toBeGreaterThan(1); // the chunk and the page script, at least
  server.setRoot(next.dir);
  await checkForUpdate(a);
  await expect(a.getByText(UPDATE_NOTICE)).toBeVisible();
  // It's only said (in a polite live region), never forced.
  await expect(a.getByText(UPDATE_NOTICE)).toHaveAttribute("aria-live", "polite");
  const found = serious(await audit(a, "update notice"));
  expect(found, report(found)).toEqual([]);
  expect((await cacheNames(a)).sort()).toEqual([oldCache, `pdfoctopus-${next.version}`].sort());
  await a.evaluate(() => {
    (window as { notReloaded?: boolean }).notReloaded = true;
  });

  // A note still being typed isn't in the document yet, so nothing is "unsaved", but "Reload
  // now" mustn't lose it either.
  await a.getByRole("button", { name: "Note", exact: true }).click();
  await a.getByRole("button", { name: "Add a note to page 1" }).focus();
  await a.keyboard.press("Enter");
  const noteText = a.getByRole("textbox", { name: "Note text" });
  await noteText.fill("Not added yet");
  await a.getByRole("button", { name: "Reload now" }).click();
  await expect(a.getByRole("status")).toHaveText(
    "Finish or cancel what you're adding first: reloading now would lose it.",
  );
  await expect(noteText).toHaveValue("Not added yet");
  expect(await a.evaluate(() => (window as { notReloaded?: boolean }).notReloaded)).toBe(true);
  await noteText.press("Escape"); // Cancel the note,
  await a.keyboard.press("Escape"); // and put the tool down.
  await expect(noteText).toHaveCount(0);

  // Tab A keeps working on the old version: editing, and loading code it hadn't loaded yet
  // (the signing code, no longer on the server) from the old version's cache.
  await pickJob(a, "Pages");
  await a.getByRole("button", { name: "Rotate right" }).click();
  await expect(a.getByRole("status")).toHaveText("Rotated 1 page.");
  // With unsaved changes, "Reload now" doesn't reload.
  await a.getByRole("button", { name: "Reload now" }).click();
  await expect(a.getByRole("status")).toHaveText(
    "Save your changes first: reloading now would lose them.",
  );
  expect(await a.evaluate(() => (window as { notReloaded?: boolean }).notReloaded)).toBe(true);
  await expect(a.getByRole("img", { name: /^Page 1 of 2/ })).toBeVisible();

  // A second tab gets the new page (network first) while the old worker still runs; the new
  // version is still waiting, so it's told too.
  const b = await context.newPage();
  await start(b, server.url);
  await expect(b.locator('meta[name="test-build"]')).toHaveCount(1);
  // Nothing is open in it, so there it's a pop-up.
  const popUp = b.getByRole("dialog", { name: "A new version is ready" });
  await expect(popUp.getByText(UPDATE_NOTICE)).toBeVisible();
  const c = await context.newPage();
  await start(c, server.url);
  await c.getByRole("dialog").getByRole("button", { name: "Not now" }).click();
  await expect(c.getByText(UPDATE_NOTICE)).toHaveCount(0);
  await c.close();
  // With another tab open, "Reload now" only reloads: the new version doesn't take over yet.
  await Promise.all([
    b.waitForEvent("load"),
    b.getByRole("button", { name: "Reload now" }).click(),
  ]);
  await engineReady(b);
  await expect(b.getByText(UPDATE_NOTICE)).toBeVisible();
  await expect(popUp).toHaveCount(0); // It was tried, so now it's only a card.
  expect(await cacheNames(b)).toContain(oldCache);
  // Tab B runs the new page under the old service worker. With the network down, the new
  // page's signing chunk (a name only the new version has) comes from the waiting version's
  // cache. (Not from the browser's HTTP cache, where the new version's install left it:
  // that's cleared first, as the browser may do at any time.)
  await (await context.newCDPSession(b)).send("Network.clearBrowserCache");
  server.setDown(true);
  await openFixture(b, "public-domain/gpo-public-law-118-1-signed.pdf");
  await expect(b.locator(".sig-banner-text")).not.toContainText("Checking", { timeout: 30_000 });
  await expect(b.locator(".sig-banner-text")).not.toContainText("couldn't be");
  server.setDown(false);
  // Tab A still has its document and the old version's files.
  const signedFile = a.locator('input[type="file"][accept*="pdf"]').first();
  a.once("dialog", (dialog) => dialog.accept()); // "Discard unsaved changes?"
  await signedFile.setInputFiles(fixture("public-domain/gpo-public-law-118-1-signed.pdf"));
  await expect(a.locator(".sig-banner-text")).not.toContainText("Checking", { timeout: 30_000 });
  await expect(a.locator(".sig-banner-text")).not.toContainText("couldn't be checked");

  // Once it's the only tab, "Reload now" lets the new version take over, and the old
  // version's cache is deleted.
  await a.close();
  await Promise.all([
    b.waitForEvent("load"),
    b.getByRole("button", { name: "Reload now" }).click(),
  ]);
  await engineReady(b);
  await expect.poll(() => cacheNames(b)).toEqual([`pdfoctopus-${next.version}`]);
  expect(
    await b.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return {
        waiting: registration?.waiting ?? null,
        controlled: navigator.serviceWorker.controller !== null,
      };
    }),
  ).toEqual({ waiting: null, controlled: true });
  await expect(b.getByText(UPDATE_NOTICE)).toHaveCount(0);
});

test("missing and failing files are never cached as the HTML page", async ({ page }) => {
  await start(page, server.url);
  await waitForServiceWorker(page);
  const version = versionOf(DIST);

  // A missing file: the server falls back to the page (200, HTML). The service worker answers
  // 404 instead and keeps nothing, for built files and the others (icons, the manifest). A
  // failing one keeps its own status (the server's error page is HTML too).
  server.setFault("/assets/failing-x.js", "error");
  const results = await page.evaluate(async () => {
    const missing = await fetch("/assets/missing-x.js");
    const missingIcon = await fetch("/missing-icon.png");
    const failing = await fetch("/assets/failing-x.js");
    return {
      missing: [missing.status, missing.headers.get("content-type")],
      missingIcon: missingIcon.status,
      failing: failing.status,
      cached: [
        !!(await caches.match("/assets/missing-x.js")),
        !!(await caches.match("/missing-icon.png")),
        !!(await caches.match("/assets/failing-x.js")),
      ],
    };
  });
  expect(results).toEqual({
    missing: [404, "text/plain; charset=utf-8"],
    missingIcon: 404,
    failing: 500,
    cached: [false, false, false],
  });

  // A new deploy with a file missing fails to install: the running version is kept, and
  // nothing of the new one (no HTML in place of the file) is left behind. That holds for a
  // hashed file and for a top-level one like an icon.
  for (const missingFile of ["/assets/new-but-missing.js", "/new-but-missing-icon.png"]) {
    const next = newDeploy({ missingFile });
    cleanup.push(next.dir);
    server.setRoot(next.dir);
    const state = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) {
        throw new Error("No service worker");
      }
      const found = new Promise<ServiceWorker>((resolve) => {
        registration.addEventListener("updatefound", () => {
          if (registration.installing) {
            resolve(registration.installing);
          }
        });
      });
      await registration.update().catch(() => {});
      const installing = await found;
      // Installed (waiting) or failed (redundant), whichever it comes to.
      const outcome = await new Promise<string>((resolve) => {
        const settled = () => installing.state === "installed" || installing.state === "redundant";
        if (settled()) {
          resolve(installing.state);
        }
        installing.addEventListener("statechange", () => settled() && resolve(installing.state));
      });
      return { outcome, waiting: registration.waiting, keys: await caches.keys() };
    });
    expect(state).toEqual({ outcome: "redundant", waiting: null, keys: [`pdfoctopus-${version}`] });
  }
  await expect(page.getByText(UPDATE_NOTICE)).toHaveCount(0);

  // A page request that fails or never answers gets the cached copy.
  server.setRoot(DIST);
  server.setFault("/", "error");
  await page.reload();
  await engineReady(page);
  server.setFault("/", "hang");
  await page.reload();
  await engineReady(page);
});

test("the CJK fallback font is downloaded only for text that needs it, then kept for offline use", async ({
  page,
  context,
}) => {
  // Where each download of the font came from: the network or the service worker's cache.
  const fontRequests: string[] = [];
  context.on("requestfinished", async (request) => {
    if (!/DroidSansFallback-[\w-]*\.ttf$/.test(request.url())) {
      return;
    }
    const response = await request.response();
    fontRequests.push(
      `${response?.status()} ${response?.fromServiceWorker() ? "cache" : "network"}`,
    );
  });
  // "Make a new PDF anyway? Your changes will be lost." Yes.
  page.on("dialog", (dialog) => void dialog.accept());
  await start(page, server.url);
  await waitForServiceWorker(page);

  const makeText = async (text: string) => {
    const onStart = page.getByRole("button", { name: "Make a new PDF", exact: true });
    const textTab = page.getByRole("tab", { name: "Text" });
    // The start screen can still be on its way out when this runs: try again until the dialog
    // is up, whichever way in is there at the time.
    await expect(async () => {
      // An earlier try may have opened it after its own wait ran out.
      if (await textTab.isVisible()) {
        return;
      }
      if (await onStart.isVisible()) {
        await onStart.click({ timeout: 2000 });
      } else {
        await openFileMenu(page);
        await page
          .getByRole("menuitem", { name: "New" })
          .or(page.getByRole("button", { name: "New", exact: true }))
          .first()
          .click({ timeout: 2000 });
      }
      await expect(textTab).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 30_000 });
    await textTab.click();
    await page.getByRole("textbox", { name: "Text" }).fill(text);
    await page.getByRole("button", { name: "Create" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 30_000 });
  };

  // Latin text and an ordinary PDF don't need it.
  await openFixture(page, "generated/annotated-contract.pdf");
  await makeText("Hello, world.");
  expect(fontRequests).toEqual([]);

  // CJK text does: the engine's worker fetches it once.
  await makeText("你好，世界。こんにちは。안녕하세요.");
  await expect(page.getByRole("status")).toHaveText(/^New PDF, 1 page\./);
  // The engine's request, answered by the service worker, which fetched it from the server.
  await expect.poll(() => [...fontRequests].sort()).toEqual(["200 cache", "200 network"]);
  expect(
    await page.evaluate(async () => {
      const found = [];
      for (const name of await caches.keys()) {
        for (const request of await (await caches.open(name)).keys()) {
          found.push(request.url);
        }
      }
      return found.filter((url) => url.includes("DroidSansFallback")).length;
    }),
  ).toBe(1);

  // A new version keeps it, copied from the old cache, without downloading it again.
  const next = newDeploy();
  cleanup.push(next.dir);
  server.setRoot(next.dir);
  await checkForUpdate(page);
  // Once: the tabs behind have it too, unseen.
  await expect(page.getByText(UPDATE_NOTICE).filter({ visible: true })).toHaveCount(1);
  expect(
    await page.evaluate(async (name) => {
      const keys = await (await caches.open(name)).keys();
      return keys.filter((request) => request.url.includes("DroidSansFallback")).length;
    }, `pdfoctopus-${next.version}`),
  ).toBe(1);
  expect([...fontRequests].sort()).toEqual(["200 cache", "200 network"]);

  // It was cached: offline, after a reload, the engine still finds it.
  await context.setOffline(true);
  await server.stop();
  await page.reload();
  await engineReady(page);
  await makeText("离线也可以。");
  await expect(page.getByRole("status")).toHaveText(/^New PDF, 1 page\./);
  await expect
    .poll(() => [...fontRequests].sort())
    .toEqual(["200 cache", "200 cache", "200 network"]);
});
