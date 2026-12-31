// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The pieces hand-made hostile PDFs are built from.

import type { RawObject } from "./rawPdf";
import { onePage, rawPdf } from "./rawPdf";

/** A file's name, and how to make it. */
export type CraftedCase = [name: string, make: () => Uint8Array];

export const CATALOG = "<</Type /Catalog /Pages 2 0 R>>";
export const PAGE = "/Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]";

/** One page with `content`, plus extra objects from number 6 on. */
export function page(content: string, pageExtra = "", extra: RawObject[] = [], trailer?: string) {
  return rawPdf([...onePage(content, pageExtra), ...extra], { trailer });
}

/** A catalog with extra entries, one plain page, and extra objects from number 6 on. */
export function catalog(entries: string, extra: RawObject[] = []) {
  const objects = onePage();
  objects[0] = `<</Type /Catalog /Pages 2 0 R ${entries}>>`;
  return rawPdf([...objects, ...extra]);
}

export function nested(open: string, close: string, depth: number, inner = "0") {
  return open.repeat(depth) + inner + close.repeat(depth);
}
