// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Edit text: changing a line of text, or a whole paragraph. Each change is checked first, and
// its warnings (a stand-in font, too long, a signed file) are shown before it's made.

import type { ParagraphInfo, PdfWorkerClient, TextLineInfo } from "@pdfoctopus/core";
import { useRef } from "react";
import { UNAPPLIED_TEXT } from "../textedit/TextEditLayer";
import type { LineParagraph } from "../textedit/warnings";
import { editWarnings, paragraphWarnings, runsPastMargin } from "../textedit/warnings";
import type { WorkspaceContext } from "./context";
import type { DialogOf } from "./dialogs";

type LineCheck = Awaited<ReturnType<PdfWorkerClient["editTextLine"]>>["check"];
type ParagraphCheck = Awaited<ReturnType<PdfWorkerClient["editParagraph"]>>["check"];

/** "Changed the line. It's in Noto Sans.": `fallback` is the stand-in font, if one was used. */
export function lineMessage({ fallback, font }: Pick<LineCheck, "fallback" | "font">): string {
  if (!fallback) {
    return "Changed the line. Undo with Ctrl+Z.";
  }
  const how = font === fallback ? `It's in ${fallback}.` : `Some of it is in ${fallback}.`;
  return `Changed the line. ${how} Undo with Ctrl+Z.`;
}

export function paragraphMessage(
  check: Pick<ParagraphCheck, "lines" | "oldLines" | "overflow" | "fallback">,
): string {
  const { lines, oldLines, overflow, fallback } = check;
  const parts = ["Changed the paragraph."];
  if (lines < oldLines) {
    parts.push(`It takes ${lines} ${lines === 1 ? "line" : "lines"} now, not ${oldLines}.`);
  } else if (lines > oldLines) {
    const over = overflow ? ", and overlaps what's below" : "";
    parts.push(`It takes ${lines} lines now, not ${oldLines}${over}.`);
  }
  if (fallback) {
    parts.push(`Some of it is in ${fallback}.`);
  }
  return [...parts, "Undo with Ctrl+Z."].join(" ");
}

export function useTextEditing({ session, view, dialogs }: WorkspaceContext) {
  const { mode, pick, applyEdit } = view;
  /** Whether the user has been told, for this file, that editing text shows on its signatures. */
  const signedWarned = useRef(false);

  /** Pick the Edit text tool, or put it down. */
  function pickEditText() {
    if (mode.kind !== "text") {
      pick({ kind: "text" });
      session.say(
        "Click a line of text to change it; a line in a paragraph that can be edited as a whole opens the paragraph, so the text flows from line to line. Grey dashed lines can't be edited: click one to see why. Press Escape when you're done.",
      );
    } else if (view.textUnapplied) {
      session.say(UNAPPLIED_TEXT);
    } else {
      pick();
      session.say("");
    }
  }

  /** Show the warnings and wait for the answer. No warnings: go ahead. */
  async function confirm(
    question: Omit<DialogOf<"text-confirm">, "kind" | "answer">,
    signed: boolean,
  ): Promise<boolean | "switch"> {
    if (question.warnings.length === 0) {
      return true;
    }
    const answer = await new Promise<boolean | "switch">((resolve) =>
      dialogs.open({ kind: "text-confirm", ...question, answer: resolve }),
    );
    dialogs.close("text-confirm");
    if (answer === true && signed) {
      signedWarned.current = true;
    }
    return answer;
  }

  /**
   * Change a line of text. Resolves true once it's made. When the text is too long and the
   * line's paragraph can take it, the warning offers to flow it there instead (`flow`).
   */
  async function editLine(
    page: number,
    line: TextLineInfo,
    text: string,
    signed: boolean,
    paragraph: LineParagraph,
    flow: (() => void) | null,
  ): Promise<boolean> {
    if (session.state.busy) {
      return false;
    }
    let check: LineCheck;
    try {
      check = await session.engine().checkTextEdit(page, line.id, line.text, text);
    } catch (err) {
      session.reportError("change the text", err);
      return false;
    }
    const long = check.tooWide || runsPastMargin(check, paragraph);
    const offerFlow = long && flow !== null;
    const answer = await confirm(
      {
        warnings: editWarnings(check, signed && !signedWarned.current, line.font, paragraph),
        ...(long && {
          title: "This text is too long for the line",
          applyLabel: offerFlow ? "Change just this line" : "Apply anyway",
        }),
        ...(offerFlow && { switchLabel: "Flow into paragraph" }),
      },
      signed,
    );
    if (answer === "switch") {
      flow?.();
    }
    if (answer !== true) {
      return false;
    }
    let done = false;
    await session.run("change the text", async (pdf) => {
      const result = await pdf.editTextLine(page, line.id, line.text, text);
      done = true;
      applyEdit(result, lineMessage(result.check));
    });
    return done;
  }

  /** Change a paragraph's text, flowing it over its lines. Resolves true once it's made. */
  async function editParagraph(
    page: number,
    paragraph: ParagraphInfo,
    line: TextLineInfo,
    text: string,
    signed: boolean,
  ): Promise<boolean> {
    if (session.state.busy) {
      return false;
    }
    let check: ParagraphCheck;
    try {
      check = await session.engine().checkParagraphEdit(page, paragraph.id, paragraph.text, text);
    } catch (err) {
      session.reportError("change the paragraph", err);
      return false;
    }
    const answer = await confirm(
      {
        warnings: paragraphWarnings(check, signed && !signedWarned.current, line.font),
        title: check.overflow ? "The new text doesn't fit" : "Change this paragraph?",
        applyLabel: check.overflow ? "Apply anyway" : "Change it",
      },
      signed,
    );
    if (answer !== true) {
      return false;
    }
    let done = false;
    await session.run("change the paragraph", async (pdf) => {
      const result = await pdf.editParagraph(page, paragraph.id, paragraph.text, text);
      done = true;
      applyEdit(result, paragraphMessage(result.check));
    });
    return done;
  }

  return { pickEditText, editLine, editParagraph };
}
