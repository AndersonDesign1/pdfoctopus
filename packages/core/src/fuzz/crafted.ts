// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Hand-made hostile PDFs: each breaks one rule a careless reader trusts, such as a page tree
// that contains itself, a /Count of two billion, a form field that is its own parent, an
// image a billion pixels wide or a filter with impossible parameters. The fuzzer runs every
// one of them, and mutates them too.

import { filterCases } from "./craftedFilters";
import { fontCases } from "./craftedFonts";
import { outlineAndFormCases } from "./craftedForms";
import { imageCases } from "./craftedImages";
import { pageCases } from "./craftedPages";
import type { CraftedCase } from "./craftedParts";
import { encryptionCases, signatureCases } from "./craftedSecurity";
import { xrefCases } from "./craftedXref";

export interface CraftedPdf {
  name: string;
  bytes: Uint8Array;
}

/** A fixed list of hostile files, always the same, in the same order. */
export function craftedPdfs(): CraftedPdf[] {
  const list: CraftedCase[] = [
    ...pageCases(),
    ...imageCases(),
    ...fontCases(),
    ...filterCases(),
    ...outlineAndFormCases(),
    ...signatureCases(),
    ...encryptionCases(),
    ...xrefCases(),
  ];
  return list.map(([name, make]) => ({ name, bytes: make() }));
}
