// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a control shows while its change is saved. The page is only read again once it has
// redrawn, so a control that followed the old value would jump back for a moment: a ticked box
// unticks, a moved box goes back, a saved comment shows the old words.

import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { openFixture, pickJob, rectangleDetails, start } from "./helpers";

/** Note every value `read` gives, once a frame, until `seen` is called. */
async function watch(page: Page, read: string): Promise<void> {
  await page.evaluate((source) => {
    const fn = new Function(`return (${source});`) as () => unknown;
    const w = window as unknown as { __seen: unknown[]; __watching: boolean };
    w.__seen = [];
    w.__watching = true;
    const tick = () => {
      if (!w.__watching) {
        return;
      }
      const value = fn();
      if (value !== null && w.__seen.at(-1) !== value) {
        w.__seen.push(value);
      }
      requestAnimationFrame(tick);
    };
    tick();
  }, read);
}

/** The values noted since `watch`, each change once, leaving out frames with nothing to read. */
async function seen(page: Page): Promise<unknown[]> {
  return page.evaluate(() => {
    const w = window as unknown as { __seen: unknown[]; __watching: boolean };
    w.__watching = false;
    return w.__seen;
  });
}

test("a saved comment doesn't show the old words while it's saved", async ({ page }) => {
  await start(page);
  await openFixture(page, "generated/invoice.pdf");
  await rectangleDetails(page);
  const panel = page.getByRole("region", { name: "Rectangle" });
  const comment = panel.getByRole("textbox", { name: "Comment" });

  await comment.fill("Check this total");
  await watch(page, `document.querySelector(".pdfo-details textarea")?.value ?? null`);
  await panel.getByRole("button", { name: "Save comment" }).click();
  await expect(page.getByRole("status")).toHaveText(/^Saved the comment on the rectangle/);
  await expect(comment).toHaveValue("Check this total");
  await expect(panel.getByRole("button", { name: "Save comment" })).toHaveCount(0);
  expect(await seen(page)).toEqual(["Check this total"]);
});

test("a moved box stays where it was let go while the move is saved", async ({ page }) => {
  await start(page);
  await openFixture(page, "generated/invoice.pdf");
  await rectangleDetails(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: "Rectangle" })).toHaveCount(0);
  const box = page.locator(".pdfo-selection");
  await expect(box).toBeVisible();
  const from = await box.boundingBox();
  if (!from) {
    throw new Error("No selection");
  }

  await watch(page, `document.querySelector(".pdfo-selection")?.style.left ?? null`);
  const before = await box.evaluate((el) => (el as HTMLElement).style.left);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 80, from.y + from.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByRole("status")).toHaveText(/^Moved the rectangle/);
  await expect(box).toBeVisible();
  const lefts = await seen(page);
  // It leaves where it started and never goes back there.
  expect(lefts[0]).toBe(before);
  expect(lefts.length).toBeGreaterThan(1);
  expect(lefts.slice(1)).not.toContain(before);
});

test("a ticked form box stays ticked while it's saved", async ({ page }) => {
  await start(page);
  await openFixture(page, "public-domain/irs-form-w9.pdf");
  await pickJob(page, "Fill");
  const box = page.getByRole("checkbox", { name: "c1_1[0]" });
  await expect(box).not.toBeChecked();

  await watch(page, `document.querySelector('input[aria-label="c1_1[0]"]')?.checked ?? null`);
  await box.click();
  await expect(page.getByRole("status")).toHaveText(/^Filled in/);
  await expect(page.getByRole("checkbox", { name: "c1_1[0]" })).toBeChecked();
  expect(await seen(page)).toEqual([false, true]);
});

test("a box clicked straight after typing in a field is ticked, and the text is kept", async ({
  page,
}) => {
  await start(page);
  await openFixture(page, "public-domain/irs-form-w9.pdf");
  await pickJob(page, "Fill");
  const name = page.getByRole("textbox", { name: "f1_01[0]" });
  const box = page.getByRole("checkbox", { name: "c1_1[1]" });
  await name.click();
  await page.keyboard.type("Test Company");
  // A real press and release, not Playwright's click, which waits for the box to be ready.
  const at = await box.boundingBox();
  if (!at) {
    throw new Error("No box");
  }
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(80);
  await page.mouse.up();
  await expect(box).toBeChecked();
  await expect(name).toHaveValue("Test Company");
  await expect(page.getByRole("button", { name: "Undo" })).toBeEnabled();
  await expect(box).toBeChecked();
});

test("text typed but not applied isn't lost by saving or clicking another line", async ({
  page,
}) => {
  await start(page);
  await openFixture(page, "generated/invoice.pdf");
  await pickJob(page, "Edit");
  await page.getByRole("button", { name: "Edit text", exact: true }).click();
  await page.getByRole("button", { name: "Edit line “INVOICE”" }).click();
  const box = page.getByRole("textbox", { name: /^New text for the line/ });
  await box.fill("VOICE");

  let downloads = 0;
  page.on("download", () => downloads++);
  await page.keyboard.press("Control+s");
  // Not the status by the line, which says when it gets too long.
  const message = page
    .getByRole("status")
    .filter({ hasText: /^Finish the text you're editing first/ });
  await expect(message).toBeVisible();
  await page.getByRole("button", { name: "Edit line “Date: 3 November 2026”" }).click();
  await expect(box).toHaveValue("VOICE");
  // Back in the text, so Enter does what the message says.
  await expect(box).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(box).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit line “VOICE”" })).toBeVisible();
  expect(downloads).toBe(0);
});
