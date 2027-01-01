// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The stylesheet that puts one page picture on each sheet of paper. Browsers disagree on how
// much of that a page may decide, so there are three layouts:
//
// - "named" (Chromium, Firefox): each page asks for paper of its own size and
//   direction with a named @page. On paper of another size, the browser turns the sheet and
//   shrinks the page to fit by itself.
// - "paper" (the Windows app, which is WebView2): each page asks only for its direction, and is
//   centred on the paper chosen, at its true size or shrunk to fit. With a size of its own, a
//   page on other paper gets margins, and WebView2 prints the date, the app's name and its
//   address in them. In a browser those are the user's own setting, and saving as a PDF there
//   keeps each page's size, so browsers stay with "named".
// - "fit" (WebKit: Safari, the Linux app): WebKit ignores the paper size a page asks for, and
//   prints everything on the paper chosen in the print window. So the page is centred on that
//   paper at its true size, shrunk if it's bigger, and turned if it lies the other way.

import type { PageSize } from "@pdfoctopus/core";

export type PrintLayout = "named" | "paper" | "fit";

/**
 * The layout for a browser, from its user agent, or for the desktop app's web view. All WebKit
 * browsers lack Chromium's "Chrome/".
 */
export function layoutFor(userAgent: string, desktop = false): PrintLayout {
  if (/AppleWebKit\//.test(userAgent) && !/Chrome\//.test(userAgent)) {
    return "fit";
  }
  return desktop ? "paper" : "named";
}

const COMMON = `
html, body { margin: 0; padding: 0; background: #fff }
.sheet { break-after: page; break-inside: avoid; overflow: hidden }
.sheet:last-child { break-after: auto }
img { display: block }`;

/** Each page centred on the paper, shrunk if it's bigger. */
const ON_PAPER = `
html, body { height: 100% }
.sheet { position: relative; width: 100%; height: 100%; container-type: size }
img {
  position: absolute; top: 50%; left: 50%; object-fit: contain;
  transform: translate(-50%, -50%);
  max-width: 100cqw; max-height: 100cqh;
}`;

const PAPER = `
@page tall { size: portrait; margin: 0 }
@page wide { size: landscape; margin: 0 }
.tall { page: tall }
.wide { page: wide }${ON_PAPER}`;

const FIT = `
@page { margin: 0 }${ON_PAPER}
@container (orientation: portrait) {
  .wide img { transform: translate(-50%, -50%) rotate(-90deg); max-width: 100cqh; max-height: 100cqw }
}
@container (orientation: landscape) {
  .tall img { transform: translate(-50%, -50%) rotate(-90deg); max-width: 100cqh; max-height: 100cqw }
}`;

/**
 * WebKit lays a print out on 1.25 pixels for each point of paper (PrintContext's
 * `minimumShrinkFactor`) where CSS counts 1.333, so a length in points comes out this much longer
 * than it says. Measured with the Linux app's web view.
 */
const WEBKIT_POINT = 0.8 / 0.75;

const SHARED: Readonly<Record<PrintLayout, string>> = { named: "", paper: PAPER, fit: FIT };

const pt = (length: number) => `${Math.round(length * 100) / 100}pt`;

export interface SheetStyles {
  css: string;
  /** Each page's class names, in order. */
  classes: string[];
}

/** The stylesheet for pages of these sizes, and the classes each sheet needs. */
export function sheetStyles(sizes: readonly PageSize[], layout: PrintLayout): SheetStyles {
  const names = new Map<string, string>();
  const rules: string[] = [];
  const classes = sizes.map(({ width, height }) => {
    const unit = layout === "fit" ? WEBKIT_POINT : 1;
    const [w, h] = [pt(width / unit), pt(height / unit)];
    const key = `${w} ${h}`;
    let name = names.get(key);
    if (!name) {
      name = `size-${names.size}`;
      names.set(key, name);
      rules.push(
        layout === "named"
          ? `@page ${name} { size: ${w} ${h}; margin: 0 }\n` +
              `.${name} { page: ${name}; width: ${w}; height: ${h} }\n` +
              `.${name} img { width: 100%; height: 100% }`
          : `.${name} img { width: ${w}; height: ${h} }`,
      );
    }
    return `sheet ${width > height ? "wide" : "tall"} ${name}`;
  });
  return { css: [COMMON, SHARED[layout], ...rules].join("\n"), classes };
}
