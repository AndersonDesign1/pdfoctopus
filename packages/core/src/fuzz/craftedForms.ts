// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Hostile outlines, name trees, page labels, annotations and forms.

import { sharedPageTree } from "./craftedPages";
import type { CraftedCase } from "./craftedParts";
import { catalog, PAGE, page } from "./craftedParts";
import type { RawObject } from "./rawPdf";
import { onePage, rawPdf, stream } from "./rawPdf";

/** A page label tree in which each level lists the next level twice. */
function sharedLabelTree(depth: number): Uint8Array {
  const extra: RawObject[] = [];
  for (let level = 0; level < depth; level++) {
    const kid = 7 + level;
    extra.push(`<</Kids [${kid} 0 R ${kid} 0 R]>>`);
  }
  extra.push("<</Nums [0 <</S /r>>]>>");
  return catalog("/PageLabels 6 0 R", extra);
}

/** Outlines, names, labels, annotations and forms. */
export function outlineAndFormCases(): CraftedCase[] {
  return [
    // ---- Outlines, names, labels
    [
      "outline-next-is-itself",
      () =>
        catalog("/Outlines 6 0 R", [
          "<</Type /Outlines /First 7 0 R /Last 7 0 R /Count 1>>",
          "<</Title (Loop) /Parent 6 0 R /Next 7 0 R /Dest [3 0 R /Fit]>>",
        ]),
    ],
    [
      "outline-first-is-parent",
      () =>
        catalog("/Outlines 6 0 R", [
          "<</Type /Outlines /First 7 0 R /Count 1>>",
          "<</Title (Up) /Parent 6 0 R /First 6 0 R /Count 1 /Dest [3 0 R /Fit]>>",
        ]),
    ],
    [
      "outline-count-huge",
      () =>
        catalog("/Outlines 6 0 R", [
          "<</Type /Outlines /First 7 0 R /Count 2147483647>>",
          "<</Title (Big) /Parent 6 0 R /Count -2147483648 /Dest [3 0 R /Fit]>>",
        ]),
    ],
    [
      "outline-dest-loop",
      () =>
        catalog("/Outlines 6 0 R /Names <</Dests 8 0 R>>", [
          "<</Type /Outlines /First 7 0 R /Count 1>>",
          "<</Title (Named) /Parent 6 0 R /Dest (a)>>",
          "<</Kids [8 0 R] /Names [(a) (a)]>>",
        ]),
    ],
    [
      "name-tree-kids-loop",
      () =>
        catalog("/Names <</Dests 6 0 R /EmbeddedFiles 6 0 R /JavaScript 6 0 R>>", [
          "<</Kids [6 0 R 7 0 R]>>",
          "<</Kids [6 0 R] /Limits [(a) (z)]>>",
        ]),
    ],
    [
      "dests-loop",
      () =>
        catalog("/Dests 6 0 R /OpenAction 7 0 R", [
          "<</a 7 0 R>>",
          "<</S /GoTo /D /a /Next 7 0 R>>",
        ]),
    ],
    [
      "page-labels-loop",
      () =>
        catalog("/PageLabels 6 0 R", [
          "<</Kids [6 0 R 7 0 R]>>",
          "<</Kids [6 0 R] /Nums [0 <</S /D>>]>>",
        ]),
    ],
    ["page-labels-shared", () => sharedLabelTree(40)],
    ["page-labels-huge-start", () => catalog("/PageLabels <</Nums [0 <</S /A /St 1e15>>]>>")],
    [
      "page-labels-huge-prefix",
      () => {
        // A long prefix on every page of a big (shared) page tree.
        const bytes = sharedPageTree(14);
        const text = new TextDecoder("latin1").decode(bytes);
        const prefix = "P".repeat(200_000);
        const patched = text.replace(
          "<</Type /Catalog /Pages 2 0 R>>",
          `<</Type /Catalog /Pages 2 0 R /PageLabels <</Nums [0 <</S /D /P (${prefix})>>]>>>>`,
        );
        // Offsets moved: let MuPDF repair it.
        return Uint8Array.from(patched, (c) => c.charCodeAt(0));
      },
    ],
    [
      "page-labels-wrong-types",
      () => catalog("/PageLabels <</Nums [(a) 5 /b [1] -1 <</S /Q /St -9 /P 3>> 0 7]>>"),
    ],

    // ---- Annotations
    [
      "annots-contains-page",
      () =>
        page("", "/Annots [3 0 R 6 0 R]", [
          "<</Type /Annot /Subtype /Square /Rect [10 10 50 50] /P 3 0 R>>",
        ]),
    ],
    [
      "annot-popup-loop",
      () =>
        page("", "/Annots [6 0 R 7 0 R]", [
          "<</Type /Annot /Subtype /Text /Rect [10 10 30 30] /Popup 7 0 R /IRT 6 0 R /Contents (hi)>>",
          "<</Type /Annot /Subtype /Popup /Rect [40 40 200 100] /Parent 7 0 R /Popup 6 0 R>>",
        ]),
    ],
    [
      "annot-irt-cycle",
      () =>
        page("", "/Annots [6 0 R 7 0 R]", [
          "<</Type /Annot /Subtype /Text /Rect [10 10 30 30] /IRT 7 0 R>>",
          "<</Type /Annot /Subtype /Text /Rect [40 40 60 60] /IRT 6 0 R>>",
        ]),
    ],
    [
      "annot-bad-geometry",
      () =>
        page("", "/Annots [6 0 R 7 0 R 8 0 R]", [
          "<</Type /Annot /Subtype /Ink /Rect [1e30 -1e30 (x) 4] /InkList [[1 2 3] 5 [(a)]]>>",
          "<</Type /Annot /Subtype /Highlight /Rect [0 0 10 10] /QuadPoints [1 2 3]>>",
          "<</Type /Annot /Subtype /Line /Rect [0 0 10 10] /L [1] /C [2 2 2 2 2 2]>>",
        ]),
    ],
    [
      "annot-appearance-loop",
      () =>
        page("", "/Annots [6 0 R]", [
          "<</Type /Annot /Subtype /Square /Rect [10 10 50 50] /AP <</N 7 0 R>>>>",
          stream(
            "/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Resources <</XObject <</A 7 0 R>>>>",
            "/A Do",
          ),
        ]),
    ],
    [
      "annots-many",
      () =>
        page("", `/Annots [${"6 0 R ".repeat(5000)}]`, [
          "<</Type /Annot /Subtype /Square /Rect [10 10 50 50]>>",
        ]),
    ],

    // ---- Forms
    [
      "field-kids-contains-itself",
      () =>
        catalog("/AcroForm <</Fields [6 0 R]>>", [
          "<</FT /Tx /T (a) /Kids [6 0 R 7 0 R]>>",
          "<</Type /Annot /Subtype /Widget /Rect [10 10 100 30] /Parent 6 0 R /P 3 0 R>>",
        ]),
    ],
    [
      "field-parent-cycle",
      () => {
        const objects = onePage("", "/Annots [7 0 R]");
        objects[0] = "<</Type /Catalog /Pages 2 0 R /AcroForm <</Fields [6 0 R]>>>>";
        objects[2] = `<<${PAGE} /Contents 4 0 R /Annots [7 0 R]>>`;
        return rawPdf([
          ...objects,
          "<</FT /Tx /T (a) /Parent 7 0 R /Kids [7 0 R]>>",
          "<</Type /Annot /Subtype /Widget /Rect [10 10 100 30] /Parent 6 0 R /T (b) /Kids [6 0 R]>>",
        ]);
      },
    ],
    [
      "field-widget-parent-itself",
      () => {
        const objects = onePage("");
        objects[0] = "<</Type /Catalog /Pages 2 0 R /AcroForm <</Fields [6 0 R]>>>>";
        objects[2] = `<<${PAGE} /Contents 4 0 R /Annots [6 0 R]>>`;
        return rawPdf([
          ...objects,
          "<</Type /Annot /Subtype /Widget /FT /Tx /T (a) /Rect [10 10 100 30] /Parent 6 0 R>>",
        ]);
      },
    ],
    [
      "field-deep-tree",
      () => {
        const depth = 2000;
        const objects = onePage("");
        objects[0] = "<</Type /Catalog /Pages 2 0 R /AcroForm <</Fields [6 0 R]>>>>";
        objects[2] = `<<${PAGE} /Contents 4 0 R /Annots [${depth + 5} 0 R]>>`;
        const extra: RawObject[] = [];
        for (let i = 0; i < depth; i++) {
          const num = 6 + i;
          const parent = i === 0 ? "" : `/Parent ${num - 1} 0 R`;
          extra.push(`<</T (f${i}) /FT /Tx ${parent} /Kids [${num + 1} 0 R]>>`);
        }
        extra.push(
          `<</Type /Annot /Subtype /Widget /Rect [10 10 100 30] /Parent ${depth + 5} 0 R /P 3 0 R>>`,
        );
        return rawPdf([...objects, ...extra]);
      },
    ],
    [
      "field-bad-values",
      () => {
        const objects = onePage("");
        objects[0] =
          "<</Type /Catalog /Pages 2 0 R /AcroForm <</Fields [6 0 R 7 0 R 8 0 R] /DA 5>>>>";
        objects[2] = `<<${PAGE} /Contents 4 0 R /Annots [6 0 R 7 0 R 8 0 R]>>`;
        return rawPdf([
          ...objects,
          "<</Type /Annot /Subtype /Widget /FT /Ch /T 5 /Rect [10 10 100 30] /Opt [[1] (a) [(b)] 7] /V [/x 9] /Ff -1 /MaxLen -4>>",
          "<</Type /Annot /Subtype /Widget /FT /Btn /T (r) /Rect [10 40 30 60] /AS /Off /AP <</N 5 /D <</On 4>>>> /V 9 /Ff 2147483647>>",
          "<</Type /Annot /Subtype /Widget /FT /Tx /T (t) /Rect [1e30 1e30 -1e30 (q)] /DA (/Nope 1e9 Tf 1 2 3 4 5 k) /V <</no 1>> /Q 99>>",
        ]);
      },
    ],
    ["fields-not-array", () => catalog("/AcroForm <</Fields 5 0 R /NeedAppearances true>>")],
  ];
}
