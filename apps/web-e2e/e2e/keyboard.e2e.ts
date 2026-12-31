// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The app with the keyboard alone: skip link, dialogs (focus kept inside, Escape, focus back to
// the button that opened them), the page list, page navigation, zoom, search, and adding a
// shape without a pointer.

import type { Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import {
  chooseFile,
  openFileMenu,
  openFind,
  openFixture,
  pickJob,
  rectangleDetails,
  start,
} from "./helpers";

/** Press Tab until `target` has the focus (failing after `limit` presses). */
async function tabTo(page: Page, target: Locator, limit = 80, key = "Tab"): Promise<void> {
  for (let i = 0; i < limit; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) {
      return;
    }
    await page.keyboard.press(key);
  }
  await expect(target).toBeFocused();
}

test("skip link, dialogs and focus", async ({ page }) => {
  await start(page);
  await openFixture(page, "generated/report-500-pages.pdf");
  // Start from the top, as after loading the page.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  // The skip link is the first stop, and takes the focus to the document.
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to the document" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Document pages" })).toBeFocused();

  // A dialog opened from the keyboard keeps the focus inside, closes on Escape, and gives the
  // focus back to the menu it came from.
  const file = page.getByRole("button", { name: "More", exact: true });
  await tabTo(page, file, 80, "Shift+Tab");
  await page.keyboard.press("Enter");
  const properties = page.getByRole("button", { name: "Properties" });
  await tabTo(page, properties, 10);
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Document properties" });
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("Tab");
    const inside = await dialog.evaluate((d) => d.contains(document.activeElement));
    // The browser's own controls (outside the page) may take a turn; never the app behind.
    const outside = await page.evaluate(
      () =>
        document.activeElement !== document.body &&
        !document.activeElement?.closest("dialog") &&
        document.activeElement !== null,
    );
    expect(inside || !outside, "focus left the dialog").toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(file).toBeFocused();

  // The same for the Move dialog, which also moves pages without dragging.
  await pickJob(page, "Pages");
  const move = page.getByRole("button", { name: "Move", exact: true });
  await move.focus();
  await page.keyboard.press("Enter");
  const moveDialog = page.getByRole("dialog", { name: "Move pages" });
  await expect(moveDialog).toBeVisible();
  const position = moveDialog.getByRole("spinbutton", { name: "New page number" });
  await expect(position).toBeFocused();
  await position.fill("3");
  await page.keyboard.press("Enter");
  await expect(moveDialog).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveText("Moved 1 page.");
  await expect(move).toBeFocused();
});

test("page list, page navigation, zoom and search", async ({ page }) => {
  await start(page);
  await openFixture(page, "generated/report-500-pages.pdf");
  const pageNumber = page.getByRole("textbox", { name: "Page number" });
  // The Pages job shows how many pages are selected.
  await pickJob(page, "Pages");

  // The page list is one Tab stop; the arrow keys go through the pages and show each one.
  const first = page.getByRole("button", { name: "Page 1", exact: true });
  await first.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("button", { name: "Page 3", exact: true })).toBeFocused();
  await expect(pageNumber).toHaveValue("3");
  // Only one thumbnail is in the Tab order.
  await expect(page.locator(".pdfo-thumb[tabindex='0']")).toHaveCount(1);

  // Space selects, Shift+arrow selects a range.
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "Page 3", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(page.locator(".page-target")).toHaveText("3 pages selected");

  // End goes to the last page, even though its thumbnail wasn't on screen.
  await page.keyboard.press("End");
  await expect(page.getByRole("button", { name: "Page 500", exact: true })).toBeFocused();
  await expect(pageNumber).toHaveValue("500");
  await page.keyboard.press("Home");
  await expect(first).toBeFocused();

  // Alt+Down moves the focused page down one place, and the focus goes with it.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Alt+ArrowDown");
  await expect(page.getByRole("status")).toHaveText("Moved 1 page.");
  await expect(page.getByRole("button", { name: "Page 2", exact: true })).toBeFocused();

  // Page number box, then zoom with the keyboard.
  await pageNumber.focus();
  await pageNumber.fill("42");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("img", { name: /^Page 42 of 500/ })).toBeInViewport();
  const zoom = page.getByRole("combobox", { name: "Zoom" });
  await page.getByRole("region", { name: "Document pages" }).focus();
  await page.keyboard.press("Control+=");
  await expect(zoom).toHaveValue("custom");

  // Search: Ctrl+F, type, Enter, and the count is announced. It starts from the page being
  // read (page 42 has the 42nd "Section"), and Enter and Shift+Enter go to the next and back.
  await page.keyboard.press("Control+f");
  await expect(page.getByRole("searchbox")).toBeFocused();
  await page.keyboard.type("Section");
  await page.keyboard.press("Enter");
  const count = page.locator(".search-count");
  await expect(count).toHaveAttribute("aria-live", "polite");
  await expect(count).toHaveText("Match 42 of 500");
  await page.keyboard.press("Enter");
  await expect(count).toHaveText("Match 43 of 500");
  await page.keyboard.press("Shift+Enter");
  await expect(count).toHaveText("Match 42 of 500");
});

