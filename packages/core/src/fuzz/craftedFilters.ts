// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Streams with hostile filters and predictors.

import type { CraftedCase } from "./craftedParts";
import { CATALOG, PAGE, page } from "./craftedParts";
import { onePage, rawPdf, stream } from "./rawPdf";

export function filterCases(): CraftedCase[] {
  const content = (dict: string, data: string) =>
    rawPdf([
      CATALOG,
      "<</Type /Pages /Kids [3 0 R] /Count 1>>",
      `<<${PAGE} /Contents 4 0 R /Resources <</Font <</F1 5 0 R>>>>>>`,
      stream(dict, data),
      "<</Type /Font /Subtype /Type1 /BaseFont /Helvetica>>",
    ]);
  return [
    [
      "filter-flate-garbage",
      () => content("/Filter /FlateDecode", "x\x9c\xff\xff\xff\xff garbage"),
    ],
    ["filter-unknown", () => content("/Filter /NoSuchDecode", "BT ET")],
    ["filter-not-a-name", () => content("/Filter [1 (x) <<>>]", "BT ET")],
    [
      "filter-chain-long",
      () => content(`/Filter [${"/ASCIIHexDecode ".repeat(5000)}]`, "4254204554>"),
    ],
    [
      "filter-predictor-bad",
      () =>
        content(
          "/Filter /FlateDecode /DecodeParms <</Predictor 15 /Columns 2147483647 /Colors 2147483647 /BitsPerComponent 3>>",
          "x\x9c\x03\x00\x00\x00\x00\x01",
        ),
    ],
    [
      "filter-predictor-zero-columns",
      () =>
        content(
          "/Filter /FlateDecode /DecodeParms <</Predictor 12 /Columns 0 /Colors 0>>",
          "x\x9c\x03\x00\x00\x00\x00\x01",
        ),
    ],
    [
      "filter-tiff-predictor-bad",
      () =>
        content(
          "/Filter /LZWDecode /DecodeParms <</Predictor 2 /Columns -1 /BitsPerComponent 16 /EarlyChange 7>>",
          "\x80\x0b\x60\x50\x22\x0c\x0c\x85\x01",
        ),
    ],
    ["filter-lzw-garbage", () => content("/Filter /LZWDecode", "\xff".repeat(4000))],
    ["filter-runlength-garbage", () => content("/Filter /RunLengthDecode", "\x81A\x7fB\x80")],
    ["filter-ascii85-garbage", () => content("/Filter /ASCII85Decode", "zzzz!!!!~~~~uuuuuu<~")],
    ["filter-asciihex-odd", () => content("/Filter /ASCIIHexDecode", "4254204554 4")],
    [
      "filter-crypt-without-encryption",
      () => content("/Filter /Crypt /DecodeParms <</Name /StdCF>>", "BT ET"),
    ],
    [
      "filter-decodeparms-mismatch",
      () =>
        content(
          "/Filter [/ASCIIHexDecode /FlateDecode] /DecodeParms [null null null <</Predictor 2>>]",
          "00>",
        ),
    ],
    [
      "stream-length-huge",
      () => {
        const text = new TextDecoder("latin1").decode(page("BT /F1 12 Tf (x) Tj ET"));
        return Uint8Array.from(text.replace(/\/Length \d+/, "/Length 2147483647"), (c) =>
          c.charCodeAt(0),
        );
      },
    ],
    [
      "stream-length-negative",
      () => {
        const text = new TextDecoder("latin1").decode(page("BT /F1 12 Tf (x) Tj ET"));
        return Uint8Array.from(text.replace(/\/Length \d+/, "/Length -100"), (c) =>
          c.charCodeAt(0),
        );
      },
    ],
    [
      "stream-length-is-reference-loop",
      () => {
        const text = new TextDecoder("latin1").decode(page("BT ET", "", ["6 0 R"]));
        return Uint8Array.from(text.replace(/\/Length \d+/, "/Length 6 0 R"), (c) =>
          c.charCodeAt(0),
        );
      },
    ],
    [
      "stream-no-endstream",
      () => {
        const text = new TextDecoder("latin1").decode(page("BT ET"));
        return Uint8Array.from(text.replace("endstream", "endstreem"), (c) => c.charCodeAt(0));
      },
    ],
    [
      "contents-array-loop",
      () => {
        const objects = onePage("BT ET");
        objects[2] = `<<${PAGE} /Contents [4 0 R 6 0 R 6 0 R] >>`;
        return rawPdf([...objects, "[6 0 R 4 0 R]"]);
      },
    ],
  ];
}
