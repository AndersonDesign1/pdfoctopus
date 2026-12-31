// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Hostile cross-reference tables, object streams and references.

import type { CraftedCase } from "./craftedParts";
import { PAGE, page } from "./craftedParts";
import type { RawObject } from "./rawPdf";
import { onePage, rawPdf, stream } from "./rawPdf";

function xrefStream(entries: string): Uint8Array {
  // A file whose only cross-reference section is a broken stream.
  const head =
    "%PDF-1.7\n1 0 obj\n<</Type /Catalog /Pages 2 0 R>>\nendobj\n2 0 obj\n<</Type /Pages /Kids [3 0 R] /Count 1>>\nendobj\n3 0 obj\n<</Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]>>\nendobj\n";
  const data = "\x01\x00\x00\x00\x01\x00\x09\x00";
  const xref = head.length;
  const body = `4 0 obj\n<</Type /XRef /Size 5 /Root 1 0 R ${entries} /Length ${data.length}>>\nstream\n${data}\nendstream\nendobj\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(head + body, (c) => c.charCodeAt(0));
}

/** Cross-reference and object streams. */
export function xrefCases(): CraftedCase[] {
  return [
    // ---- Cross-reference and object streams
    [
      "xref-prev-loop",
      () => {
        const bytes = page("BT ET");
        const text = new TextDecoder("latin1").decode(bytes);
        const startxref = Number(/startxref\n(\d+)/.exec(text)?.[1]);
        const patched = text.replace("/Root 1 0 R ", `/Root 1 0 R /Prev ${startxref} `);
        return Uint8Array.from(patched, (c) => c.charCodeAt(0));
      },
    ],
    [
      "xref-points-past-end",
      () => {
        const text = new TextDecoder("latin1").decode(page("BT ET"));
        return Uint8Array.from(text.replace(/startxref\n\d+/, "startxref\n99999999999"), (c) =>
          c.charCodeAt(0),
        );
      },
    ],
    [
      "xref-size-huge",
      () => {
        const text = new TextDecoder("latin1").decode(page("BT ET"));
        return Uint8Array.from(text.replace(/\/Size \d+/, "/Size 2147483647"), (c) =>
          c.charCodeAt(0),
        );
      },
    ],
    ["xref-stream-bad-w", () => xrefStream("/W [9 9 9] /Index [0 2147483647]")],
    ["xref-stream-zero-w", () => xrefStream("/W [0 0 0]")],
    ["xref-stream-negative-index", () => xrefStream("/W [1 2 1] /Index [-5 3 2147483640 9]")],
    [
      "object-stream-contains-itself",
      () => {
        const objects = onePage("BT ET");
        return rawPdf([
          ...objects,
          stream("/Type /ObjStm /N 2147483647 /First -3 /Extends 6 0 R", "6 0 7 5 "),
        ]);
      },
    ],
    [
      "no-xref-many-objects",
      () => {
        const objects: RawObject[] = onePage("BT ET");
        for (let i = 0; i < 20_000; i++) {
          objects.push(`<</N ${i} /Ref ${i + 7} 0 R>>`);
        }
        return rawPdf(objects, { noXref: true });
      },
    ],
    [
      "reference-chain-long",
      () => {
        const objects: RawObject[] = onePage("BT ET");
        objects[2] = `<<${PAGE} /Contents 4 0 R /Resources 6 0 R>>`;
        for (let i = 0; i < 5000; i++) {
          objects.push(`${i + 7} 0 R`);
        }
        objects.push("<<>>");
        return rawPdf(objects);
      },
    ],
    [
      "reference-to-itself",
      () => {
        const objects: RawObject[] = onePage("BT ET");
        objects[2] = `<<${PAGE} /Contents 4 0 R /Resources 6 0 R>>`;
        objects.push("6 0 R");
        return rawPdf(objects);
      },
    ],
    [
      "metadata-loop",
      () => {
        const objects: RawObject[] = onePage("BT ET");
        objects.push("<</Title 6 0 R /Author (x) /Producer 7 0 R>>", "7 0 R");
        return rawPdf(objects, { trailer: "/Info 6 0 R" });
      },
    ],
  ];
}
