// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Printing: the pages handed to the browser's print window. The window itself belongs to the
// browser and doesn't open in a test, so `print` is replaced: it keeps a copy of what was to be
// printed, which Chromium then prints to a PDF, and that PDF is measured.

import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { audit, openFileMenu, openFixture, pickJob, report, serious, start } from "./helpers";

const MM = 72 / 25.4;

/** Replace the print window with one that keeps a copy of the page and closes at once. */
async function fakePrintWindow(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (window === window.top) {
      return;
    }
    window.print = () => {
      window.dispatchEvent(new Event("beforeprint"));
      const pictures = [...document.images].map((image) => {
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        canvas.getContext("2d")?.drawImage(image, 0, 0);
        return canvas.toDataURL("image/png");
      });
      const copy = document.documentElement.cloneNode(true) as HTMLElement;
      for (const [i, image] of [...copy.querySelectorAll("img")].entries()) {
        image.src = pictures[i] ?? "";
      }
      const top = window.top as Window & { printed?: { title: string; html: string } };
      // The window's title: what Chromium calls the print.
      top.printed = { title: top.document.title, html: `<!doctype html>${copy.outerHTML}` };
      window.dispatchEvent(new Event("afterprint"));
    };
  });
}

interface Printed {
  title: string;
  /** Each sheet's size in points. */
  sheets: { width: number; height: number }[];
  pdf: Buffer;
}

/** What was printed, as Chromium prints it to paper of the sizes the pages ask for. */
async function printed(page: Page): Promise<Printed> {
  await page.waitForFunction(() => "printed" in window, undefined, { timeout: 30_000 });
  const { title, html } = await page.evaluate(
    () => (window as unknown as { printed: { title: string; html: string } }).printed,
  );
  const paper = await page.context().newPage();
  await paper.setContent(html, { waitUntil: "load" });
  const pdf = await paper.pdf({ preferCSSPageSize: true });
  await paper.close();
  const sheets = [...pdf.toString("latin1").matchAll(/\/MediaBox\s*\[([\d.\s]+)\]/g)].map((m) => {
    const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = (m[1] ?? "").trim().split(/\s+/).map(Number);
    return { width: x1 - x0, height: y1 - y0 };
  });
  return { title, sheets, pdf };
}

