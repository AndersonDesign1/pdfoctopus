// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Hostile images.

import type { CraftedCase } from "./craftedParts";
import { CATALOG, PAGE, page } from "./craftedParts";
import type { RawObject } from "./rawPdf";
import { rawPdf, stream } from "./rawPdf";

/** Pages showing one image XObject (object 5) with the given dictionary and data. */
function imagePage(dict: string, data: string | Uint8Array, extra: RawObject[] = []) {
  return rawPdf([
    CATALOG,
    "<</Type /Pages /Kids [3 0 R] /Count 1>>",
    `<<${PAGE} /Contents 4 0 R /Resources <</XObject <</Im0 5 0 R>>>>>>`,
    stream("", "q 200 0 0 200 50 50 cm /Im0 Do Q"),
    stream(`/Type /XObject /Subtype /Image ${dict}`, data),
    ...extra,
  ]);
}

export function imageCases(): CraftedCase[] {
  return [
    [
      "image-huge-dimensions",
      () =>
        imagePage(
          "/Width 1000000000 /Height 1000000000 /BitsPerComponent 8 /ColorSpace /DeviceRGB",
          "\x00\x00\x00",
        ),
    ],
    [
      "image-negative-dimensions",
      () => imagePage("/Width -5 /Height 0 /BitsPerComponent 8 /ColorSpace /DeviceGray", "\x00"),
    ],
    [
      "image-overflowing-size",
      () =>
        imagePage(
          "/Width 65536 /Height 65536 /BitsPerComponent 16 /ColorSpace /DeviceCMYK",
          "\x00",
        ),
    ],
    [
      "image-bad-bpc",
      () =>
        imagePage(
          "/Width 4 /Height 4 /BitsPerComponent 3 /ColorSpace /DeviceRGB",
          "\x00".repeat(10),
        ),
    ],
    [
      "image-indexed-bad-lookup",
      () =>
        imagePage(
          "/Width 2 /Height 2 /BitsPerComponent 8 /ColorSpace [/Indexed /DeviceRGB 255 <00>]",
          "\xff\xfe\xfd\xfc",
        ),
    ],
    [
      "image-indexed-hival-huge",
      () =>
        imagePage(
          "/Width 2 /Height 2 /BitsPerComponent 8 /ColorSpace [/Indexed /DeviceRGB 2147483647 (abc)]",
          "\x01\x02\x03\x04",
        ),
    ],
    [
      "image-colorspace-loop",
      () =>
        imagePage("/Width 2 /Height 2 /BitsPerComponent 8 /ColorSpace 6 0 R", "\x00\x00\x00\x00", [
          "[/Indexed 6 0 R 1 <0000>]",
        ]),
    ],
    [
      "image-iccbased-garbage",
      () =>
        imagePage(
          "/Width 2 /Height 2 /BitsPerComponent 8 /ColorSpace [/ICCBased 6 0 R]",
          "\x00".repeat(12),
          [stream("/N 3", "garbage icc profile")],
        ),
    ],
    [
      "image-iccbased-n-huge",
      () =>
        imagePage(
          "/Width 2 /Height 2 /BitsPerComponent 8 /ColorSpace [/ICCBased 6 0 R]",
          "\x00".repeat(12),
          [stream("/N 2147483647", "x")],
        ),
    ],
    [
      "image-decode-wrong-length",
      () =>
        imagePage(
          "/Width 2 /Height 2 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Decode [1 0 5]",
          "\x00".repeat(12),
        ),
    ],
    [
      "image-jpeg-garbage",
      () =>
        imagePage(
          "/Width 64 /Height 64 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter /DCTDecode",
          "\xff\xd8\xff\xc0\x00\x11\x08\xff\xff\xff\xff\x03\x01\x22\x00\x02\x11\x01\x03\x11\x01\xff\xda",
        ),
    ],
    [
      "image-jpx-garbage",
      () =>
        imagePage(
          "/Width 64 /Height 64 /Filter /JPXDecode",
          "\x00\x00\x00\x0cjP  \r\n\x87\n\x00\x00\x00\x14ftypjp2 garbage",
        ),
    ],
    [
      "image-jbig2-garbage",
      () =>
        imagePage(
          "/Width 64 /Height 64 /BitsPerComponent 1 /ImageMask true /Filter /JBIG2Decode /DecodeParms <</JBIG2Globals 6 0 R>>",
          "\x00\x00\x00\x00\x30\x00\x01\x00\x00\x00\x13",
          [stream("", "\x97JB2\r\n\x1a\n")],
        ),
    ],
    [
      "image-ccitt-bad-params",
      () =>
        imagePage(
          "/Width 64 /Height 64 /BitsPerComponent 1 /ColorSpace /DeviceGray /Filter /CCITTFaxDecode /DecodeParms <</K -1 /Columns 1000000000 /Rows -1>>",
          "\xff\x00\xff",
        ),
    ],
    [
      "image-inline-huge",
      () =>
        page("q 100 0 0 100 0 0 cm BI /W 100000 /H 100000 /BPC 8 /CS /RGB ID \x00\x00\x00 EI Q"),
    ],
    ["image-inline-unterminated", () => page("BI /W 2 /H 2 /BPC 8 /CS /G ID \x00\x01")],
    [
      "image-mask-loop",
      () =>
        imagePage(
          "/Width 2 /Height 2 /BitsPerComponent 8 /ColorSpace /DeviceGray /Mask 5 0 R",
          "\x00\x00\x00\x00",
        ),
    ],
    [
      "image-png-alpha-wrong",
      () =>
        imagePage(
          "/Width 2 /Height 2 /BitsPerComponent 8 /ColorSpace /DeviceGray /SMask 6 0 R",
          "\x00\x00\x00\x00",
          [
            stream(
              "/Type /XObject /Subtype /Image /Width 9999 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray",
              "\x00",
            ),
          ],
        ),
    ],
  ];
}
