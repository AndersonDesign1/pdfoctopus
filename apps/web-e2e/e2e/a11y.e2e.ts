// SPDX-License-Identifier: AGPL-3.0-or-later
//
// axe over the app's main states, in the light and the dark theme: the start screen, a document
// open, each toolbar mode, every dialog, the signature panel, search results, errors, and narrow
// screens. Any serious or critical finding fails the test; lesser ones are printed.

import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { Finding, Job } from "./helpers";
import {
  audit,
  chooseFile,
  openFileMenu,
  openFind,
  openFixture,
  overflowing,
  pickJob,
  rectangleDetails,
  report,
  serious,
  start,
} from "./helpers";

const THEMES = ["light", "dark"] as const;

/** Where each dialog's button is: the More menu ("File"), or one of the dock's jobs. */
const OPENS: Record<string, Job | "File"> = {
  Properties: "File",
  Export: "File",
  Print: "File",
  Compress: "Pages",
  Password: "Protect",
  Split: "Pages",
  "Insert PDF": "Pages",
  Merge: "Pages",
  Move: "Pages",
  Stamp: "Sign",
  Initials: "Sign",
  Sign: "Sign",
  "Flatten form": "Fill",
};

/** Show the button that opens a dialog: open the File menu, or switch to its job. */
async function reveal(page: Page, button: string): Promise<void> {
  const where = OPENS[button];
  if (where === "File") {
    await openFileMenu(page);
  } else if (where) {
    await pickJob(page, where);
  }
}

/** Collects findings over a test, and fails it at the end if any are serious. */
class Audit {
  found: Finding[] = [];
  constructor(private readonly page: Page) {}

  async check(state: string) {
    this.found.push(...(await audit(this.page, state)));
  }

  /** Open a dialog with a button, check it, and close it with Escape. */
  async dialog(button: string | RegExp, state = String(button), close = true) {
    if (typeof button === "string") {
      await reveal(this.page, button);
    }
    await this.page
      .getByRole("button", { name: button, exact: typeof button === "string" })
      .first()
      .click();
    await expect(this.page.getByRole("dialog")).toBeVisible();
    await this.check(state);
    if (close) {
      await this.page.keyboard.press("Escape");
      await expect(this.page.getByRole("dialog")).toHaveCount(0);
    }
  }

  finish() {
    const minor = this.found.filter((f) => !serious([f]).length);
    if (minor.length) {
      console.log(`Lesser findings:\n${report(minor)}`);
    }
    expect(serious(this.found), report(serious(this.found))).toEqual([]);
  }
}

test("landmarks, headings and names in the accessibility tree", async ({ page }) => {
  await start(page);
  await openFixture(page, "generated/annotated-contract.pdf");
  // Only what's listed has to be there (in this order); other children may be in between.
  await expect(page.locator("body")).toMatchAriaSnapshot(`
    - link "Skip to the document"
    - banner:
      - toolbar "Document":
        - button "Pages" [pressed]
        - heading "PDFoctopus" [level=1]
        - button "Find an action"
        - button "Undo"
        - button "More"
        - button "Save"
    - status
    - alert
    - main:
      - navigation "Pages":
        - button "Page 1"
        - button "Page 2"
      - toolbar "View":
        - textbox "Page number"
        - combobox "Zoom"
        - button "Find in document"
      - region "Document pages":
        - img "Page 1 of 2"
        - img "Page 2 of 2"
      - toolbar "Annotate tools":
        - button "Underline"
      - tablist "Jobs":
        - tab "Annotate"
        - tab "Pages"
    - contentinfo:
      - link "Source code"
      - link "Help"
      - link "Privacy"
  `);
});

