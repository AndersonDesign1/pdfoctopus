// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import type { LinkClick } from "./externalLinks";
import { externalLinkHandler, externalUrl } from "./externalLinks";

const APP = "http://tauri.localhost";
const GUIDE = "https://github.com/AndersonDesign1/pdfoctopus/blob/main/docs/user-guide.md";

describe("externalUrl", () => {
  it("gives web pages on other sites", () => {
    expect(externalUrl(GUIDE, APP)).toBe(GUIDE);
    expect(externalUrl("http://example.com/", APP)).toBe("http://example.com/");
  });

  it("leaves the app's own pages, anchors and other kinds of link alone", () => {
    expect(externalUrl(`${APP}/somewhere`, APP)).toBeNull();
    expect(externalUrl("#pdfo-main", APP)).toBeNull();
    expect(externalUrl("mailto:someone@example.com", APP)).toBeNull();
    expect(externalUrl("javascript:alert(1)", APP)).toBeNull();
    expect(externalUrl("file:///C:/Windows/notepad.exe", APP)).toBeNull();
    expect(externalUrl("http://[bad", APP)).toBeNull();
  });
});

/** A click on an element inside a link with `href`, or on something that isn't a link. */
function click(href: string | null, overrides: Partial<LinkClick> = {}) {
  const link = href === null ? null : { href };
  const target = { closest: (selector: string) => (selector === "a[href]" ? link : null) };
  const preventDefault = vi.fn();
  const event: LinkClick = { defaultPrevented: false, button: 0, target, preventDefault };
  return {
    event: { ...event, ...overrides },
    preventDefault,
  };
}

describe("externalLinkHandler", () => {
  it("opens an external link in the browser instead of the webview", () => {
    const open = vi.fn(async () => {});
    const { event, preventDefault } = click(GUIDE);
    externalLinkHandler(open, APP)(event);
    expect(open).toHaveBeenCalledWith(GUIDE);
    expect(preventDefault).toHaveBeenCalled();
  });

  it("leaves other clicks alone", () => {
    const open = vi.fn(async () => {});
    const handle = externalLinkHandler(open, APP);
    const cases = [
      click(null),
      click("#pdfo-document"),
      click(GUIDE, { button: 1 }),
      click(GUIDE, { defaultPrevented: true }),
      click(GUIDE, { target: null }),
    ];
    for (const { event, preventDefault } of cases) {
      handle(event);
      expect(preventDefault).not.toHaveBeenCalled();
    }
    expect(open).not.toHaveBeenCalled();
  });

  it("logs a link that couldn't be opened instead of throwing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failure = new Error("Not allowed to open url");
    const open = vi.fn(async () => {
      throw failure;
    });
    externalLinkHandler(open, APP)(click("https://example.com/").event);
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    expect(warn.mock.calls[0]).toContain(failure);
    warn.mockRestore();
  });
});
