// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The three handwriting fonts for typed signatures (sign/stampImage.ts), Latin and Latin
// Extended, as .woff2 only: every browser the app supports reads it, so the older .woff copies
// a stylesheet import would also build (and the service worker and desktop app would carry)
// are left out. Registered with the FontFace API, so, as with @font-face, the page loads a file
// only the first time a signature is typed in that font. The service worker still saves all
// six with the rest of the app (about 210 KB), so typed signatures work offline.

import caveatLatin from "@fontsource/caveat/files/caveat-latin-400-normal.woff2?url";
import caveatLatinExt from "@fontsource/caveat/files/caveat-latin-ext-400-normal.woff2?url";
import dancingLatin from "@fontsource/dancing-script/files/dancing-script-latin-400-normal.woff2?url";
import dancingLatinExt from "@fontsource/dancing-script/files/dancing-script-latin-ext-400-normal.woff2?url";
import vibesLatin from "@fontsource/great-vibes/files/great-vibes-latin-400-normal.woff2?url";
import vibesLatinExt from "@fontsource/great-vibes/files/great-vibes-latin-ext-400-normal.woff2?url";
import { LATIN } from "../ui/fonts";

/** The characters of Latin Extended the second file of each font covers. */
const LATIN_EXT =
  "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, " +
  "U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, " +
  "U+2C60-2C7F, U+A720-A7FF";

const FILES = [
  ["Dancing Script", dancingLatin, dancingLatinExt],
  ["Great Vibes", vibesLatin, vibesLatinExt],
  ["Caveat", caveatLatin, caveatLatinExt],
] as const;

let registered = false;

/** Makes the fonts known to the page (once). Nothing is downloaded until one is used. */
export function registerSignatureFonts(): void {
  if (registered || typeof FontFace === "undefined" || typeof document === "undefined") {
    return;
  }
  if (!document.fonts) {
    return;
  }
  registered = true;
  for (const [family, latin, latinExt] of FILES) {
    for (const [url, unicodeRange] of [
      [latin, LATIN],
      [latinExt, LATIN_EXT],
    ] as const) {
      document.fonts.add(
        new FontFace(family, `url(${url}) format("woff2")`, {
          weight: "400",
          style: "normal",
          display: "swap",
          unicodeRange,
        }),
      );
    }
  }
}