test("adding a rectangle without a pointer", async ({ page }) => {
  await start(page);
  await openFixture(page, "generated/invoice.pdf");
  await page.getByRole("button", { name: "Rectangle" }).focus();
  await page.keyboard.press("Enter");
  const add = page.getByRole("button", { name: "Add a rectangle to page 1" });
  await tabTo(page, add);
  await expect(add).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toHaveText(/^Added a rectangle to page 1/);
  // The page's layer is new after the edit; its button has the focus again, to add another.
  await expect(add).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toHaveText(/^Added a rectangle to page 1/);
  await expect(page.getByRole("button", { name: /^Undo ./ })).toBeEnabled();

  // A later edit that redraws the page (Undo, from the document) leaves the focus where it is.
  const view = page.getByRole("region", { name: "Document pages" });
  await view.focus();
  await page.keyboard.press("Control+z");
  await expect(page.getByRole("status")).toHaveText(/^Undone/);
  await expect(view).toBeFocused();

  // A note opens its editor; Escape goes back to the button.
  await page.getByRole("button", { name: "Note" }).click();
  const addNote = page.getByRole("button", { name: "Add a note to page 1" });
  await tabTo(page, addNote);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "Note text" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(addNote).toBeFocused();
});

test("focus after placing a date and adding a form field from the keyboard", async ({ page }) => {
  await start(page);
  await openFixture(page, "generated/invoice.pdf");

  // A date: placed with the keys, applied with Enter; the focus goes to the document.
  await pickJob(page, "Sign");
  const date = page
    .getByRole("toolbar", { name: "Sign tools" })
    .getByRole("button", { name: "Date", exact: true });
  await date.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: /^Your date\./ })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toHaveText(/^Added the date/);
  await expect(page.getByRole("region", { name: "Document pages" })).toBeFocused();

  // A form field: its dialog closes back onto the button that opened it.
  await pickJob(page, "Fill");
  await page.getByRole("button", { name: "Text field" }).focus();
  await page.keyboard.press("Enter");
  const add = page.getByRole("button", { name: "Add a text field to page 1" });
  await tabTo(page, add);
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveText(/^Added a text field to page 1/);
  await expect(add).toBeFocused();
});

test("a range from the keyboard starts at the focused page", async ({ page }) => {
  await start(page);
  await openFixture(page, "generated/report-500-pages.pdf");
  await pickJob(page, "Pages");
  const thumb = (n: number) => page.getByRole("button", { name: `Page ${n}`, exact: true });
  await thumb(1).focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space"); // page 2 selected
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press("Control+ArrowDown");
  }
  await expect(thumb(5)).toBeFocused();
  await page.keyboard.press("Shift+ArrowDown");
  // Pages 5 and 6, not 2 to 6.
  await expect(page.locator(".page-target")).toHaveText("2 pages selected");
  await expect(thumb(5)).toHaveAttribute("aria-pressed", "true");
  await expect(thumb(6)).toHaveAttribute("aria-pressed", "true");
  await expect(thumb(2)).toHaveAttribute("aria-pressed", "false");
});

test("each dialog opens with the focus on its first control", async ({ page }) => {
  await start(page);
  const check = async (button: string, name: string | RegExp, show?: () => Promise<void>) => {
    await show?.();
    await page.getByRole("button", { name: button, exact: true }).first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const focused = dialog.locator(":focus");
    await expect(focused).toHaveCount(1);
    await expect(focused).toHaveAccessibleName(name);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  };
  await openFixture(page, "generated/annotated-contract.pdf");
  await check("Properties", "Close", () => openFileMenu(page));
  await check("Split", /^Pages/, () => pickJob(page, "Pages"));
  await check("Move", "New page number");
  await check("Export", /\S/, () => openFileMenu(page));
  // The Signatures list scrolls, so it takes the focus too; Close comes first all the same.
  await openFixture(page, "generated/signed.pdf");
  await check("Signatures", "Close");
});

