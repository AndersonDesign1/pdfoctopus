// SPDX-License-Identifier: AGPL-3.0-or-later

import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Whether tests can make symlinks to files. Windows needs a special right for that (CI's
 * Windows runner has it), but not for junctions to folders, so folder links are always tested.
 */
function canLinkFiles(): boolean {
  const dir = mkdtempSync(join(tmpdir(), "pdfoctopus-link-"));
  try {
    symlinkSync(join(dir, "target"), join(dir, "link"));
    return true;
  } catch (err) {
    if (process.platform === "win32" && (err as NodeJS.ErrnoException).code === "EPERM") {
      return false;
    }
    throw err;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
export const fileLinks = canLinkFiles();
