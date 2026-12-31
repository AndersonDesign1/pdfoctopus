// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The pop-ups the start screen may open with: what's new, and whether to keep recent files.

import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { audit, engineReady, openFixture, report, serious } from "./helpers";

const offer = (page: Page) => page.getByRole("dialog", { name: "Keep a list of recent files?" });
const news = (page: Page) => page.getByRole("dialog", { name: "What's new in PDFoctopus" });
const list = (page: Page) => page.getByRole("region", { name: "Recent files" });

/** Someone who used the app before this version. */
async function usedBefore(page: Page): Promise<void> {
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("pdfoctopus.tour", "done");
    localStorage.setItem("pdfoctopus.stuck-help", "off");
  });
  await page.reload();
  await engineReady(page);
}

test("new users are asked once whether to keep recent files", async ({ page }) => {
  await page.goto("/");
  await expect(offer(page)).toBeVisible({ timeout: 30_000 });
  await expect(news(page)).toHaveCount(0);
  await offer(page).getByRole("button", { name: "Keep a list" }).click();
  await expect(offer(page)).toHaveCount(0);
  await expect(list(page)).toContainText("Files you open show here.");

  await page.reload();
  await engineReady(page);
  await expect(list(page)).toBeVisible();
  await expect(offer(page)).toHaveCount(0);
});

test("saying no, or Escape, keeps nothing and isn't asked again", async ({ page }) => {
  await page.goto("/");
  await expect(offer(page)).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("Escape");
  await expect(offer(page)).toHaveCount(0);
  // The start screen's own way to turn it on stays.
  const turnOn = page.getByRole("button", { name: "Keep a list of recent files" });
  await expect(turnOn).toBeVisible();
  await page.reload();
  await engineReady(page);
  await expect(turnOn).toBeVisible();
  await expect(offer(page)).toHaveCount(0);
});

test("after an update, what's new shows once, and its switches work", async ({ page }) => {
  await usedBefore(page);
  await expect(news(page)).toBeVisible();
  await news(page).getByRole("checkbox", { name: "Keep a list of recent files" }).click();
  await expect(
    news(page).getByRole("checkbox", { name: "Keep a list of recent files" }),
  ).toBeChecked();
  await news(page).getByRole("checkbox", { name: "Save by itself" }).click();
  await expect(news(page).getByRole("checkbox", { name: "Save by itself" })).toBeChecked();
  await news(page).getByRole("button", { name: "Got it" }).click();
  await expect(news(page)).toHaveCount(0);
  await expect(list(page)).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("pdfoctopus.autosave"))).toBe("on");

  await page.reload();
  await engineReady(page);
  await expect(list(page)).toBeVisible();
  await expect(news(page)).toHaveCount(0);
  await expect(offer(page)).toHaveCount(0);
  // It can be read again.
  await page.getByRole("button", { name: "What's new" }).click();
  await expect(news(page)).toBeVisible();
});

test("a pop-up waits while a document is open", async ({ page }) => {
  await usedBefore(page);
  await expect(news(page)).toBeVisible();
  // As a file opened from outside does: it doesn't wait for the pop-up to be closed.
  await openFixture(page, "generated/invoice.pdf");
  await expect(news(page)).toHaveCount(0);
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`no accessibility problems in the pop-ups (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto("/");
    await expect(offer(page)).toBeVisible({ timeout: 30_000 });
    const found = await audit(page, "recent files offer");
    await usedBefore(page);
    await expect(news(page)).toBeVisible();
    found.push(...(await audit(page, "what's new")));
    expect(serious(found), report(serious(found))).toEqual([]);
  });
}