for (const theme of THEMES) {
  test.describe(`${theme} theme`, () => {
    test.use({ colorScheme: theme });

    test("the start screen, a new PDF, an error and a password", async ({ page }) => {
      const a = new Audit(page);
      await start(page);
      await a.check("start screen");
      await a.dialog("Make a new PDF", "new PDF", false);
      for (const tab of ["Pictures", "Text"]) {
        await page.getByRole("tab", { name: tab }).click();
        await a.check(`new PDF: ${tab}`);
      }
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);

      await chooseFile(page, "generated/malformed-empty.pdf");
      await expect(page.getByRole("alert").filter({ hasText: "Could not open" })).toBeVisible();
      await a.check("error");

      await chooseFile(page, "generated/encrypted-aes256.pdf");
      await expect(page.getByRole("dialog", { name: "Password required" })).toBeVisible();
      await a.check("password");
      await page.getByLabel("Password", { exact: true }).fill("wrong");
      await page.keyboard.press("Enter");
      await expect(page.getByText("That password isn't right")).toBeVisible();
      await a.check("wrong password");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      a.finish();
    });

    test("a document, its jobs and dialogs", async ({ page }) => {
      const a = new Audit(page);
      await start(page);
      await openFixture(page, "generated/annotated-contract.pdf");
      await a.check("document open");
      await openFileMenu(page);
      await a.check("File menu");
      await page.keyboard.press("Escape");
      await expect(page.locator("#pdfo-file-menu")).toHaveCount(0);
      for (const job of ["Sign", "Fill", "Edit", "Pages", "Protect"] as const) {
        await pickJob(page, job);
        await a.check(`${job} job`);
      }
      for (const name of [
        "Properties",
        "Export",
        "Print",
        "Compress",
        "Password",
        "Split",
        "Insert PDF",
        "Merge",
        "Stamp",
        "Initials",
      ]) {
        await a.dialog(name);
      }
      await a.dialog("Sign", "sign", false);
      for (const tab of ["Type", "Upload", "Digital ID"]) {
        await page.getByRole("tab", { name: tab }).click();
        await a.check(`sign: ${tab}`);
      }
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);

      a.finish();
    });

    test("the tools in use on a document", async ({ page }) => {
      const a = new Audit(page);
      await start(page);
      await openFixture(page, "generated/annotated-contract.pdf");
      await pickJob(page, "Annotate");
      await page.getByRole("button", { name: "Select, move or delete annotations" }).click();
      await a.check("select tool");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);

      await pickJob(page, "Edit");
      await page.getByRole("button", { name: "Edit text", exact: true }).click();
      await expect(page.locator(".pdfo-text-line").first()).toBeVisible();
      await a.check("edit text");
      await a.dialog("What can and can't be edited", "editing text help");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);

      await pickJob(page, "Annotate");
      await page.getByRole("button", { name: "Rectangle" }).click();
      await a.check("annotate");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);

      await pickJob(page, "Fill");
      await page.getByRole("button", { name: "Text field" }).click();
      await a.check("form building");
      await page
        .locator(".pdfo-field-draw-layer")
        .first()
        .click({ position: { x: 100, y: 100 } });
      await expect(page.getByRole("dialog")).toBeVisible();
      await a.check("field dialog");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);

      a.finish();
    });

    test("a date, search results and redaction marks", async ({ page }) => {
      const a = new Audit(page);
      await start(page);
      await openFixture(page, "generated/annotated-contract.pdf");
      await pickJob(page, "Sign");
      const signTools = page.getByRole("toolbar", { name: "Sign tools" });
      await signTools.getByRole("button", { name: "Date", exact: true }).click();
      await a.check("placing a date");
      await page.keyboard.press("Enter");
      await expect(page.getByRole("status")).toContainText("Added the date");

      await openFind(page);
      await page.getByRole("searchbox").fill("the");
      await page.keyboard.press("Enter");
      await expect(page.locator(".search-count")).toContainText(/Match 1 of \d/);
      await a.check("search results");
      await page.getByRole("button", { name: "Redact all" }).click();
      await pickJob(page, "Protect");
      await a.dialog(/Apply redactions/, "apply redactions");

      // Export again, after the edits above (redaction marks, a date).
      await openFileMenu(page);
      await page.getByRole("button", { name: "Export", exact: true }).click();
      await a.check("export");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      a.finish();
    });

    test("the Details panel and Find an action", async ({ page }) => {
      const a = new Audit(page);
      await start(page);
      await openFixture(page, "generated/invoice.pdf");
      await rectangleDetails(page);
      await a.check("details panel");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("region", { name: "Rectangle" })).toHaveCount(0);

      await page.keyboard.press("Control+k");
      await expect(page.getByRole("dialog", { name: "Find an action" })).toBeVisible();
      await a.check("find an action");
      await page.getByRole("combobox", { name: "Find an action" }).fill("zzz");
      await expect(page.getByText("No action matches that.")).toBeVisible();
      await a.check("find an action, nothing found");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      a.finish();
    });

    test("forms, signatures and moving pages", async ({ page }) => {
      const a = new Audit(page);
      await start(page);
      await openFixture(page, "public-domain/irs-form-w9.pdf");
      await expect(page.locator(".pdfo-form-field").first()).toBeVisible();
      await a.check("form filling");
      await a.dialog("Flatten form");
      await a.dialog("Move", "move pages");

      await openFixture(page, "generated/signed.pdf");
      await expect(page.getByRole("button", { name: "Signatures" })).toBeVisible();
      await a.check("signed file");
      await a.dialog("Signatures", "signature panel");
      a.finish();
    });

    test("narrow screens", async ({ page }) => {
      const a = new Audit(page);
      await start(page);
      await openFixture(page, "generated/signed.pdf");
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 700 });
        await a.check(`${width} px wide`);
        // Nothing wider than the window: the toolbars wrap (WCAG 1.4.10). Not the window,
        // and not any of the app's own boxes either (only the document view scrolls sideways).
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `sideways scrolling at ${width} px`).toBeLessThanOrEqual(0);
        expect(await overflowing(page), `past the edge at ${width} px`).toEqual([]);
      }
      for (const name of [
        "Export",
        "Print",
        "Signatures",
        "Properties",
        "Split",
        "Insert PDF",
        "Sign",
        "Stamp",
        "Password",
        "Compress",
      ]) {
        await a.dialog(name, `${name}, 320 px wide`, false);
        expect(await overflowing(page), `${name} past the edge at 320 px`).toEqual([]);
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);
      }
      // 200% zoom of a 1280 × 720 window: the window scrolls, and the document keeps 85% of
      // its height.
      await page.setViewportSize({ width: 640, height: 360 });
      const scroller = await page.getByRole("region", { name: "Document pages" }).boundingBox();
      expect(scroller?.height ?? 0).toBeGreaterThanOrEqual(0.85 * 360 - 1);
      a.finish();
    });
  });
}
