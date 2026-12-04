// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Writes the big files used for the performance checks by hand (TESTING.md, "Phase 7:
// performance") into a folder: `bun apps/web-e2e/e2e/makeBigPdfs.ts <folder>`.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { writeBigPdf } from "./bigPdf";

const folder = process.argv[2];
if (!folder) {
  console.error("Usage: bun apps/web-e2e/e2e/makeBigPdfs.ts <folder>");
  process.exit(1);
}
mkdirSync(folder, { recursive: true });
for (const path of [
  writeBigPdf(join(folder, "text-2000-pages.pdf"), { pages: 2000 }),
  writeBigPdf(join(folder, "pictures-120-mb.pdf"), {
    pages: 130,
    image: { width: 640, height: 480 },
  }),
]) {
  console.log(path);
}
