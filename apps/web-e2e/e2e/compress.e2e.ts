// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Compress, Password and Stamp dialogs are loaded when first opened. If that fails (the connection
// drops before the app is cached), the open document must stay as it is, with an alert, and the
// dialog must open once the connection is back.

import { expect, test } from "@playwright/test";
import { openFixture, pickJob, start } from "./helpers";

const CHUNK = "**/assets/CompressDialog-*.js";

test("a Compress dialog that can't be loaded leaves the document open, and can be retried", async ({
  page,
}) => {
  await start(page);
  await openFixture(page, "generated/invoice.pdf");
  await pickJob(page, "Pages");

  await page.route(CHUNK, (route) => route.abort("failed"));
  await page.getByRole("button", { name: "Compress", exact: true }).click();

  await expect(
    page.getByRole("alert").filter({ hasText: "Could not open Compress" }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // The editor is still mounted, with its page.
  await expect(page.getByRole("img", { name: /^Page 1 of \d+/ })).toBeVisible();

  await page.unroute(CHUNK);
  await page.getByRole("button", { name: "Compress", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Compress" })).toBeVisible();
  await expect(page.getByText(/What takes up the space/)).toBeVisible({ timeout: 30_000 });
});

test("a Password dialog that can't be loaded leaves the document open, and can be retried", async ({
  page,
}) => {
  const chunk = "**/assets/SecurityDialog-*.js";
  await start(page);
  await openFixture(page, "generated/invoice.pdf");
  await pickJob(page, "Protect");

  await page.route(chunk, (route) => route.abort("failed"));
  await page.getByRole("button", { name: "Password", exact: true }).click();

  await expect(
    page.getByRole("alert").filter({ hasText: "Could not open Password" }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("img", { name: /^Page 1 of \d+/ })).toBeVisible();

  await page.unroute(chunk);
  await page.getByRole("button", { name: "Password", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Password and permissions" })).toBeVisible();
});

test("a Stamp dialog that can't be loaded leaves the document open, and can be retried", async ({
  page,
}) => {
  const chunk = "**/assets/StampDialog-*.js";
  await start(page);
  await openFixture(page, "generated/invoice.pdf");
  await pickJob(page, "Sign");

  await page.route(chunk, (route) => route.abort("failed"));
  await page.getByRole("button", { name: "Stamp", exact: true }).click();

  await expect(page.getByRole("alert").filter({ hasText: "Could not open Stamp" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("img", { name: /^Page 1 of \d+/ })).toBeVisible();

  await page.unroute(chunk);
  await page.getByRole("button", { name: "Stamp", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
});
