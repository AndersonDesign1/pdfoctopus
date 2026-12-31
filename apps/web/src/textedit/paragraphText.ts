// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Where each line sits in its paragraph's text, so typing carries over when the Edit text tool
// switches between a line and its whole paragraph: a line's new text is spliced into the
// paragraph, and a paragraph's new text is taken back to one line when only that line changed.
// The paragraph's text is its lines joined as `joinLines` (core) joins them: with a space, or
// with nothing for a word broken with a hyphen (the hyphen dropped) and for CJK.

/** Where a line's text is in its paragraph's text, end exclusive. */
export interface LineSpan {
  start: number;
  end: number;
  /** The line ends a word broken with a hyphen, which the paragraph's text leaves out. */
  hyphen: boolean;
}

const tidy = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * Each line's place in the paragraph's text, in order, or null when they can't all be found
 * (then the caller treats line and paragraph as separate texts).
 */
export function lineSpans(paragraph: string, lines: readonly string[]): LineSpan[] | null {
  const spans: LineSpan[] = [];
  let at = 0;
  for (const raw of lines) {
    const line = tidy(raw);
    if (!line) {
      spans.push({ start: at, end: at, hyphen: false });
      continue;
    }
    if (at > 0 && paragraph[at] === " ") {
      at++;
    }
    let hyphen = false;
    let found = paragraph.startsWith(line, at);
    if (!found && line.endsWith("-") && paragraph.startsWith(line.slice(0, -1), at)) {
      found = true;
      hyphen = true;
    }
    if (!found) {
      return null;
    }
    const end = at + line.length - (hyphen ? 1 : 0);
    spans.push({ start: at, end, hyphen });
    at = end;
  }
  return at === paragraph.length ? spans : null;
}

/** The paragraph's text with one line's text replaced by what was typed for it. */
export function spliceLine(paragraph: string, span: LineSpan, typed: string): string {
  let line = tidy(typed);
  let after = paragraph.slice(span.end);
  if (span.hyphen) {
    // The word broken across lines stays joined if the hyphen is still there; with the
    // hyphen gone, the line ends a word of its own, so a space comes before the next line.
    if (line.endsWith("-")) {
      line = line.slice(0, -1);
    } else if (line && after && !after.startsWith(" ")) {
      after = ` ${after}`;
    }
  }
  let before = paragraph.slice(0, span.start);
  // A line emptied leaves one space between its neighbours, not two, and none at either end.
  if (!line) {
    if (!before) {
      after = after.replace(/^ /, "");
    } else if (before.endsWith(" ") && (after.startsWith(" ") || !after)) {
      before = before.slice(0, -1);
    }
  }
  return before + line + after;
}

/**
 * The line's new text when the paragraph's text changed only inside that line, or null when
 * the change reaches another line (or adds a line break), so it can't be made to one line.
 */
export function lineFromParagraph(
  before: string,
  after: string,
  span: LineSpan,
  line: string,
): string | null {
  if (before === after) {
    return line;
  }
  if (/[\r\n\u2028\u2029]/.test(after)) {
    return null;
  }
  let head = 0;
  const most = Math.min(before.length, after.length);
  while (head < most && before[head] === after[head]) {
    head++;
  }
  let tail = 0;
  while (tail < most - head && before.at(-(1 + tail)) === after.at(-(1 + tail))) {
    tail++;
  }
  // The change, in the old text, is [head, before.length - tail): it must be inside the line
  // (touching either end counts, so typing at the end of the line is the line's). Text only
  // added or only removed can be slid left over repeated characters: "carry for" to "carry
  // out for" is found as "out " after the space, but is just as much " out" before it.
  const added = after.length - before.length;
  let end = before.length - tail;
  if (added > 0 && end === head) {
    while (head > span.end && after[head - 1] === after[head + added - 1]) {
      head--;
    }
    end = head;
  } else if (added < 0 && after.length - tail === head) {
    while (end > span.end && head > 0 && before[head - 1] === before[end - 1]) {
      head--;
      end--;
    }
  }
  if (head < span.start || end > span.end) {
    return null;
  }
  const text = after.slice(span.start, after.length - (before.length - span.end));
  return span.hyphen ? `${text}-` : text;
}

/**
 * Where to put the cursor in the paragraph's text when a line is clicked: after the word under
 * the click (or at the click, in text without spaces), given how far along the line it was
 * (0 to 1).
 */
export function caretAt(paragraph: string, span: LineSpan, along: number): number {
  const length = span.end - span.start;
  const guess = span.start + Math.round(Math.min(Math.max(along, 0), 1) * length);
  // The end of the word under the click reads best: the cursor after the word, not inside it.
  // Text without spaces (Chinese, Japanese) has no words to snap to: the cursor goes where
  // the click was.
  if (!paragraph.slice(span.start, span.end).includes(" ")) {
    return guess;
  }
  let at = guess;
  while (at < span.end && paragraph[at] !== " ") {
    at++;
  }
  return at;
}
