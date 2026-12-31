// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Hostile fonts.

import type { CraftedCase } from "./craftedParts";
import { CATALOG, PAGE } from "./craftedParts";
import type { RawObject } from "./rawPdf";
import { rawPdf, stream } from "./rawPdf";

/** A page writing "Hi" with font 5 (given as its dictionary) and extra objects from 6. */
function fontPage(font: string, extra: RawObject[] = [], text = "<00480069> Tj") {
  return rawPdf([
    CATALOG,
    "<</Type /Pages /Kids [3 0 R] /Count 1>>",
    `<<${PAGE} /Contents 4 0 R /Resources <</Font <</F1 5 0 R>>>>>>`,
    stream("", `BT /F1 24 Tf 72 700 Td ${text} ET`),
    font,
    ...extra,
  ]);
}

export function fontCases(): CraftedCase[] {
  const tt =
    "\x00\x01\x00\x00\x00\x05\x00\x80\x00\x02\x00\x01glyf\x00\x00\x00\x00\x00\x00\x00\x40\xff\xff\xff\xffhead\x00\x00\x00\x00\x7f\xff\xff\xff\x00\x00\x00\x10";
  return [
    [
      "font-truetype-garbage",
      () =>
        fontPage(
          "<</Type /Font /Subtype /TrueType /BaseFont /Junk /FirstChar 0 /LastChar 255 /Widths [] /FontDescriptor 6 0 R>>",
          [
            "<</Type /FontDescriptor /FontName /Junk /Flags 32 /FontBBox [0 0 1 1] /FontFile2 7 0 R>>",
            stream("", tt),
          ],
          "(Hi) Tj",
        ),
    ],
    [
      "font-cff-garbage",
      () =>
        fontPage(
          "<</Type /Font /Subtype /Type1 /BaseFont /Junk /FontDescriptor 6 0 R>>",
          [
            "<</Type /FontDescriptor /FontName /Junk /Flags 32 /FontFile3 7 0 R>>",
            stream("/Subtype /Type1C", "\x01\x00\x04\x04\xff\xff\xff\xff\x00"),
          ],
          "(Hi) Tj",
        ),
    ],
    [
      "font-type1-garbage",
      () =>
        fontPage(
          "<</Type /Font /Subtype /Type1 /BaseFont /Junk /FontDescriptor 6 0 R>>",
          [
            "<</Type /FontDescriptor /FontName /Junk /Flags 32 /FontFile 7 0 R>>",
            stream(
              "/Length1 999999 /Length2 -5 /Length3 0",
              "%!PS-AdobeFont-1.0 eexec \x00\x01\x02",
            ),
          ],
          "(Hi) Tj",
        ),
    ],
    [
      "font-widths-huge-firstchar",
      () =>
        fontPage(
          "<</Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 2147483640 /LastChar 2147483647 /Widths [1 2 3]>>",
          [],
          "(Hi) Tj",
        ),
    ],
    [
      "font-widths-negative",
      () =>
        fontPage(
          "<</Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 255 /LastChar 0 /Widths [-1e30 1e30 (x)]>>",
          [],
          "(Hi) Tj",
        ),
    ],
    [
      "font-descendants-loop",
      () =>
        fontPage(
          "<</Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Identity-H /DescendantFonts [5 0 R]>>",
        ),
    ],
    [
      "font-descendants-missing",
      () =>
        fontPage(
          "<</Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Identity-H /DescendantFonts []>>",
        ),
    ],
    [
      "font-cid-w-garbage",
      () =>
        fontPage(
          "<</Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R>>",
          [
            "<</Type /Font /Subtype /CIDFontType2 /BaseFont /X /CIDSystemInfo <</Registry (Adobe) /Ordering (Identity) /Supplement 0>> /W [0 [1 2] 5 2147483647 9 (x) [3] -1 -9 4] /DW -5>>",
            stream(
              "",
              "/CIDInit /ProcSet findresource begin 1 begincmap 1 beginbfrange <0000> <FFFF> <0041> endbfrange endcmap",
            ),
          ],
        ),
    ],
    [
      "font-tounicode-usecmap-loop",
      () =>
        fontPage(
          "<</Type /Font /Subtype /Type0 /BaseFont /X /Encoding 6 0 R /DescendantFonts [7 0 R] /ToUnicode 6 0 R>>",
          [
            stream(
              "/Type /CMap /CMapName /Loop /UseCMap 6 0 R",
              "/Loop usecmap 1 begincidrange <00> <ff> 0 endcidrange",
            ),
            "<</Type /Font /Subtype /CIDFontType0 /BaseFont /X /CIDSystemInfo <</Registry (A) /Ordering (B) /Supplement 0>>>>",
          ],
        ),
    ],
    [
      "font-tounicode-huge-range",
      () =>
        fontPage(
          "<</Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 6 0 R>>",
          [
            stream(
              "",
              "1 begincodespacerange <00000000> <FFFFFFFF> endcodespacerange 1 beginbfrange <00000000> <FFFFFFFF> [<0041>] endbfrange 1 beginbfchar <0041> <D800DC00D800DC00D800DC00D800DC00D800DC00> endbfchar",
            ),
          ],
          "(AA) Tj",
        ),
    ],
    [
      "font-encoding-differences-garbage",
      () =>
        fontPage(
          "<</Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding <</BaseEncoding /Nope /Differences [2147483647 /a -5 /b (c) 3 [/d]]>>>>",
          [],
          "(Hi) Tj",
        ),
    ],
    ["font-not-a-dictionary", () => fontPage("[/Font (no)]", [], "(Hi) Tj")],
    [
      "font-type3-no-charprocs",
      () =>
        fontPage(
          "<</Type /Font /Subtype /Type3 /FontMatrix [0 0 0 0 0 0] /FontBBox [0 0 0 0] /Encoding <</Differences [0 /a]>> /FirstChar 0 /LastChar 255 /Widths [1]>>",
          [],
          "(Hi) Tj",
        ),
    ],
  ];
}
