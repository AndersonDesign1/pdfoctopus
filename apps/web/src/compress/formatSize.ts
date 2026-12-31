// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Kept apart from CompressDialog so the app can show sizes without loading the dialog, which
// is loaded only when Compress is opened.

/** "1.4 MB", "820 KB". */
export function formatSize(bytes: number): string {
  if (bytes >= 1_000_000) {
    return `${(bytes / 1_000_000).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1000))} KB`;
}
