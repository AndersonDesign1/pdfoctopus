// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What to tell the user before text is changed: a stand-in font, text that runs into the next
// thing on the line (and why: a line is edited on its own, and whether its paragraph could
// take the text instead), a line that had more than one font, a paragraph that no longer fits its
// space or has a word split across lines, and a signed file.

import type { ParagraphEditCheck, TextEditCheck } from "@pdfoctopus/core";

function fallbackWarning(
  check: { font: string; fallback: string | null; missing: string[] },
  font: string,
  noun: "line" | "paragraph",
): string | null {
  if (!check.fallback) {
    return null;
  }
  const chars = check.missing.map((c) => `“${c}”`);
  const list =
    chars.length <= 1
      ? (chars[0] ?? "some characters")
      : `${chars.slice(0, -1).join(", ")} and ${chars.at(-1)}`;
  const which =
    check.font === check.fallback ? `the ${noun} will use` : "those characters will use";
  return `${font} in this file doesn't include ${list}, so ${which} ${check.fallback} instead. It may look a little different.`;
}

const SIGNED =
  "This file is digitally signed. Changing its text will show as a change made after signing, and some apps will say the signature is no longer valid for the file as it is now.";

/** The paragraph a line being edited is part of, if any, as the too-long warning needs it. */
export type LineParagraph = {
  /** Whether it can be edited as a whole, and if not, why not. */
  editable: boolean;
  reason: string | null;
  /** Points from where the line starts to the paragraph's far edge (its right margin, for
   * left-to-right text), or null when that isn't known. */
  room: number | null;
  /** The line's font size, for how much past the margin still counts as in it. */
  size: number;
} | null;

/** The new text fits the line's space on the page, but runs past its paragraph's margin. */
export function runsPastMargin(check: TextEditCheck, paragraph: LineParagraph): boolean {
  if (!paragraph || paragraph.room === null || check.tooWide) {
    return false;
  }
  return check.width > paragraph.room + Math.max(1, paragraph.size * 0.25);
}

/** Why text typed into one line doesn't move down to the next: a line is edited on its own. */
const ONE_LINE =
  "You're editing this one line on its own, so words that don't fit can't move down to the next line: they'll run past the end of the line, into what comes next or off the page.";

/** What to say when a line's new text is too long for it, given the paragraph it's in. */
export function tooWideWarning(paragraph: LineParagraph, pastMargin = false): string {
  if (!paragraph) {
    return "The new text is longer than the space it has: it will run into what comes next on the line, or off the page. Nothing else moves to make room.";
  }
  if (pastMargin) {
    const margin =
      "You're editing this one line on its own, so words that don't fit can't move down to the next line: the line will stick out past the edge of the rest of the paragraph.";
    return paragraph.editable
      ? `${margin} To keep the paragraph's shape and let the text flow onto the following lines, edit the whole paragraph instead.`
      : `${margin} The paragraph can't be edited as a whole, so its text can't be reflowed: ${lowerFirst(paragraph.reason ?? "This paragraph can't be edited as a whole.")} Shorten the text, or apply it anyway.`;
  }
  if (paragraph.editable) {
    return `${ONE_LINE} To let the text flow onto the following lines, edit the whole paragraph instead.`;
  }
  const reason = paragraph.reason ?? "This paragraph can't be edited as a whole.";
  return `${ONE_LINE} The line is part of a paragraph, but the paragraph can't be edited as a whole, so its text can't be reflowed: ${lowerFirst(reason)} Shorten the text, or apply it anyway.`;
}

function lowerFirst(sentence: string): string {
  // "This paragraph uses…" reads on after a colon as "this paragraph uses…"; names stay.
  return /^(This|The|Part|A|An|It)\b/.test(sentence)
    ? sentence.charAt(0).toLowerCase() + sentence.slice(1)
    : sentence;
}

/** Plain sentences, one per thing worth knowing; empty when the edit can go ahead quietly. */
export function editWarnings(
  check: TextEditCheck,
  signed: boolean,
  lineFont: string,
  paragraph: LineParagraph = null,
): string[] {
  const out: string[] = [];
  const font = fallbackWarning(check, lineFont, "line");
  if (font) {
    out.push(font);
  }
  if (check.tooWide) {
    out.push(tooWideWarning(paragraph));
  } else if (runsPastMargin(check, paragraph)) {
    out.push(tooWideWarning(paragraph, true));
  }
  if (check.mixedFonts) {
    out.push(
      "This line used more than one font or size. All of the new text will use the first one.",
    );
  }
  if (signed) {
    out.push(SIGNED);
  }
  return out;
}

/** The same for a paragraph: a stand-in font, text that doesn't fit, a word too wide. */
export function paragraphWarnings(
  check: ParagraphEditCheck,
  signed: boolean,
  font: string,
): string[] {
  const out: string[] = [];
  const fallback = fallbackWarning(check, font, "paragraph");
  if (fallback) {
    out.push(fallback);
  }
  if (check.overflow) {
    const extra = check.lines - check.fit;
    out.push(
      `The new text needs ${check.lines} lines, but only ${check.fit} fit in the paragraph's space. If you apply it anyway, the last ${
        extra === 1 ? "line" : `${extra} lines`
      } will overlap what's below the paragraph. Nothing else on the page moves to make room.`,
    );
  }
  if (check.splitWords) {
    out.push(
      "A word (a long web address, say) is wider than the paragraph, so it will be split across lines between letters.",
    );
  }
  if (signed) {
    out.push(SIGNED);
  }
  return out;
}
