// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import type { LineSpan } from "./paragraphText";
import { caretAt, lineFromParagraph, lineSpans, spliceLine } from "./paragraphText";

const lines = [
  "You have been engaged as a Data Analyst ",
  "understand the business. Using the  of the dataset provided, carry",
  "for analysis, and a Power BI re-",
  "port and presentation.",
];
const paragraph =
  "You have been engaged as a Data Analyst understand the business. Using the of the dataset provided, carry for analysis, and a Power BI report and presentation.";

describe("lineSpans", () => {
  it("finds each line, with a word broken by a hyphen joined up", () => {
    const spans = lineSpans(paragraph, lines);
    expect(spans).not.toBeNull();
    const parts = (spans ?? []).map((s) => paragraph.slice(s.start, s.end));
    expect(parts).toEqual([
      "You have been engaged as a Data Analyst",
      "understand the business. Using the of the dataset provided, carry",
      "for analysis, and a Power BI re",
      "port and presentation.",
    ]);
    expect(spans?.map((s) => s.hyphen)).toEqual([false, false, true, false]);
  });

  it("joins CJK lines without a space", () => {
    expect(lineSpans("今日は良い天気です", ["今日は", "良い天気です"])).toEqual([
      { start: 0, end: 3, hyphen: false },
      { start: 3, end: 9, hyphen: false },
    ]);
  });

  it("gives up when the lines aren't the paragraph's text", () => {
    expect(lineSpans(paragraph, ["Something else"])).toBeNull();
    expect(lineSpans(paragraph, lines.slice(0, 2))).toBeNull();
  });
});

describe("spliceLine", () => {
  const spans = lineSpans(paragraph, lines) ?? [];
  const span = (i: number) => spans[i] as LineSpan;

  it("puts a line's new text into the paragraph (the edit in the bug report)", () => {
    const typed = "understand the business. Using the presentation of the dataset provided, carry";
    expect(spliceLine(paragraph, span(1), typed)).toBe(
      "You have been engaged as a Data Analyst understand the business. Using the presentation of the dataset provided, carry for analysis, and a Power BI report and presentation.",
    );
  });

  it("keeps a broken word joined, and an emptied line leaves one space", () => {
    expect(spliceLine(paragraph, span(2), "for study, and a Power BI re-")).toBe(
      "You have been engaged as a Data Analyst understand the business. Using the of the dataset provided, carry for study, and a Power BI report and presentation.",
    );
    expect(spliceLine(paragraph, span(1), "  ")).toBe(
      "You have been engaged as a Data Analyst for analysis, and a Power BI report and presentation.",
    );
    expect(spliceLine(paragraph, span(0), "")).toBe(
      "understand the business. Using the of the dataset provided, carry for analysis, and a Power BI report and presentation.",
    );
    expect(spliceLine(paragraph, span(3), "")).toBe(
      "You have been engaged as a Data Analyst understand the business. Using the of the dataset provided, carry for analysis, and a Power BI re",
    );
  });

  it("puts a space back when the hyphen of a broken word is removed", () => {
    expect(spliceLine(paragraph, span(2), "for analysis, and a Power BI summary ")).toBe(
      "You have been engaged as a Data Analyst understand the business. Using the of the dataset provided, carry for analysis, and a Power BI summary port and presentation.",
    );
  });
});

describe("lineFromParagraph", () => {
  const spans = lineSpans(paragraph, lines) ?? [];
  const span = (i: number) => spans[i] as LineSpan;
  const line = lines[1] as string;

  it("takes a change inside the line back to the line", () => {
    const after = paragraph.replace("Using the of", "Using the presentation of");
    expect(lineFromParagraph(paragraph, after, span(1), line)).toBe(
      "understand the business. Using the presentation of the dataset provided, carry",
    );
  });

  it("counts typing at the very end of the line as the line's", () => {
    const after = paragraph.replace("carry for", "carry out for");
    expect(lineFromParagraph(paragraph, after, span(1), line)).toBe(
      "understand the business. Using the of the dataset provided, carry out",
    );
  });

  it("keeps the hyphen of a broken word", () => {
    const after = paragraph.replace("a Power BI", "an Excel");
    expect(lineFromParagraph(paragraph, after, span(2), lines[2] as string)).toBe(
      "for analysis, and an Excel re-",
    );
  });

  it("refuses a change that reaches another line, or a new line break", () => {
    const other = paragraph.replace("Data Analyst", "data analyst");
    expect(lineFromParagraph(paragraph, other, span(1), line)).toBeNull();
    const broken = paragraph.replace("Using", "\nUsing");
    expect(lineFromParagraph(paragraph, broken, span(1), line)).toBeNull();
    const separated = paragraph.replace("Using", "\u2028Using");
    expect(lineFromParagraph(paragraph, separated, span(1), line)).toBeNull();
  });

  it("returns the line as it was when nothing changed", () => {
    expect(lineFromParagraph(paragraph, paragraph, span(1), line)).toBe(line);
  });
});

describe("caretAt", () => {
  it("puts the cursor where the click was in text without spaces", () => {
    const cjk = "今日は良い天気です";
    const [first] = lineSpans(cjk, ["今日は良い天気です"]) ?? [];
    expect(first).toBeDefined();
    if (!first) {
      return;
    }
    expect(caretAt(cjk, first, 0)).toBe(0);
    expect(caretAt(cjk, first, 1 / 3)).toBe(3);
    expect(caretAt(cjk, first, 1)).toBe(9);
  });

  const spans = lineSpans(paragraph, lines) ?? [];
  const span = (i: number) => spans[i] as LineSpan;

  it("puts the cursor after the word under the click", () => {
    const one = span(1);
    expect(caretAt(paragraph, one, 0)).toBe(one.start + "understand".length);
    expect(caretAt(paragraph, one, 1)).toBe(one.end);
    const middle = caretAt(paragraph, one, 0.5);
    expect(paragraph[middle] === " " || middle === one.end).toBe(true);
  });
});