async function openPrint(page: Page) {
  await openFileMenu(page);
  await page.getByRole("button", { name: "Print", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Print" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.beforeEach(async ({ page }) => {
  await fakePrintWindow(page);
  await start(page);
});

test("prints every page at its own size, with unsaved changes, and tidies up", async ({ page }) => {
  await openFixture(page, "generated/contract-chromium.pdf");
  await pickJob(page, "Pages");
  await page.getByRole("button", { name: "Rotate right" }).click();
  await expect(page.getByRole("status")).toHaveText("Rotated 1 page.");

  const dialog = await openPrint(page);
  const found = serious(await audit(page, "Print"));
  expect(found, report(found)).toEqual([]);
  await dialog.getByRole("button", { name: "Print" }).click();

  const { title, sheets } = await printed(page);
  expect(title).toBe("contract-chromium.pdf");
  expect(sheets.length).toBeGreaterThan(1);
  // Letter paper: the first page was turned, the others weren't.
  expect(sheets[0]?.width).toBeCloseTo(792, 0);
  expect(sheets[0]?.height).toBeCloseTo(612, 0);
  expect(sheets[1]?.width).toBeCloseTo(612, 0);
  expect(sheets[1]?.height).toBeCloseTo(792, 0);
  await expect(dialog).toBeHidden();
  await expect(page.locator("iframe")).toHaveCount(0);
  await expect(page).not.toHaveTitle("contract-chromium.pdf");
});

for (const [what, print] of [
  ["doesn't open", () => undefined],
  [
    "fails",
    () => {
      throw new Error("No printing here");
    },
  ],
] as const) {
  test(`the app keeps its own title when the print window ${what}`, async ({ page }) => {
    await page.addInitScript(`if (window !== window.top) window.print = ${print};`);
    await start(page);
    const title = await page.title();
    await openFixture(page, "generated/invoice.pdf");
    const dialog = await openPrint(page);
    await dialog.getByRole("button", { name: "Print" }).click();
    const said = what === "fails" ? "No printing here" : "The print window didn't open here.";
    await expect(page.getByText(said)).toBeVisible();
    await expect(page).toHaveTitle(title);
  });
}

test("prints a range typed in, from the keyboard", async ({ page }) => {
  await openFixture(page, "generated/report-500-pages.pdf");
  await page.keyboard.press("Control+p");
  const dialog = page.getByRole("dialog", { name: "Print" });
  const range = dialog.getByRole("textbox", { name: "Pages to print, such as 1-3, 5" });
  await range.fill("0");
  await range.press("Enter");
  await expect(dialog.getByRole("alert")).toHaveText(
    '"0" is outside the document (pages 1 to 500)',
  );
  await range.fill("2-3, 500");
  await range.press("Enter");
  const { sheets } = await printed(page);
  expect(sheets).toHaveLength(3);
  for (const { width, height } of sheets) {
    expect(Math.abs(width - 210 * MM)).toBeLessThan(1);
    expect(Math.abs(height - 297 * MM)).toBeLessThan(1);
  }
});

test("a long print shows how far it is, and Stop sends nothing", async ({ page }) => {
  await openFixture(page, "generated/report-500-pages.pdf");
  const dialog = await openPrint(page);
  await dialog.getByRole("button", { name: "Print" }).click();
  await expect(dialog.getByText(/^Getting page \d+ of 500 ready…$/)).toBeVisible();
  await dialog.getByRole("button", { name: "Stop" }).click();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeVisible();
  await expect(page.locator("iframe")).toHaveCount(0);
  expect(await page.evaluate(() => "printed" in window)).toBe(false);
});

test("a file that doesn't allow printing asks for its permissions password", async ({ page }) => {
  await openFixture(page, "generated/restricted-permissions.pdf");
  const dialog = await openPrint(page);
  await expect(dialog).toContainText("This file doesn't allow printing.");
  await dialog.getByRole("button", { name: "Unlock…" }).click();
  const password = page.getByRole("dialog", { name: "Password and permissions" });
  await password.getByLabel("Permissions password").fill("owner-secret");
  await password.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByRole("status")).toHaveText(/^Permissions unlocked/);
  await password.getByRole("button", { name: "Cancel" }).click();

  await (await openPrint(page)).getByRole("button", { name: "Print" }).click();
  expect((await printed(page)).sheets.length).toBeGreaterThan(0);
});

test("prints annotations on white paper, whatever the page colours on screen", async ({ page }) => {
  await openFixture(page, "generated/annotated-contract.pdf");
  await page.keyboard.press("Control+Shift+l");
  await (await openPrint(page)).getByRole("button", { name: "Print" }).click();
  await printed(page);
  const colours = await page.evaluate(async () => {
    const { html } = (window as unknown as { printed: { html: string } }).printed;
    const src = new DOMParser().parseFromString(html, "text/html").images[0]?.src ?? "";
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    context?.drawImage(image, 0, 0);
    const data = context?.getImageData(0, 0, canvas.width, canvas.height).data ?? [];
    let coloured = 0;
    for (let i = 0; i < data.length; i += 4) {
      const [r = 0, g = 0, b = 0] = [data[i], data[i + 1], data[i + 2]];
      if (Math.max(r, g, b) - Math.min(r, g, b) > 60) {
        coloured++;
      }
    }
    return { corner: Array.from(data.slice(0, 3)), coloured, width: canvas.width };
  });
  expect(colours.corner).toEqual([255, 255, 255]);
  expect(colours.coloured).toBeGreaterThan(1000);
  // 300 dots per inch across the page.
  expect(colours.width).toBeGreaterThan(2400);
});
