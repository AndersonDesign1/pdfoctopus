// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The stylesheet that puts one page picture on each sheet of paper. Browsers disagree on how
// much of that a page may decide, so there are two layouts:
//
// - "named" (Chromium, WebView2, Firefox): each page asks for paper of its own size and
//   direction with a named @page. On paper of another size, the browser turns the sheet and
//   shrinks the page to fit by itself.
// - "fit" (WebKit: Safari, the Linux app): WebKit ignores the paper size a page asks for, and
//   prints everything on the paper chosen in the print window. So the page is centred on that
//   paper at its true size, shrunk if it's bigger, and turned if it lies the other way.

import type { PageSize } from "@pdfoctopus/core";

export type PrintLayout = "named" | "fit";

/** The layout for a browser, from its user agent. All WebKit browsers lack Chromium's "Chrome/". */
export function layoutFor(userAgent: string): PrintLayout {
  return /AppleWebKit\//.test(userAgent) && !/Chrome\//.test(userAgent) ? "fit" : "named";
}

const COMMON = `
html, body { margin: 0; padding: 0; background: #fff }
.sheet { break-after: page; break-inside: avoid; overflow: hidden }
.sheet:last-child { break-after: auto }
img { display: block }`;

const FIT = `
@page { margin: 0 }
html, body { height: 100% }
.sheet { position: relative; width: 100%; height: 100%; container-type: size }
img {
  position: absolute; top: 50%; left: 50%; object-fit: contain;
  transform: translate(-50%, -50%);
  max-width: 100cqw; max-height: 100cqh;
}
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
  return { css: [COMMON, layout === "fit" ? FIT : "", ...rules].join("\n"), classes };
}
