// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Recent files in the web app. The browser's own picker can't be driven by a test, so a
// stand-in returns real handles, on files in the browser's private storage.

import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { audit, engineReady, fixture, openFileMenu, start } from "./helpers";

const turnOn = (page: Page) => page.getByRole("button", { name: "Keep a list of recent files" });
const list = (page: Page) => page.getByRole("region", { name: "Recent files" });

/** What the picker returns next. */
async function willChoose(page: Page, names: string[]): Promise<void> {
  const files = names.map((name) => ({
    name,
    bytes: readFileSync(fixture(`generated/${name}`)).toString("base64"),
  }));
  await page.evaluate(async (chosen) => {
    const folder = await navigator.storage.getDirectory();
    const handles = await Promise.all(
      chosen.map(async ({ name, bytes }) => {
        const handle = await folder.getFileHandle(name, { create: true });
        const file = await handle.createWritable();
        await file.write(Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0)));
        await file.close();
        return handle;
      }),
    );
    Object.assign(window, { showOpenFilePicker: async () => handles });
  }, files);
}

async function firstPage(page: Page): Promise<void> {
  await expect(page.getByRole("img", { name: /^Page 1 of \d+/ })).toBeVisible({ timeout: 30_000 });
}

/** Open files from the start screen, and wait until they're in the list (in a new tab). */
async function openAndList(page: Page, names: string[]): Promise<void> {
  await willChoose(page, names);
  await page.getByRole("button", { name: /^Drop a PDF here/ }).click();
  await firstPage(page);
  if (names.length > 1) {
    await page.getByRole("button", { name: "New tab" }).click();
  } else {
    await openFileMenu(page);
    await page.locator('[id^="pdfo-file-menu"]').getByRole("button", { name: "Close" }).click();
  }
  await expect(list(page).getByRole("listitem")).toHaveCount(names.length);
}

test("nothing is kept until it's asked for; then files can be opened again", async ({ page }) => {
  await start(page);
  await turnOn(page).click();
  await expect(list(page)).toContainText("Files you open show here.");

  await openAndList(page, ["invoice.pdf", "three-columns.pdf"]);

  await page.reload();
  await engineReady(page);
  await expect(list(page).getByRole("listitem")).toHaveCount(2);
  await list(page)
    .getByRole("button", { name: /^invoice\.pdf Today/ })
    .click();
  await firstPage(page);
  await expect(page.getByRole("banner").getByText("invoice.pdf")).toBeVisible();
});

test("files can be pinned and removed, and turning the list off empties it", async ({ page }) => {
  await start(page);
  await turnOn(page).click();
  await openAndList(page, ["invoice.pdf", "three-columns.pdf"]);

  const rows = list(page).getByRole("listitem");
  await expect(rows).toHaveCount(2);
  const second = (await rows.nth(1).locator(".recent-name").textContent()) ?? "";
  await list(page)
    .getByRole("button", { name: `Pin ${second}` })
    .click();
  await expect(rows.first()).toContainText(second);
  await list(page)
    .getByRole("button", { name: `Remove ${second} from the list` })
    .click();
  await expect(rows).toHaveCount(1);

  await list(page).getByRole("button", { name: "Turn off" }).click();
  await expect(list(page)).toHaveCount(0);
  await turnOn(page).click();
  await expect(list(page)).toContainText("Files you open show here.");
});

test("in a short window, the recent files scroll clear of the footer", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  await start(page);
  await turnOn(page).click();
  await openAndList(page, ["invoice.pdf", "three-columns.pdf"]);
  const last = list(page).getByRole("listitem").last();
  await last.scrollIntoViewIfNeeded();
  const row = await last.boundingBox();
  const footer = await page.getByRole("contentinfo").boundingBox();
  if (!(row && footer)) {
    throw new Error("The list or the footer isn't shown");
  }
  expect(row.y + row.height).toBeLessThanOrEqual(footer.y);
  expect(footer.y + footer.height).toBeLessThanOrEqual(640);
});

test("a file that's gone says so", async ({ page }) => {
  await start(page);
  await turnOn(page).click();
  await openAndList(page, ["invoice.pdf"]);
  await page.reload();
  await engineReady(page);
  await page.evaluate(async () => {
    await (await navigator.storage.getDirectory()).removeEntry("invoice.pdf");
  });
  await list(page)
    .getByRole("button", { name: /^invoice\.pdf Today/ })
    .click();
  await expect(page.getByRole("alert")).toContainText("invoice.pdf isn't where it was");
  await expect(list(page)).toContainText("Not where it was");
});

test("a browser that can't open files again offers no list", async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, "showOpenFilePicker");
  });
  await start(page);
  await expect(page.getByRole("button", { name: "Make a new PDF" })).toBeVisible();
  await expect(turnOn(page)).toHaveCount(0);
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`no accessibility problems with recent files (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await start(page);
    await turnOn(page).click();
    await openAndList(page, ["invoice.pdf", "three-columns.pdf"]);
    await page.reload();
    await engineReady(page);
    await expect(list(page).getByRole("listitem")).toHaveCount(2);
    expect(await audit(page, "recent files")).toEqual([]);
  });
}
