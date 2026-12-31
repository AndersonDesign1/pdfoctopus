// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Several documents open at once, a tab for each.

import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { Finding } from "./helpers";
import { audit, chooseFile, fixture, openFileMenu, openFixture, pickJob, start } from "./helpers";

const strip = (page: Page) => page.getByRole("tablist", { name: "Open documents" });
const tab = (page: Page, name: string) => strip(page).getByRole("tab", { name });

/** Open a second document, and wait for it to be in front. */
async function openSecond(page: Page, path: string, name: string): Promise<void> {
  await chooseFile(page, path);
  await expect(tab(page, name)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("img", { name: /^Page 1 of \d+/ })).toBeVisible({ timeout: 30_000 });
}

async function drawRectangle(page: Page): Promise<void> {
  await pickJob(page, "Annotate");
  await page.getByRole("button", { name: "Rectangle" }).click();
  const at = await page.locator(".pdfo-annotate-layer:visible").first().boundingBox();
  if (!at) {
    throw new Error("No page to draw on");
  }
  await page.mouse.move(at.x + 100, at.y + 100);
  await page.mouse.down();
  await page.mouse.move(at.x + 220, at.y + 180, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByText(/^Added a rectangle to page 1/)).toBeVisible();
}

test("a second file opens in its own tab, and each keeps its changes and its place", async ({
  page,
}) => {
  await start(page);
  await openFixture(page, "generated/invoice.pdf");
  // One document needs no tabs.
  await expect(strip(page)).toHaveCount(0);
  await drawRectangle(page);

  await openSecond(page, "generated/three-columns.pdf", "three-columns.pdf");
  await expect(strip(page).getByRole("tab")).toHaveCount(2);
  await expect(tab(page, "invoice.pdf (unsaved changes)")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Undo/ })).toBeDisabled();

  const scroller = page.locator(".pdfo-scroller:visible");
  await scroller.evaluate((el) => {
    el.scrollTop = 200;
  });
  await tab(page, "invoice.pdf").click();
  // The undo history is still there.
  await expect(page.getByRole("button", { name: /^Undo/ })).toBeEnabled();
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(page.getByRole("button", { name: /^Undo/ })).toBeDisabled();

  await tab(page, "three-columns.pdf").click();
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(200);
});

test("a file that's already open comes to the front instead of opening twice", async ({ page }) => {
  await start(page);
  await openFixture(page, "generated/invoice.pdf");
  await openSecond(page, "generated/three-columns.pdf", "three-columns.pdf");
  await chooseFile(page, "generated/invoice.pdf");
  await expect(tab(page, "invoice.pdf")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("invoice.pdf is already open.")).toBeVisible();
  await expect(strip(page).getByRole("tab")).toHaveCount(2);
});

test("several files chosen at once open in order", async ({ page }) => {
  await start(page);
  await page
    .locator('input[type="file"][accept*="pdf"]')
    .first()
    .setInputFiles([fixture("generated/three-columns.pdf"), fixture("generated/invoice.pdf")]);
  await expect(strip(page).getByRole("tab")).toHaveText(["three-columns.pdf", "invoice.pdf"]);
  await expect(tab(page, "three-columns.pdf")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("img", { name: /^Page 1 of \d+/ })).toBeVisible({ timeout: 30_000 });
  // The one behind opened too.
  await tab(page, "invoice.pdf").click();
  await expect(page.getByRole("img", { name: /^Page 1 of \d+/ })).toBeVisible({ timeout: 30_000 });
});

test("closing asks about unsaved changes, and the last tab leaves the start screen", async ({
  page,
}) => {
  await start(page);
  await openFixture(page, "generated/invoice.pdf");
  await openSecond(page, "generated/three-columns.pdf", "three-columns.pdf");
  await drawRectangle(page);

  page.once("dialog", (dialog) => {
    expect(dialog.message()).toContain("unsaved changes to three-columns.pdf");
    void dialog.dismiss();
  });
  await tab(page, "three-columns.pdf").locator(".doc-tab-close").click();
  await expect(strip(page).getByRole("tab")).toHaveCount(2);

  page.once("dialog", (dialog) => void dialog.accept());
  await tab(page, "three-columns.pdf").click({ button: "middle" });
  await expect(strip(page)).toHaveCount(0);
  await expect(page.getByRole("banner").getByText("invoice.pdf")).toBeVisible();

  await openFileMenu(page);
  await page
    .locator('[id^="pdfo-file-menu"]')
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "What do you want to do?" })).toBeVisible();
});

test("tabs from the keyboard: arrows, Delete, and New tab", async ({ page }) => {
  await start(page);
  await openFixture(page, "generated/invoice.pdf");
  await openSecond(page, "generated/three-columns.pdf", "three-columns.pdf");
  await tab(page, "three-columns.pdf").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(tab(page, "invoice.pdf")).toBeFocused();
  await expect(tab(page, "invoice.pdf")).toHaveAttribute("aria-selected", "true");
  // One stop for the whole row, then the button after it.
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "New tab" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "What do you want to do?" })).toBeVisible();
  await tab(page, "New tab").focus();
  await page.keyboard.press("Delete");
  await expect(strip(page).getByRole("tab")).toHaveCount(2);
  await expect(tab(page, "invoice.pdf")).toBeFocused();
});

test("keys for a row of tabs don't reach the document as well", async ({ page }) => {
  await start(page);
  await openFixture(page, "generated/annotated-contract.pdf");
  const pageNumber = page.getByRole("textbox", { name: "Page number" });
  await pageNumber.fill("2");
  await pageNumber.press("Enter");
  await openSecond(page, "generated/invoice.pdf", "invoice.pdf");
  await tab(page, "invoice.pdf").focus();
  await page.keyboard.press("Home");
  await expect(tab(page, "annotated-contract.pdf")).toBeFocused();
  // Home is also "first page" and the left arrow "page before".
  await expect(pageNumber).toHaveValue("2");
  await page.getByRole("tab", { name: "Sign", exact: true }).click();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("tab", { name: "Annotate", exact: true })).toBeFocused();
  await expect(pageNumber).toHaveValue("2");
});

test("a file that can't be opened leaves the document that was in front", async ({ page }) => {
  await start(page);
  await openFixture(page, "generated/invoice.pdf");
  await page
    .locator('input[type="file"][accept*="pdf"]')
    .first()
    .setInputFiles({
      name: "broken.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("not a PDF at all"),
    });
  await expect(page.getByRole("alert")).toContainText("Could not open this file");
  await expect(strip(page)).toHaveCount(0);
  await expect(page.getByRole("img", { name: /^Page 1 of \d+/ })).toBeVisible();
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`no accessibility problems with tabs open (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await start(page);
    await openFixture(page, "generated/invoice.pdf");
    await openSecond(page, "generated/three-columns.pdf", "three-columns.pdf");
    const found: Finding[] = await audit(page, "two tabs");
    await page.getByRole("button", { name: "New tab" }).click();
    found.push(...(await audit(page, "a new tab")));
    // axe takes the panel's name (its tab's, as it should be) for text outside a landmark. What's
    // in the panel is checked without tabs, in a11y.e2e.ts.
    const real = found.filter(
      ({ id, targets }) => !(id === "region" && targets.every((t) => t.startsWith("#pdfo-doc-"))),
    );
    expect(real).toEqual([]);
  });
}
