// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Links to web pages in the desktop app. The webview can't open a new window for a link with
// target="_blank" (the footer's Source code, Help and Privacy links), so a click on one would
// do nothing. In the desktop app, clicks on links that leave the app are opened in the
// default browser instead, through Tauri's opener plugin. Its permission
// (capabilities/default.json) allows only the project's own GitHub pages, so nothing else can
// be opened this way. In a browser nothing changes: links work as they always do.

import { isTauri } from "@tauri-apps/api/core";

/** The part of a click that matters here, so tests can pass a plain object. */
export interface LinkClick {
  defaultPrevented: boolean;
  button: number;
  /** Where the click landed: an element (anything with `closest`), or anything else. */
  target: unknown;
  preventDefault(): void;
}

/** The part of a link element that matters here. */
interface LinkElement {
  href: string;
}

/**
 * The address to open in the browser for a link, or null if the click should be left alone:
 * only http and https links to another origin than the app's own.
 */
export function externalUrl(href: string, appOrigin: string): string | null {
  let url: URL;
  try {
    url = new URL(href, appOrigin);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return null;
  }
  if (url.origin === appOrigin) {
    return null;
  }
  return url.href;
}

/** The link a click landed in, if any: the target itself or the nearest `a[href]` around it. */
function linkOf(target: unknown): LinkElement | null {
  const element = target as { closest?: (selector: string) => unknown } | null;
  if (!element || typeof element.closest !== "function") {
    return null;
  }
  const link = element.closest("a[href]") as LinkElement | null;
  return link && typeof link.href === "string" ? link : null;
}

/**
 * A click handler that sends left clicks on external links to `open` instead of the webview.
 * Failures (an address the permission doesn't allow, say) are logged, never thrown.
 */
export function externalLinkHandler(
  open: (url: string) => Promise<void>,
  appOrigin: string,
): (event: LinkClick) => void {
  return (event) => {
    if (event.defaultPrevented || event.button !== 0) {
      return;
    }
    const link = linkOf(event.target);
    const url = link && externalUrl(link.href, appOrigin);
    if (!url) {
      return;
    }
    event.preventDefault();
    open(url).catch((err) => {
      console.warn("Couldn't open the link in the browser:", url, err);
    });
  };
}

let installed = false;

/** In the desktop app, open external links in the default browser. Does nothing elsewhere. */
export function openExternalLinksInBrowser(): void {
  if (installed || !isTauri()) {
    return;
  }
  installed = true;
  const handler = externalLinkHandler(async (url) => {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  }, window.location.origin);
  document.addEventListener("click", handler);
}
