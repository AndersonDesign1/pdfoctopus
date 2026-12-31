// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Makes the picture at the top of the README (docs/images/pdfoctopus.png): two real screens of
// the app, light and dark, with sample files from fixtures/, set on the brand's violet. Run it
// again when the app's look changes: build the web app first (`bun run build`), then
// `bun run --cwd apps/web-e2e readme-image`. PLAYWRIGHT_CHROMIUM_PATH works here as in the tests.

import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "@playwright/test";
import { chromium } from "@playwright/test";

const file = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const PORT = 4176;
const APP = `http://localhost:${PORT}/`;
const OUT = file("docs/images/pdfoctopus.png");

const SCREEN = { width: 1180, height: 680 };
const PICTURE = { width: 1600, height: 1000 };

/** A picture of the app with `pdf` open, as a data URL. */
async function screen(browser: Browser, pdf: string, theme: "light" | "dark", mode: string) {
  const page = await browser.newPage({
    viewport: SCREEN,
    deviceScaleFactor: 2,
    colorScheme: theme,
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  await page.addInitScript(
    (darkPages) => {
      localStorage.setItem("pdfoctopus.tour", "done");
      localStorage.setItem("pdfoctopus.stuck-help", "off");
      localStorage.setItem("pdfoctopus.dark-pages", darkPages);
    },
    theme === "dark" ? "on" : "off",
  );
  await page.goto(APP);
  await page
    .locator('input[type="file"][accept*="pdf"]')
    .first()
    .setInputFiles({
      name: basename(pdf).replace("-chromium", ""),
      mimeType: "application/pdf",
      buffer: readFileSync(file(pdf)),
    });
  await page.getByRole("tab", { name: mode, exact: true }).click();
  await page.mouse.move(0, 0);
  await page.waitForTimeout(2500); // the page and its small pictures are drawn in a worker
  const png = await page.screenshot();
  await page.close();
  return `data:image/png;base64,${png.toString("base64")}`;
}

const font = (name: string) => {
  const path = file(
    `apps/web/node_modules/@fontsource-variable/${name}/files/${name}-latin-wght-normal.woff2`,
  );
  return `data:font/woff2;base64,${readFileSync(path).toString("base64")}`;
};

// The same drawing as the site's (apps/site/src/components/Octo.astro).
const OCTOPUS = `<svg viewBox="5 4 30 30"><path fill="#fff" d="M7 18.5a13 13 0 0 1 26 0V27C33 29.6 31.6 31.2 29.8 31.2C28.1 31.2 27.7 28.8 26.6 28.8C25.4 28.8 25 31.2 23.3 31.2C21.6 31.2 21.1 28.8 20 28.8C18.9 28.8 18.4 31.2 16.7 31.2C15 31.2 14.6 28.8 13.4 28.8C12.3 28.8 11.9 31.2 10.2 31.2C8.4 31.2 7 29.6 7 27z"/><g fill="#6b3cf5"><circle cx="15.3" cy="19" r="2.7"/><circle cx="24.7" cy="19" r="2.7"/></g><g fill="#fff"><circle cx="15.1" cy="19.9" r="1.2"/><circle cx="24.5" cy="19.9" r="1.2"/></g></svg>`;

const design = (light: string, dark: string) => `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: Outfit; src: url(${font("outfit")}); font-weight: 100 900; }
* { box-sizing: border-box; margin: 0; }
html, body { background: transparent; }
.stage { position: relative; width: ${PICTURE.width}px; height: ${PICTURE.height}px; overflow: hidden;
  border-radius: 36px; background: #6b3cf5; color: #fff; }
h1 { position: absolute; left: 88px; top: 72px; font: 600 84px/1.02 Outfit; letter-spacing: -0.035em; }
.octopus { position: absolute; right: 168px; top: 108px; width: 200px; }
.octopus svg { display: block; }
.screen { position: absolute; width: ${SCREEN.width}px; height: ${SCREEN.height}px; border-radius: 18px;
  background-size: cover; box-shadow: 0 40px 80px -24px rgba(17, 8, 60, 0.6), 0 0 0 1px rgba(17, 17, 24, 0.12); }
.dark { left: 332px; top: 256px; background-image: url(${dark}); }
.light { left: 88px; top: 352px; background-image: url(${light}); }
</style>
<div class="stage">
  <h1>Every PDF tool you need,<br>on your own device.</h1>
  <div class="octopus">${OCTOPUS}</div>
  <div class="screen dark"></div>
  <div class="screen light"></div>
</div>`;

async function serve(): Promise<ChildProcess> {
  const vite = file("apps/web/node_modules/vite/bin/vite.js");
  const server = spawn(process.execPath, [vite, "preview", "--port", `${PORT}`, "--strictPort"], {
    cwd: file("apps/web"),
    stdio: "ignore",
  });
  for (let i = 0; i < 60; i++) {
    if (server.exitCode !== null) {
      break;
    }
    if (
      await fetch(APP).then(
        (r) => r.ok,
        () => false,
      )
    ) {
      return server;
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  server.kill();
  throw new Error("The web app didn't start: build it first (bun run build).");
}

const server = await serve();
try {
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined,
  });
  try {
    const light = await screen(browser, "fixtures/generated/invoice.pdf", "light", "Sign");
    const dark = await screen(browser, "fixtures/generated/contract-chromium.pdf", "dark", "Edit");
    const page = await browser.newPage({ viewport: PICTURE });
    await page.setContent(design(light, dark));
    await page.evaluate(() => document.fonts.ready);
    mkdirSync(dirname(OUT), { recursive: true });
    await page.screenshot({ path: OUT, omitBackground: true });
  } finally {
    await browser.close();
  }
} finally {
  server.kill();
}
console.log(`Made ${OUT}`);
