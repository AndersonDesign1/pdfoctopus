// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Saving by itself. The browser's Save window can't be driven by a test, so a stand-in returns a
// real handle, on a file in the browser's private storage.

import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { fixture, openFileMenu, openFixture, pickJob, start } from "./helpers";

/** Count the Save windows asked for, and answer each with a real file. */
async function answerSaveWindow(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const asked = window as unknown as { saveWindows: number };
    asked.saveWindows = 0;
    Object.assign(window, {
      showSaveFilePicker: async () => {
        asked.saveWindows++;
        const folder = await navigator.storage.getDirectory();
        return await folder.getFileHandle("mine.pdf", { create: true });
      },
    });
  });
}

const saveWindows = (page: Page) =>
  page.evaluate(() => (window as unknown as { saveWindows: number }).saveWindows);

/** The saved file, as one-byte characters. */
const onDisk = (page: Page) =>
  page.evaluate(async () => {
    const folder = await navigator.storage.getDirectory();
    const file = await (await folder.getFileHandle("mine.pdf")).getFile();
    const bytes = new Uint8Array(await file.arrayBuffer());
    return Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  });

async function turnOn(page: Page): Promise<void> {
  await openFileMenu(page);
  await page.getByRole("button", { name: "Save by itself" }).click();
}

/** The button is called "Save, …" while there are changes. */
const save = (page: Page) =>
  page
    .getByRole("banner")
    .getByRole("button", { name: /^Save\b/ })
    .click();

const rotate = (page: Page) => page.getByRole("button", { name: "Rotate right" }).click();

test("saves changes by itself to a file saved before, only adding to it", async ({ page }) => {
  await answerSaveWindow(page);
  await start(page);
  await openFixture(page, "generated/three-columns.pdf");
  await turnOn(page);
  await expect(page.getByRole("status")).toContainText("once you've saved this document yourself");
  await pickJob(page, "Pages");
  await rotate(page);

  // Never saved yet: it waits, and says so.
  const state = page.locator(".doc-state");
  await expect(state).toHaveText("Unsaved changes: press Save");
  await page.waitForTimeout(4000);
  expect(await saveWindows(page)).toBe(0);

  await save(page);
  await expect(state).toHaveText(/^Saved at /);
  const before = await onDisk(page);

  await rotate(page);
  await expect(state).toHaveText("Unsaved changes");
  await expect(state).toHaveText(/^Saved at /, { timeout: 10_000 });
  const after = await onDisk(page);
  expect(after).not.toBe(before);
  // Each save is the file as it was opened, untouched, with one update after it.
  const original = readFileSync(fixture("generated/three-columns.pdf")).toString("latin1");
  expect(after.slice(0, original.length) === original).toBe(true);
  expect(await saveWindows(page)).toBe(1);
});

test("leaves a signed file to the Save button", async ({ page }) => {
  await answerSaveWindow(page);
  await start(page);
  await openFixture(page, "generated/signed.pdf");
  await save(page);
  const state = page.locator(".doc-state");
  await expect(state).toHaveText(/^Saved at /);
  const before = await onDisk(page);
  await turnOn(page);
  await expect(page.getByText("but not to this file: it's signed")).toBeVisible();
  await pickJob(page, "Pages");
  await rotate(page);
  await page.waitForTimeout(4500);
  await expect(state).toHaveText("Unsaved changes: press Save");
  expect((await onDisk(page)).length).toBe(before.length);
});