test("an arrow key at the end of the page list doesn't pull the focus back later", async ({
  page,
}) => {
  await start(page);
  await openFixture(page, "generated/annotated-contract.pdf");
  await page.getByRole("button", { name: "Page 1", exact: true }).focus();
  // Already at the first page: nothing moves.
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowUp");
  // Elsewhere, and something re-renders the page list (search results, the zoom).
  await openFind(page);
  const search = page.getByRole("searchbox");
  await search.focus();
  await page.keyboard.type("the");
  await page.keyboard.press("Enter");
  await expect(page.locator(".search-count")).toHaveText(/^Match \d+ of \d+/);
  await page.getByRole("combobox", { name: "Zoom" }).selectOption("150");
  await search.focus();
  await page.keyboard.type("m");
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("them");
});

test("Find an action: type, pick with the arrow keys, run with Enter", async ({ page }) => {
  await start(page);
  await openFixture(page, "generated/report-500-pages.pdf");
  const view = page.getByRole("region", { name: "Document pages" });
  await view.focus();

  await page.keyboard.press("Control+k");
  const box = page.getByRole("combobox", { name: "Find an action" });
  await expect(box).toBeFocused();
  await page.keyboard.type("rotate");
  const options = page.getByRole("listbox", { name: "Actions" }).getByRole("option");
  await expect(options.first()).toHaveText(/Rotate pages left/);
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await expect(options.filter({ hasText: "Rotate pages right" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveText("Rotated 1 page.");

  // Escape closes it and gives the focus back.
  await view.focus();
  await page.keyboard.press("Control+k");
  await expect(box).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(view).toBeFocused();
});

test("the Details panel changes a comment and the opacity from the keyboard", async ({ page }) => {
  await start(page);
  await openFixture(page, "generated/invoice.pdf");
  await rectangleDetails(page);
  const panel = page.getByRole("region", { name: "Rectangle" });

  await panel.getByRole("textbox", { name: "Comment" }).fill("Check this total");
  await panel.getByRole("button", { name: "Save comment" }).click();
  await expect(page.getByRole("status")).toHaveText(/^Saved the comment on the rectangle/);
  await expect(panel.getByRole("textbox", { name: "Comment" })).toHaveValue("Check this total");

  const opacity = panel.getByRole("slider", { name: "Opacity" });
  await opacity.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("status")).toHaveText(/^Set the rectangle to 95% opacity/);
  // The slider keeps the focus after the change, so the next arrow key changes it again.
  await expect(opacity).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("status")).toHaveText(/^Set the rectangle to 90% opacity/);

  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
});

test("quick arrow keys on the opacity slider each count", async ({ page }) => {
  await start(page);
  await openFixture(page, "generated/invoice.pdf");
  await rectangleDetails(page);
  const panel = page.getByRole("region", { name: "Rectangle" });
  const opacity = panel.getByRole("slider", { name: "Opacity" });
  await opacity.focus();

  // Faster than a change is saved and the page redrawn: the slider mustn't go back to the
  // opacity the rectangle had before, or the next key would start from there.
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press("ArrowLeft");
  }
  await expect(page.getByRole("status")).toHaveText(/^Set the rectangle to 85% opacity/);
  await expect(opacity).toHaveValue("85");
  await expect(opacity).toBeFocused();
});

test("a comment saved while the opacity is going in isn't lost when the panel is closed", async ({
  page,
}) => {
  await start(page);
  await openFixture(page, "generated/invoice.pdf");
  await rectangleDetails(page);
  const panel = page.getByRole("region", { name: "Rectangle" });
  await expect(panel.getByRole("slider", { name: "Opacity" })).toBeVisible();

  // All in one go, before the first change can be saved: move the slider (sent), type a
  // comment and press Ctrl+Enter (waits for that save), move the slider again (waits too),
  // then Escape (closes once those have gone in).
  await panel.evaluate((section) => {
    const slider = section.querySelector<HTMLInputElement>('input[type="range"]');
    const words = section.querySelector<HTMLTextAreaElement>("textarea");
    if (!slider || !words) {
      throw new Error("No slider or comment box");
    }
    const setValue = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      const proto = Object.getPrototypeOf(el) as object;
      Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const key = (el: Element, type: string, init: KeyboardEventInit) =>
      el.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));
    setValue(slider, "95");
    key(slider, "keyup", { key: "ArrowLeft" });
    setValue(words, "Late note");
    key(words, "keydown", { key: "Enter", ctrlKey: true });
    setValue(slider, "90");
    key(slider, "keyup", { key: "ArrowLeft" });
    key(slider, "keydown", { key: "Escape" });
  });

  await expect(panel).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveText(/^Saved the comment on the rectangle/);
  await page.getByRole("button", { name: "Details", exact: true }).click();
  const reopened = page.getByRole("region", { name: "Rectangle" });
  await expect(reopened.getByRole("textbox", { name: "Comment" })).toHaveValue("Late note");
  await expect(reopened.getByRole("slider", { name: "Opacity" })).toHaveValue("90");
});

