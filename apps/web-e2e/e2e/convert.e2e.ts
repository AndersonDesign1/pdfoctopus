// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The web app and the conversion server (services/convert), with the server's API faked by
// Playwright: nothing is sent before "Send and convert", Cancel sends nothing, what is sent is
// the file's bytes and kind (never its name), and the PDF that comes back opens. The consent
// dialog passes axe.

import { readFileSync } from "node:fs";
import type { Page, Request } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { audit, fixture, report, serious, start } from "./helpers";

const DOCX = Buffer.from("PK\u0003\u0004 a Word file, as far as the fake server cares");

// The reset is said in the user's own time, relative to today: a fixed clock and time zone
// make that the same on every run (midnight UTC is 1:00 AM in Berlin, the next day).
const NOW = new Date("2026-12-07T15:00:00Z");
test.use({ locale: "en-US", timezoneId: "Europe/Berlin" });

function statusBody(enabled: boolean) {
  return {
    enabled,
    maxFileBytes: 25 * 1024 * 1024,
    perMinute: 3,
    dailyPerIp: 20,
    dailyGlobal: 300,
    timeoutSeconds: 60,
    ipLeft: enabled ? 18 : null,
    globalLeft: enabled ? 290 : null,
    resetsAt: "2026-12-08T00:00:00.000Z",
  };
}

/** Fakes the API; returns the conversion requests it received. */
async function fakeServer(page: Page, enabled: boolean): Promise<Request[]> {
  const uploads: Request[] = [];
  await page.route("**/api/convert/status", (route) =>
    route.fulfill({ json: statusBody(enabled) }),
  );
  await page.route("**/api/convert/office-to-pdf*", (route) => {
    uploads.push(route.request());
    return route.fulfill({
      body: readFileSync(fixture("generated/invoice.pdf")),
      headers: {
        "Content-Type": "application/pdf",
        "X-Conversions-Left": "17",
        "X-Conversions-Left-Global": "289",
      },
    });
  });
  return uploads;
}

/**
 * A request of the test's own, answered by the fake server only after every request the page
 * had already started: anything sent on Cancel has reached the server once this returns.
 */
async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await (await fetch("/api/convert/status", { cache: "no-store" })).json();
  });
}

async function chooseDocx(page: Page): Promise<void> {
  await page.locator('input[type="file"][accept*="pdf"]').first().setInputFiles({
    name: "Quarterly report.docx",
    mimeType: "application/octet-stream",
    buffer: DOCX,
  });
}

test("an Office file is sent only after consent, without its name, and the PDF opens", async ({
  page,
}) => {
  const uploads = await fakeServer(page, true);
  await page.clock.setFixedTime(NOW);
  await start(page);

  await chooseDocx(page);
  const dialog = page.getByRole("dialog", { name: "Convert on PDFoctopus's server?" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Quarterly report.docx (a Word document)");
  await expect(dialog).toContainText("18 of 20 left today, resets tomorrow at 1:00 AM.");
  const found = serious(await audit(page, "consent dialog"));
  expect(found, report(found)).toEqual([]);

  // Cancel: nothing is sent.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Not converted. Nothing was sent.")).toBeVisible();
  await settle(page);
  expect(uploads).toHaveLength(0);

  // Send and convert: the bytes and the kind, not the name; the PDF opens, unsaved.
  await chooseDocx(page);
  await dialog.getByRole("button", { name: "Send and convert" }).click();
  await expect(page.getByRole("img", { name: /^Page 1 of \d+/ })).toBeVisible({ timeout: 30_000 });
  // One upload, the one sent now: none came late from the Cancel above either.
  expect(uploads).toHaveLength(1);
  const upload = uploads[0];
  expect(new URL(upload?.url() ?? "").pathname + new URL(upload?.url() ?? "").search).toBe(
    "/api/convert/office-to-pdf?type=docx",
  );
  expect(upload?.method()).toBe("POST");
  expect(upload?.postDataBuffer()?.equals(DOCX)).toBe(true);
  expect(JSON.stringify(await upload?.allHeaders())).not.toContain("Quarterly");
  await expect(
    page.getByText(/Converted Quarterly report\.docx with PDFoctopus's conversion server/),
  ).toBeVisible();
});

test("while conversions are switched off, nothing can be sent", async ({ page }) => {
  const uploads = await fakeServer(page, false);
  await start(page);
  await chooseDocx(page);
  const dialog = page.getByRole("dialog", { name: "Convert on PDFoctopus's server?" });
  await expect(dialog).toContainText("switched off");
  await expect(dialog.getByRole("button", { name: "Send and convert" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await settle(page);
  expect(uploads).toHaveLength(0);
});
