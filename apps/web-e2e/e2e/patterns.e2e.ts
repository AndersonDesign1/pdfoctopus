// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Finding a pattern to redact. The worker loads the finder when it's first used (worker.ts), so
// this checks that the built app can. What it finds is tested in packages/core.

import { expect, test } from "@playwright/test";
import { openFind, openFixture, start } from "./helpers";

test("Find → Patterns marks every date for redaction", async ({ page }) => {
  await start(page);
  await openFixture(page, "generated/contract-chromium.pdf");
  await openFind(page);
  await page.getByRole("button", { name: "Patterns", exact: true }).click();
  await page.getByRole("button", { name: "Dates", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(/^Marked \d+ match(es)? \(dates\)/);
});
