// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Hostile page trees, page boxes, deep nesting, and drawings that draw themselves.

import type { CraftedCase } from "./craftedParts";
import { CATALOG, nested, PAGE, page } from "./craftedParts";
import type { RawObject } from "./rawPdf";
import { rawPdf, stream } from "./rawPdf";

/** A page tree where every node lists the next node twice: 2^depth pages from a tiny file. */
export function sharedPageTree(depth: number): Uint8Array {
  const objects: RawObject[] = [CATALOG];
  // Object 2 is the root; objects 2..depth+1 are tree nodes, the last one points at the page.
  for (let level = 0; level < depth; level++) {
    const num = level + 2;
    const kid = num + 1;
    objects.push(`<</Type /Pages /Kids [${kid} 0 R ${kid} 0 R] /Count ${2 ** (depth - level)}>>`);
  }
  const pageNum = depth + 2;
  objects.push(`<</Type /Page /Parent ${pageNum - 1} 0 R /MediaBox [0 0 100 100]>>`);
  return rawPdf(objects);
}

/** A page drawing a chain of `depth` forms (or tiling patterns), each drawing the next. */
function nestedDrawings(kind: "form" | "pattern", depth: number): Uint8Array {
  const use = (n: number) =>
    kind === "form"
      ? { res: `/XObject <</X ${n} 0 R>>`, draw: "/X Do" }
      : { res: `/Pattern <</P ${n} 0 R>>`, draw: "/Pattern cs /P scn 0 0 10 10 re f" };
  const objects: RawObject[] = [
    CATALOG,
    "<</Type /Pages /Kids [3 0 R] /Count 1>>",
    `<<${PAGE} /Contents 4 0 R /Resources <<${use(5).res}>>>>`,
    stream("", use(5).draw),
  ];
  for (let i = 0; i < depth; i++) {
    const last = i === depth - 1;
    const res = last ? "" : `/Resources <<${use(6 + i).res}>>`;
    const draw = last ? "0 0 10 10 re f" : use(6 + i).draw;
    objects.push(
      kind === "form"
        ? stream(`/Type /XObject /Subtype /Form /BBox [0 0 10 10] ${res}`, draw)
        : stream(
            `/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10 ${res}`,
            draw,
          ),
    );
  }
  return rawPdf(objects);
}

