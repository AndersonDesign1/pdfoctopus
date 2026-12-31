// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Crash recovery: unsaved work is kept locally after a pause, and offered again after a reload.

import { expect, test } from "@playwright/test";
import { engineReady, openFixture, pickJob, start } from "./helpers";

test("an unsaved edit is offered back after the tab is reloaded, and discarding clears it", async ({
  page,
}) => {
  await start(page);
  await openFixture(page, "generated/invoice.pdf");
  await pickJob(page, "Annotate");
  await page.getByRole("button", { name: "Rectangle" }).click();
  const layer = page.locator(".pdfo-annotate-layer").first();
  await expect(layer).toBeVisible();
  const at = await layer.boundingBox();
  if (!at) {
    throw new Error("No page to draw on");
  }
  await page.mouse.move(at.x + 100, at.y + 100);
  await page.mouse.down();
  await page.mouse.move(at.x + 220, at.y + 180, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByRole("status").first()).toHaveText(/^Added a rectangle to page 1/);

  // The snapshot is taken after a one-second pause; a reload before it would lose the edit.
  await page.waitForTimeout(2500);
  page.on("dialog", (dialog) => void dialog.accept());
  await page.reload();
  await engineReady(page);

  const notice = page.getByText(/^Recovered unsaved changes to invoice\.pdf/);
  await expect(notice).toBeVisible();
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(notice).toHaveCount(0);
  await expect(page.getByRole("status").first()).toHaveText(/^Discarded the recovered changes/);

  await page.reload();
  await engineReady(page);
  // The lookup for kept copies runs in the background: wait until it has finished, so "nothing
  // is offered" below means the copy is gone, not that nobody has looked yet.
  await expect(page.locator("[data-recovery-checked=true]")).toHaveCount(1);
  await expect(page.getByText(/^Recovered unsaved changes/)).toHaveCount(0);
});
