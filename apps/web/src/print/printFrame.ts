// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The hidden frame that is printed: a page of its own with one picture per sheet, so the app's
// look, scrolling and dialogs have no part in it. A PDF can't be handed to the browser instead:
// the Linux app's web view can't show one.

import type { PageSize, PrintPage } from "@pdfoctopus/core";
import type { PrintLayout } from "./printLayout";
import { sheetStyles } from "./printLayout";

/** Marks a frame kept after its print, so the next print can clear it away. */
const DONE = "data-pdfo-printed";
const DISCARD = "pdfo-discard";

/** How long WebKit may still be reading the pages after it says the print window has closed. */
const KEEP_MS = 5 * 60_000;

export class PrintFrame {
  private readonly urls: string[] = [];
  private readonly sizes: PageSize[] = [];
  /** The app's own title, while the print has its place. */
  private appTitle: string | undefined;

  private constructor(
    private readonly frame: HTMLIFrameElement,
    private readonly view: Window,
    private readonly layout: PrintLayout,
  ) {}

  /** Add an empty frame to the page. `title` is what the print is called (the file's name). */
  static async open(title: string, layout: PrintLayout): Promise<PrintFrame> {
    for (const old of document.querySelectorAll(`iframe[${DONE}]`)) {
      old.dispatchEvent(new Event(DISCARD));
    }
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.title = "Pages to print";
    // Out of sight, but drawn: a frame with `display: none` prints nothing.
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
    // srcdoc, not about:blank, which Firefox swaps for another document after it's added.
    frame.srcdoc = '<!doctype html><html lang="en"><head></head><body></body></html>';
    const loaded = new Promise((resolve) => {
      frame.onload = resolve;
    });
    document.body.append(frame);
    await loaded;
    const view = frame.contentWindow;
    if (!view) {
      frame.remove();
      throw new Error("The pages couldn't be made ready to print");
    }
    view.document.title = title;
    const made = new PrintFrame(frame, view, layout);
    frame.addEventListener(DISCARD, () => made.discard());
    return made;
  }

  /** Add a page, and wait until its picture has loaded. */
  async add({ bytes, mime, width, height }: PrintPage): Promise<void> {
    const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }));
    this.urls.push(url);
    this.sizes.push({ width, height });
    const doc = this.view.document;
    const sheet = doc.createElement("div");
    const image = doc.createElement("img");
    image.alt = "";
    sheet.append(image);
    doc.body.append(sheet);
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("A page couldn't be made ready to print"));
      image.src = url;
    });
  }

  /**
   * Open the print window. Resolves once it has closed, or at once in a browser that doesn't
   * wait for it; to false if nothing says it opened. The frame goes when it's no longer needed.
   */
  async print(): Promise<boolean> {
    const doc = this.view.document;
    const { css, classes } = sheetStyles(this.sizes, this.layout);
    const style = doc.createElement("style");
    style.textContent = css;
    doc.head.append(style);
    for (const [i, sheet] of [...doc.body.children].entries()) {
      sheet.className = classes[i] ?? "";
    }
    if (typeof this.view.print !== "function") {
      this.discard();
      return false;
    }
    this.frame.setAttribute(DONE, "");
    // WebKit tells the app's window about a frame's print, others only the frame.
    const views = [this.view, window];
    let opened = false;
    const listening = new AbortController();
    const { signal } = listening;
    const closed = new Promise<void>((resolve) => {
      for (const view of views) {
        view.addEventListener("beforeprint", () => (opened = true), { signal });
        view.addEventListener("afterprint", () => resolve(), { signal });
      }
    });
    // Chromium and WebView2 name the print after the window's title, not the frame's.
    this.appTitle = document.title;
    document.title = doc.title;
    try {
      this.view.print();
    } catch (err) {
      listening.abort();
      this.discard();
      throw err;
    }
    await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 1000))]);
    if (!opened) {
      // Nothing may ever say that it closed.
      this.restoreTitle();
    }
    if (this.layout === "fit" || !opened) {
      setTimeout(() => this.discard(), KEEP_MS);
    } else {
      void closed.then(() => setTimeout(() => this.discard(), 1000));
    }
    void closed.then(() => {
      listening.abort();
      this.restoreTitle();
    });
    return opened;
  }

  private restoreTitle(): void {
    if (this.appTitle !== undefined) {
      document.title = this.appTitle;
      this.appTitle = undefined;
    }
  }

  /** Remove the frame and give back the memory its pictures take. */
  discard(): void {
    this.restoreTitle();
    this.frame.remove();
    for (const url of this.urls.splice(0)) {
      URL.revokeObjectURL(url);
    }
  }
}