/** The page tree, page boxes, deep nesting and recursive drawing. */
export function pageCases(): CraftedCase[] {
  return [
    // ---- The page tree
    [
      "page-tree-contains-itself",
      () => rawPdf([CATALOG, "<</Type /Pages /Kids [2 0 R 3 0 R] /Count 2>>", `<<${PAGE}>>`]),
    ],
    [
      "page-tree-loop-two-nodes",
      () =>
        rawPdf([
          CATALOG,
          "<</Type /Pages /Kids [3 0 R] /Count 1>>",
          "<</Type /Pages /Parent 2 0 R /Kids [2 0 R 4 0 R] /Count 1>>",
          "<</Type /Page /Parent 3 0 R /MediaBox [0 0 612 792]>>",
        ]),
    ],
    [
      "page-parent-is-itself",
      () =>
        rawPdf([
          CATALOG,
          "<</Type /Pages /Kids [3 0 R] /Count 1>>",
          "<</Type /Page /Parent 3 0 R>>",
        ]),
    ],
    [
      "page-parent-cycle-inherits",
      () =>
        rawPdf([
          CATALOG,
          "<</Type /Pages /Kids [3 0 R] /Count 1 /Parent 4 0 R>>",
          "<</Type /Page /Parent 2 0 R>>",
          "<</Type /Pages /Kids [2 0 R] /Count 1 /Parent 2 0 R>>",
        ]),
    ],
    [
      "page-tree-count-huge",
      () => rawPdf([CATALOG, "<</Type /Pages /Kids [3 0 R] /Count 2147483647>>", `<<${PAGE}>>`]),
    ],
    [
      "page-tree-count-negative",
      () => rawPdf([CATALOG, "<</Type /Pages /Kids [3 0 R] /Count -5>>", `<<${PAGE}>>`]),
    ],
    [
      "page-tree-count-wrong-type",
      () => rawPdf([CATALOG, "<</Type /Pages /Kids [3 0 R] /Count (lots)>>", `<<${PAGE}>>`]),
    ],
    [
      "page-tree-kids-not-array",
      () => rawPdf([CATALOG, "<</Type /Pages /Kids 3 0 R /Count 1>>", `<<${PAGE}>>`]),
    ],
    ["page-tree-kid-missing", () => rawPdf([CATALOG, "<</Type /Pages /Kids [9 0 R] /Count 1>>"])],
    ["page-tree-shared-kids", () => sharedPageTree(22)],
    [
      "page-tree-deep",
      () => {
        const depth = 400;
        const objects: RawObject[] = [CATALOG];
        for (let i = 0; i < depth; i++) {
          objects.push(`<</Type /Pages /Kids [${i + 3} 0 R] /Count 1>>`);
        }
        objects.push(`<</Type /Page /Parent ${depth + 1} 0 R /MediaBox [0 0 99 99]>>`);
        return rawPdf(objects);
      },
    ],
    ["no-pages-at-all", () => rawPdf(["<</Type /Catalog>>"])],
    ["root-not-a-dictionary", () => rawPdf(["[1 2 3]"])],
    [
      // Found by the fuzzer: inserting a page into this tree made MuPDF loop for ever.
      "page-tree-unreadable-page-parent-loop",
      () => {
        const bytes = rawPdf([
          CATALOG,
          "<</Type /Pages /Kids [3 0 R] /Count 1 /Parent 4 0 R>>",
          "<</Type /Page /Parent 2 0 R>>",
          "<</Type /Pages /Kids [2 0 R] /Count 1 /Parent 2 0 R>>",
        ]);
        const text = new TextDecoder("latin1").decode(bytes).replace("3 0 obj", "3  obj");
        return Uint8Array.from(text, (c) => c.charCodeAt(0));
      },
    ],
    // Found by the fuzzer: these overflowed MuPDF's stack (see nesting.ts, drawingDepth.ts).
    ["objects-nested-200-arrays", () => page("BT ET", `/Junk ${nested("[", "]", 200)}`)],
    ["objects-nested-200-dicts", () => page("BT ET", `/Junk ${nested("<</A ", ">>", 200)}`)],
    ["forms-nested-40", () => nestedDrawings("form", 40)],
    ["patterns-nested-40", () => nestedDrawings("pattern", 40)],

    // ---- Page boxes, rotation and size
    [
      "mediabox-huge",
      () =>
        rawPdf([
          CATALOG,
          "<</Type /Pages /Kids [3 0 R] /Count 1>>",
          "<</Type /Page /Parent 2 0 R /MediaBox [0 0 1e30 1e30]>>",
        ]),
    ],
    [
      "mediabox-huge-int",
      () =>
        rawPdf([
          CATALOG,
          "<</Type /Pages /Kids [3 0 R] /Count 1>>",
          "<</Type /Page /Parent 2 0 R /MediaBox [-2147483648 -2147483648 2147483647 2147483647]>>",
        ]),
    ],
    [
      "mediabox-empty",
      () =>
        rawPdf([
          CATALOG,
          "<</Type /Pages /Kids [3 0 R] /Count 1>>",
          "<</Type /Page /Parent 2 0 R /MediaBox [0 0 0 0]>>",
        ]),
    ],
    [
      "mediabox-inverted",
      () =>
        rawPdf([
          CATALOG,
          "<</Type /Pages /Kids [3 0 R] /Count 1>>",
          "<</Type /Page /Parent 2 0 R /MediaBox [612 792 0 0] /CropBox [900 900 -5 3]>>",
        ]),
    ],
    [
      "mediabox-wrong-types",
      () =>
        rawPdf([
          CATALOG,
          "<</Type /Pages /Kids [3 0 R] /Count 1>>",
          "<</Type /Page /Parent 2 0 R /MediaBox [(a) /b null [1]]>>",
        ]),
    ],
    [
      "mediabox-short",
      () =>
        rawPdf([
          CATALOG,
          "<</Type /Pages /Kids [3 0 R] /Count 1>>",
          "<</Type /Page /Parent 2 0 R /MediaBox [0 0]>>",
        ]),
    ],
    ["rotate-odd", () => page("0 0 m 100 100 l S", "/Rotate 45")],
    ["rotate-huge", () => page("0 0 m 100 100 l S", "/Rotate 2147483647")],
    ["userunit-huge", () => page("0 0 m 100 100 l S", "/UserUnit 1e9")],

    // ---- Deep nesting
    ["content-deep-arrays", () => page(`${nested("[", "]", 50_000)} pop`)],
    ["content-deep-dicts", () => page(`${nested("<</A ", ">>", 20_000)} pop`)],
    ["content-deep-q", () => page(`${"q ".repeat(100_000)}0 0 m 10 10 l S`)],
    ["content-unbalanced-Q", () => page(`${"Q ".repeat(10_000)}BT ET`)],
    ["object-deep-array", () => page("", `/Junk ${nested("[", "]", 100_000)}`)],
    ["object-deep-dict", () => page("", `/Junk ${nested("<</K ", ">>", 50_000)}`)],
    ["content-many-operands", () => page(`${"1 ".repeat(200_000)}m`)],
    ["content-huge-string", () => page(`BT /F1 12 Tf 10 10 Td (${"A".repeat(100_000)}) Tj ET`)],

    // ---- Recursive drawing
    [
      "form-xobject-draws-itself",
      () =>
        rawPdf([
          CATALOG,
          "<</Type /Pages /Kids [3 0 R] /Count 1>>",
          `<<${PAGE} /Contents 4 0 R /Resources <</XObject <</X0 5 0 R>>>>>>`,
          stream("", "/X0 Do"),
          stream(
            "/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Resources <</XObject <</X0 5 0 R>>>>",
            "q 0.5 0 0 0.5 0 0 cm /X0 Do Q",
          ),
        ]),
    ],
    [
      "pattern-uses-itself",
      () =>
        rawPdf([
          CATALOG,
          "<</Type /Pages /Kids [3 0 R] /Count 1>>",
          `<<${PAGE} /Contents 4 0 R /Resources <</Pattern <</P0 5 0 R>>>>>>`,
          stream("", "/Pattern cs /P0 scn 0 0 612 792 re f"),
          stream(
            "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10 /Resources <</Pattern <</P0 5 0 R>>>>",
            "/Pattern cs /P0 scn 0 0 10 10 re f",
          ),
        ]),
    ],
    [
      "pattern-step-tiny",
      () =>
        rawPdf([
          CATALOG,
          "<</Type /Pages /Kids [3 0 R] /Count 1>>",
          `<<${PAGE} /Contents 4 0 R /Resources <</Pattern <</P0 5 0 R>>>>>>`,
          stream("", "/Pattern cs /P0 scn 0 0 612 792 re f"),
          stream(
            "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 1e-9 1e-9] /XStep 1e-9 /YStep 1e-9",
            "0 0 1 1 re f",
          ),
        ]),
    ],
    [
      "type3-glyph-draws-itself",
      () =>
        rawPdf([
          CATALOG,
          "<</Type /Pages /Kids [3 0 R] /Count 1>>",
          `<<${PAGE} /Contents 4 0 R /Resources <</Font <</T3 5 0 R>>>>>>`,
          stream("", "BT /T3 12 Tf 10 10 Td (a) Tj ET"),
          "<</Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs <</a 6 0 R>> /Encoding <</Differences [97 /a]>> /FirstChar 97 /LastChar 97 /Widths [1000] /Resources <</Font <</T3 5 0 R>>>>>>",
          stream("", "1000 0 d0 BT /T3 1 Tf (a) Tj ET"),
        ]),
    ],
    [
      "smask-is-itself",
      () =>
        rawPdf([
          CATALOG,
          "<</Type /Pages /Kids [3 0 R] /Count 1>>",
          `<<${PAGE} /Contents 4 0 R /Resources <</XObject <</Im0 5 0 R>>>>>>`,
          stream("", "q 100 0 0 100 0 0 cm /Im0 Do Q"),
          stream(
            "/Type /XObject /Subtype /Image /Width 2 /Height 2 /BitsPerComponent 8 /ColorSpace /DeviceGray /SMask 5 0 R",
            "\x00\xff\x00\xff",
          ),
        ]),
    ],
  ];
}
