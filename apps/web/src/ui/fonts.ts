// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The landing page's two typefaces, Inter for text and Outfit for headings, so the app looks
// like the site it's opened from. Only their Latin files, loaded with the FontFace API rather
// than a stylesheet: the stylesheet stays within its size budget, and the files are built
// into assets/, so the service worker keeps them for offline use like everything else.
// Until they arrive (or if they can't), the system font shows instead.

import interUrl from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url";
import outfitUrl from "@fontsource-variable/outfit/files/outfit-latin-wght-normal.woff2?url";

/** The Latin range both files cover, so other scripts go straight to the system font. */
export const LATIN =
  "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, " +
  "U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";

export function loadFonts(): void {
  if (typeof FontFace === "undefined" || !document.fonts) {
    return;
  }
  for (const [family, url] of [
    ["Inter", interUrl],
    ["Outfit", outfitUrl],
  ] as const) {
    const face = new FontFace(family, `url(${url}) format("woff2")`, {
      weight: "100 900",
      style: "normal",
      display: "swap",
      unicodeRange: LATIN,
    });
    document.fonts.add(face);
    // A failed download only means the system font stays: nothing to report.
    face.load().catch(() => {});
  }
}
