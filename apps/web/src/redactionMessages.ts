// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The sentences the redaction tools show. They say exactly what was looked at, no more: the
// read-back after Apply covers letters, picture pixels and comments under the marks, and a
// pattern search covers only the pages that could be searched.

/** How many skipped page numbers to list before saying "and N more". */
const LISTED_PAGES = 8;

/** Which pages a pattern search left out ("" when it covered them all). Pages are 0-based. */
export function skippedPagesNote(skippedPages: readonly number[]): string {
  if (skippedPages.length === 0) {
    return "";
  }
  const shown = skippedPages.slice(0, LISTED_PAGES).map((p) => p + 1);
  const more = skippedPages.length - shown.length;
  const list = more > 0 ? `${shown.join(", ")} and ${more} more` : shown.join(", ");
  const n = skippedPages.length;
  return `${n} ${n === 1 ? "page" : "pages"} could not be searched: ${list}.`;
}

/** The status after a pattern search that found nothing. */
export function noPatternMatchesMessage(noun: string, skippedPages: readonly number[]): string {
  const skipped = skippedPagesNote(skippedPages);
  return `No ${noun} found in the text of this PDF.${skipped ? ` ${skipped}` : ""}`;
}

/** The status after marking pattern matches. */
export function patternMarkedMessage(
  count: number,
  noun: string,
  skippedPages: readonly number[],
): string {
  const skipped = skippedPagesNote(skippedPages);
  return (
    `Marked ${count === 1 ? "1 match" : `${count} matches`} (${noun}) for redaction. ` +
    `${skipped ? `${skipped} ` : ""}Check them, then press Apply redactions. ` +
    "Text in scanned pictures isn't found."
  );
}

/** What the read-back after Apply checked, and nothing it didn't. */
export const REDACTION_CHECKED =
  "Checked: no text, image pixels or comments remain under the marks.";

/** The status after Apply. */
export function redactionAppliedMessage(pages: string, annotationsRemoved: number): string {
  const removed = annotationsRemoved
    ? `, and deleted ${annotationsRemoved === 1 ? "1 annotation" : `${annotationsRemoved} annotations`} under the marks`
    : "";
  return (
    `Redacted ${pages}${removed}. ${REDACTION_CHECKED} ` +
    "Save to finish: the whole file will be rewritten, so nothing removed is left in it. Undo with Ctrl+Z."
  );
}
