// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Shared steps for the browser tests: opening a fixture, and running axe over the page.

import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { NEWS } from "../../web/src/welcome/news";

/** A file in the repository's fixtures folder. */
export function fixture(path: string): string {
  return fileURLToPath(new URL(`../../../fixtures/${path}`, import.meta.url));
}

/** Load the app (from `url`, the test server's by default) and wait for the PDF engine. */
export async function start(page: Page, url = "/"): Promise<void> {
  // The first-run tour, the "Need a hand?" card and the start screen's pop-ups would sit over the
  // app; these tests don't need them (welcome.e2e.ts has the pop-ups).
  await page.addInitScript((news) => {
    localStorage.setItem("pdfoctopus.tour", "done");
    localStorage.setItem("pdfoctopus.stuck-help", "off");
    localStorage.setItem("pdfoctopus.whats-new", news);
    localStorage.setItem("pdfoctopus.recent-offer", "answered");
  }, NEWS);
  await page.goto(url);
  await engineReady(page);
}

/** Wait for the start screen and the PDF engine, after a page has loaded or reloaded. */
export async function engineReady(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { name: "What do you want to do?" })).toBeVisible();
  // The loading bar goes once MuPDF is ready. If it fails to load, the "couldn't be loaded"
  // message takes the bar's place (same box), so wait for the box to go.
  await expect(page.locator(".engine-loading")).toHaveCount(0, { timeout: 30_000 });
}

/** The jobs in the dock, each with its own tools. */
export type Job = "Annotate" | "Sign" | "Fill" | "Edit" | "Pages" | "Protect";

/** Switch the dock to a job, so its tools show. */
export async function pickJob(page: Page, job: Job): Promise<void> {
  const tab = page.getByRole("tablist", { name: "Jobs" }).getByRole("tab", { name: job });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  // Let the pill and the labels settle, so checks see the dock as people do once it stops.
  await page.waitForFunction(() =>
    (document.querySelector(".dock")?.getAnimations({ subtree: true }) ?? []).every(
      (a) => a.playState !== "running",
    ),
  );
}

/** Open the More menu (Open, New, Save as, Export, Properties, Redo, find, theme, tour). */
export async function openFileMenu(page: Page): Promise<void> {
  const file = page.getByRole("button", { name: "More", exact: true });
  if ((await file.getAttribute("aria-expanded")) !== "true") {
    await file.click();
  }
  await expect(page.locator('[id^="pdfo-file-menu"]')).toBeVisible();
}

/** Bring out the find box (the view bar's search button), unless it's out already. */
export async function openFind(page: Page): Promise<void> {
  const box = page.getByRole("searchbox", { name: "Find in document" });
  if (await box.count()) {
    return;
  }
  await page.getByRole("button", { name: "Find in document" }).click();
  await expect(box).toBeFocused();
}

/** Choose a file with the Open button's file picker. */
export async function chooseFile(page: Page, path: string): Promise<void> {
  await page.locator('input[type="file"][accept*="pdf"]').first().setInputFiles(fixture(path));
}

/** Open a fixture and wait for its first page. */
export async function openFixture(page: Page, path: string): Promise<void> {
  await chooseFile(page, path);
  await expect(page.getByRole("img", { name: /^Page 1 of \d+/ })).toBeVisible({ timeout: 30_000 });
}

export interface Finding {
  state: string;
  id: string;
  impact: string;
  help: string;
  targets: string[];
}

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];

function findings(state: string, results: Awaited<ReturnType<AxeBuilder["analyze"]>>) {
  return results.violations.map(
    (v): Finding => ({
      state,
      id: v.id,
      impact: v.impact ?? "unknown",
      help: v.help,
      targets: v.nodes.map((n) => `${n.target.join(" ")}: ${n.failureSummary ?? ""}`),
    }),
  );
}

/**
 * Run axe (WCAG 2.0, 2.1 and 2.2 A and AA, and best practices) and return what it finds.
 * The PDF page bitmaps are left out: what's on them is the document's, not the app's. The
 * controls drawn over the pages (form fields, lines of text to edit) are checked on their own,
 * without the target size rule: they're as big as the document draws them (zooming in makes
 * them bigger), which WCAG 2.5.8 allows.
 */
export async function audit(page: Page, state: string): Promise<Finding[]> {
  // Check what people see once things stop moving: halfway through a fade, colours are a blend
  // of the two states and the contrast measured is neither's. Looping animations don't end.
  await page
    .waitForFunction(
      () =>
        document
          .getAnimations()
          .every(
            (a) =>
              a.playState !== "running" ||
              a.effect?.getComputedTiming().iterations === Number.POSITIVE_INFINITY,
          ),
      undefined,
      { timeout: 5000 },
    )
    .catch(() => {});
  const app = await new AxeBuilder({ page }).withTags(TAGS).exclude(".pdfo-page").analyze();
  const pages = (await page.locator(".pdfo-page").count())
    ? await new AxeBuilder({ page })
        .withTags(TAGS)
        .include(".pdfo-page")
        .exclude(".pdfo-page > canvas")
        .disableRules(["target-size"])
        .analyze()
    : null;
  return [...findings(state, app), ...(pages ? findings(`${state} (on the page)`, pages) : [])];
}

/**
 * Elements that reach past the window's left or right edge, other than inside the document
 * view and the page list (which scroll on purpose) and things hidden for screen readers.
 */
export async function overflowing(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const own =
      "body *:not(.pdfo-scroller *, .pdfo-thumbs *, .visually-hidden, .visually-hidden *)";
    return [...document.querySelectorAll<HTMLElement>(own)]
      .filter((el) => {
        if (!el.getClientRects().length || el.matches(".pdfo-keyboard-add:not(:focus)")) {
          return false;
        }
        const box = el.getBoundingClientRect();
        const scrollsSideways = el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0;
        const style = getComputedStyle(el);
        const canScroll = style.overflowX === "auto" || style.overflowX === "scroll";
        return box.right > width + 0.5 || box.left < -0.5 || (scrollsSideways && canScroll);
      })
      .map((el) => `${el.tagName.toLowerCase()}.${el.className}`);
  });
}

/** Findings serious enough to fail the build. */
export function serious(found: Finding[]): Finding[] {
  return found.filter((f) => f.impact === "serious" || f.impact === "critical");
}

/** A readable list of findings, for a failing test's message. */
export function report(found: Finding[]): string {
  return found
    .map((f) => `[${f.state}] ${f.impact} ${f.id}: ${f.help}\n  ${f.targets.join("\n  ")}`)
    .join("\n");
}

/** Draw a rectangle on page 1 with the pointer, select it, and open its Details panel. */
export async function rectangleDetails(page: Page): Promise<void> {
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
  await expect(page.getByRole("status")).toHaveText(/^Added a rectangle to page 1/);
  await page.getByRole("button", { name: "Select, move or delete annotations" }).click();
  const select = page.locator(".pdfo-select-layer").first();
  const details = page.getByRole("button", { name: "Details", exact: true });
  // The layer reads the page's annotations first: click until the selection shows.
  await expect(async () => {
    const box = await select.boundingBox();
    if (!box) {
      throw new Error("No selection layer");
    }
    await page.mouse.click(box.x + 160, box.y + 140);
    await expect(details).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await details.click();
  await expect(page.getByRole("region", { name: "Rectangle" })).toBeVisible();
}