test("Dark pages: toggle from the button and the keyboard, remembered, display only", async ({
  page,
}) => {
  await start(page);
  await openFixture(page, "generated/invoice.pdf");
  const canvas = page.getByRole("img", { name: /^Page 1 of/ });
  const corner = () =>
    canvas.evaluate((el) => {
      const c = el as HTMLCanvasElement;
      return Array.from(c.getContext("2d")?.getImageData(2, 2, 1, 1).data ?? []).slice(0, 3);
    });
  await expect.poll(async () => (await corner())[0]).toBe(255);

  // The button is a toggle button that Tab can reach and Enter can press.
  const toggle = page.getByRole("button", { name: "Dark pages", exact: true }).first();
  await tabTo(page, toggle, 120);
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await corner())[0]).toBeLessThan(60);
  expect(await page.evaluate(() => localStorage.getItem("pdfoctopus.dark-pages"))).toBe("on");

  // The shortcut turns it off again.
  await page.keyboard.press("Control+Shift+L");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => (await corner())[0]).toBe(255);
});

test("a message slides in at the side, can be closed, and stays readable by screen readers", async ({
  page,
}) => {
  await start(page);
  await openFixture(page, "generated/contract-libreoffice.pdf");
  await pickJob(page, "Pages");
  const close = page.getByRole("button", { name: "Close message" });
  const viewer = page.locator("#pdfo-document");
  const before = await viewer.boundingBox();
  await page
    .getByRole("button", { name: /Rotate.*right/i })
    .first()
    .click();
  await expect(page.getByRole("status")).toHaveText("Rotated 1 page.");
  await expect(close).toBeVisible();
  // It lies over the page: nothing moves to make room for it.
  expect((await viewer.boundingBox())?.y).toBe(before?.y);

  await close.focus();
  await page.keyboard.press("Enter");
  await expect(close).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveText("Rotated 1 page.");
  await expect(viewer).toBeFocused();

  // The same words again are a new message, and it leaves by itself.
  await page
    .getByRole("button", { name: /Rotate.*right/i })
    .first()
    .click();
  await expect(close).toBeVisible();
  await page.mouse.move(5, 400);
  await expect(close).toHaveCount(0, { timeout: 12_000 });
});

test("closing an error with nothing open keeps the keyboard in the page", async ({ page }) => {
  await start(page);
  await chooseFile(page, "generated/malformed-empty.pdf");
  await expect(page.getByRole("alert").filter({ hasText: "Could not open" })).toBeVisible();
  const close = page.getByRole("button", { name: "Close message" });
  await close.focus();
  await page.keyboard.press("Enter");
  await expect(close).toHaveCount(0);
  await expect(page.locator("#pdfo-main")).toBeFocused();
});

test("a message waits while the keyboard is on it, even when the pointer leaves", async ({
  page,
}) => {
  await start(page);
  await openFixture(page, "generated/contract-libreoffice.pdf");
  await pickJob(page, "Pages");
  await page
    .getByRole("button", { name: /Rotate.*right/i })
    .first()
    .click();
  const close = page.getByRole("button", { name: "Close message" });
  await close.focus();
  await close.hover();
  await page.mouse.move(5, 400);
  // Longer than "Rotated 1 page." is shown for (toastTime.ts).
  await page.waitForTimeout(6500);
  await expect(close).toBeFocused();
});

for (const size of [
  { width: 1280, height: 400 },
  { width: 390, height: 780 },
]) {
  test(`a message leaves the Signatures button clear at ${size.width}x${size.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await start(page);
    await openFixture(page, "generated/signed.pdf");
    const toast = page.locator(".pdfo-toast");
    await expect(toast).toBeVisible();
    const button = page.getByRole("button", { name: "Signatures", exact: true });
    await expect(button).toBeVisible();
    await page.waitForTimeout(500);
    const [a, b] = [await toast.boundingBox(), await button.boundingBox()];
    if (!a || !b) {
      throw new Error("Not on screen");
    }
    const apart =
      a.x >= b.x + b.width ||
      b.x >= a.x + a.width ||
      a.y >= b.y + b.height ||
      b.y >= a.y + a.height;
    expect(apart, JSON.stringify({ toast: a, button: b })).toBe(true);

    // Still in view when the page is scrolled.
    await page.evaluate(() => window.scrollTo(0, 250));
    await expect(toast).toBeInViewport({ ratio: 1 });
  });
}
