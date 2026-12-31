// SPDX-License-Identifier: AGPL-3.0-or-later
//
// PDF to Word, made in the browser by the engine itself (packages/core/src/word.ts), and
// nothing is sent anywhere. What's in the document is tested in packages/core (word.test.ts).

import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { openFileMenu, openFixture, start } from "./helpers";

test("Export → Word document makes a .docx on this device, uploading nothing", async ({
  page,
  context,
}) => {
  // Chromium has the File System Access API; use the download path, which tests can see.
  await context.addInitScript(() => {
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
    delete (Window.prototype as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      sent.push(`${request.method()} ${request.url()}`);
    }
  });
  await start(page);
  await openFixture(page, "generated/contract-chromium.pdf");

  await openFileMenu(page);
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: /Word document \(beta\)/ }).check();
  await expect(dialog).toContainText("made on this device");
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("contract-chromium.docx");
  await expect(page.getByRole("status")).toHaveText(/^Exported 2 pages as /);

  const docx = readFileSync(await file.path());
  expect(docx.subarray(0, 4).toString("latin1")).toBe("PK\u0003\u0004");
  expect(docx.includes("word/document.xml")).toBe(true);
  // Nothing was uploaded.
  expect(sent).toEqual([]);
});
