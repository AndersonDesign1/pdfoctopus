// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Puts pdfoctopus.app together in dist/, which Cloudflare serves (wrangler.jsonc):
//
//   dist/       the landing page (apps/site, built by `turbo run build`)
//   dist/app/   the web app, built again with base "/app/"
//
// The web app's own build (apps/web/dist) keeps base "/": the desktop app loads it from disk,
// and the browser tests run against it. Runs after `turbo run build` (see package.json).

import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";

const root = join(import.meta.dir, "..");
const dist = join(root, "dist");
const site = join(root, "apps/site/dist");
const APP = "/app/";

if (!existsSync(site)) throw new Error("apps/site/dist is missing: run `turbo run build` first");

rmSync(dist, { recursive: true, force: true });
cpSync(site, dist, { recursive: true });

// Typecheck already ran in the web app's own build, so only Vite runs here.
await $`bunx vite build --base ${APP} --outDir ${join(dist, "app")} --emptyOutDir`
  .cwd(join(root, "apps/web"))
  .env({ ...process.env, PDFOCTOPUS_BASE: APP });

// Cloudflare reads one _headers file, at the root: the landing page's, then the app's with
// every path moved under /app/.
const appHeaders = join(dist, "app/_headers");
const moved = readFileSync(appHeaders, "utf8").replace(/^\/(?=\S)/gm, APP);
rmSync(appHeaders);
const siteHeaders = readFileSync(join(dist, "_headers"), "utf8");
writeFileSync(join(dist, "_headers"), `${siteHeaders.trimEnd()}\n\n${moved}`);

console.log(`Built ${dist}: the landing page at /, the web app at ${APP}`);
