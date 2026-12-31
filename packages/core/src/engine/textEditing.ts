// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Editing text in place (see textEdit.ts). One line or paragraph at a time, in the page's own content.

import type { ParagraphEditCheck } from "../paragraphEdit";
import { planParagraphEdit } from "../paragraphEdit";
import { paragraphEditLooksRight } from "../paragraphReadback";
import { paragraphsOf } from "../paragraphs";
import { signedFields } from "../signatureFields";
import type { PageAnalysis } from "../textAnalysis";
import { analysePage, drawnGlyphs } from "../textAnalysis";
import { rewrittenGlyphs, withHiddenNewText } from "../textDraw";
import type { TextEditCheck } from "../textEdit";
import { planLineEdit } from "../textEdit";
import type { PageLine } from "../textPage";
import { contentLines } from "../textPage";
import { editLooksRight } from "../textReadback";
import type { ContentPixels, VerifyInput } from "../textVerify";
import { renderContent, verifyTextEdit } from "../textVerify";
import type { MadeEdit } from "../textWrite";
import { makeEdit } from "../textWrite";
import { TEXT_CACHE_PAGES } from "./annotations";
import type { EngineContext } from "./context";
import { securityInfo } from "./passwords";
import type { EditResult, PageText, ParagraphEditResult, TextEditResult } from "./types";

/** The lines of text on a page, each with whether it can be edited and, if not, why not. */
export function listTextLines(ctx: EngineContext, pageIndex: number): PageText {
  const pdf = ctx.requirePdf();
  const [index] = ctx.checkPages([pageIndex]) as [number];
  const blocker = textEditBlocker(ctx);
  const analysis = lineAnalysis(ctx, index);
  const lines = analysis.infos.map((line) =>
    blocker && line.editable ? { ...line, editable: false, reason: blocker } : line,
  );
  const paragraphs = paragraphsOf(analysis).map(({ info }) =>
    blocker && info.editable ? { ...info, editable: false, reason: blocker } : info,
  );
  return { lines, paragraphs, signed: signedFields(pdf).length > 0 };
}

/**
 * What replacing a line's text would do (the font used, whether it fits), without doing it.
 * `expected` is the line's text as listed, so a stale list is caught.
 */
export function checkTextEdit(
  ctx: EngineContext,
  pageIndex: number,
  id: number,
  expected: string,
  text: string,
): TextEditCheck {
  const [index] = ctx.checkPages([pageIndex]) as [number];
  const analysis = editableLine(ctx, index, id, expected);
  return planLineEdit(analysis, id, text).check;
}

/**
 * Replace a line of text, as one undoable step. Only the operators that draw the line change;
 * undo puts the page's original content streams back, byte for byte.
 */
export function editTextLine(
  ctx: EngineContext,
  pageIndex: number,
  id: number,
  expected: string,
  text: string,
): TextEditResult {
  const pdf = ctx.requirePdf();
  const [index] = ctx.checkPages([pageIndex]) as [number];
  const analysis = editableLine(ctx, index, id, expected);
  const plan = planLineEdit(analysis, id, text);
  if (text === expected) {
    return { ...ctx.editResult(), check: plan.check };
  }
  const made = makeEdit(pdf, index, analysis, plan);
  // Text read right to left is checked in reading order, as the page is read again here.
  const rtl = analysis.infos[id]?.direction === "rtl";
  const result = applyTextEdit(
    ctx,
    index,
    made,
    {
      before: analysis,
      oldLines: [id],
      region: plan.region,
      rewritten: rewrittenGlyphs(analysis, plan, [id]),
      typed: text,
      lettersOnly: rtl || (analysis.infos[id]?.rotation ?? 0) !== 0,
      mayOverlap: false,
    },
    (lines) =>
      editLooksRight(
        analysis,
        id,
        lines,
        text,
        rtl ? analysePage(pdf, index).infos.map((l) => l.text) : undefined,
      ),
    "This line couldn't be changed without affecting other text, so it was left as it was.",
    () => withHiddenNewText(() => makeEdit(pdf, index, analysis, planLineEdit(analysis, id, text))),
  );
  return { ...result, check: plan.check };
}

/**
 * What replacing a paragraph's text would do (how many lines it takes, whether they fit, the
 * font used), without doing it. `expected` is the paragraph's text as listed.
 */
export function checkParagraphEdit(
  ctx: EngineContext,
  pageIndex: number,
  id: number,
  expected: string,
  text: string,
): ParagraphEditCheck {
  const [index] = ctx.checkPages([pageIndex]) as [number];
  const analysis = editableParagraph(ctx, index, id, expected);
  return planParagraphEdit(analysis, id, text).check;
}

/**
 * Replace a paragraph's text, flowing it over the paragraph's lines (and more under it if
 * needed), as one undoable step. Only the operators that draw its lines change; undo puts
 * the page's original content streams back, byte for byte.
 */
export function editParagraph(
  ctx: EngineContext,
  pageIndex: number,
  id: number,
  expected: string,
  text: string,
): ParagraphEditResult {
  const pdf = ctx.requirePdf();
  const [index] = ctx.checkPages([pageIndex]) as [number];
  const analysis = editableParagraph(ctx, index, id, expected);
  const plan = planParagraphEdit(analysis, id, text);
  if (text === expected) {
    return { ...ctx.editResult(), check: plan.check };
  }
  const made = makeEdit(pdf, index, analysis, plan);
  const para = paragraphsOf(analysis)[id] as ReturnType<typeof paragraphsOf>[number];
  const result = applyTextEdit(
    ctx,
    index,
    made,
    {
      before: analysis,
      oldLines: para.info.lines,
      region: plan.region,
      rewritten: rewrittenGlyphs(analysis, plan, para.info.lines),
      typed: text,
      lettersOnly:
        para.info.direction === "rtl" ||
        (analysis.infos[para.info.lines[0] as number]?.rotation ?? 0) !== 0,
      mayOverlap: plan.check.overflow,
    },
    (lines) => paragraphEditLooksRight(analysis, id, plan, drawnGlyphs(pdf, index), lines),
    "This paragraph couldn't be changed without affecting other text, so it was left as it was.",
    () =>
      withHiddenNewText(() =>
        makeEdit(pdf, index, analysis, planParagraphEdit(analysis, id, text)),
      ),
  );
  return { ...result, check: plan.check };
}

/**
 * Put new content streams (and resources) on a page, check the result, and keep it as one
 * undoable step, or put everything back and refuse.
 */
function applyTextEdit(
  ctx: EngineContext,
  index: number,
  made: MadeEdit,
  verify: Omit<VerifyInput, "beforePixels" | "hiddenPixels" | "afterPixels" | "afterLines">,
  looksRight: (lines: PageLine[]) => boolean,
  refusal: string,
  /** The same edit with its new text drawn invisibly, to tell the ink that text draws. */
  makeBlank: () => MadeEdit,
): EditResult {
  const pdf = ctx.requirePdf();
  const page = pdf.findPage(index);
  const oldContents = page.get("Contents");
  const oldResources = page.get("Resources");
  const apply = (m: MadeEdit = made) => {
    page.put("Contents", m.contents);
    if (m.resources) {
      page.put("Resources", m.resources);
    }
  };
  const revert = () => {
    page.put("Contents", oldContents);
    if (made.resources) {
      if (oldResources.isNull()) {
        page.delete("Resources");
      } else {
        page.put("Resources", oldResources);
      }
    }
  };
  // Everything from here on is guarded: whatever throws (the baseline render, the edit itself,
  // the checks), the page is put back and the objects made for the edit are deleted.
  let right = false;
  let reason: string | null = null;
  try {
    // The page as it is, to compare with the page as edited.
    const seen = pdf.loadPage(index);
    let beforePixels: ContentPixels;
    try {
      beforePixels = renderContent(seen);
    } finally {
      seen.destroy();
    }
    // The page with the edit made but the new text invisible: a new glyph has ink of its own
    // only where the real edit's page differs from this one, whatever is under it.
    const blank = makeBlank();
    let hiddenPixels: ContentPixels;
    try {
      apply(blank);
      const hidden = pdf.loadPage(index);
      try {
        hiddenPixels = renderContent(hidden);
      } finally {
        hidden.destroy();
      }
    } finally {
      revert();
      for (const object of blank.created) {
        pdf.deleteObject(object);
      }
    }
    // Make the change and check it before keeping it: what was typed must be drawn and read
    // back as typed, and everything else must be where it was.
    apply();
    ctx.textEditTamper?.(pdf, index);
    const loaded = pdf.loadPage(index);
    try {
      const afterLines = contentLines(loaded);
      reason = verifyTextEdit({
        ...verify,
        beforePixels,
        hiddenPixels,
        afterPixels: renderContent(loaded),
        afterLines,
      });
      right = reason === null && looksRight(afterLines);
    } finally {
      loaded.destroy();
    }
  } finally {
    if (!right) {
      revert();
      for (const object of made.created) {
        pdf.deleteObject(object);
      }
    }
  }
  if (!right) {
    throw new Error(reason ?? refusal);
  }
  let applied = true;
  return ctx.run({
    label: "Edit text",
    redo: () => {
      if (applied) {
        return;
      }
      apply();
      applied = true;
    },
    undo: () => {
      revert();
      applied = false;
    },
  });
}

/** Why no text in the file can be edited, or null. */
function textEditBlocker(ctx: EngineContext): string | null {
  const security = securityInfo(ctx);
  if (security.encrypted && !security.permissions.edit && !ctx.ownerUnlocked) {
    return (
      "This file doesn't allow changes to its content. To edit its text, unlock its " +
      "permissions with the permissions password first (Password)."
    );
  }
  return null;
}

export function lineAnalysis(ctx: EngineContext, index: number): PageAnalysis {
  let analysis = ctx.lineCache.get(index);
  if (!analysis) {
    const pdf = ctx.requirePdf();
    ctx.checkDrawable(index);
    analysis = analysePage(pdf, index);
    if (ctx.lineCache.size >= TEXT_CACHE_PAGES) {
      const oldest = ctx.lineCache.keys().next().value as number;
      ctx.lineCache.delete(oldest);
    }
    ctx.lineCache.set(index, analysis);
  }
  return analysis;
}

function editableParagraph(
  ctx: EngineContext,
  index: number,
  id: number,
  expected: string,
): PageAnalysis {
  const blocker = textEditBlocker(ctx);
  if (blocker) {
    throw new Error(blocker);
  }
  const analysis = lineAnalysis(ctx, index);
  const para = Number.isInteger(id) ? paragraphsOf(analysis)[id] : undefined;
  if (!para || para.info.text !== expected) {
    throw new Error("The page has changed since its text was read. Try again.");
  }
  if (!para.info.editable) {
    throw new Error(para.info.reason ?? "This paragraph can't be edited.");
  }
  return analysis;
}

function editableLine(
  ctx: EngineContext,
  index: number,
  id: number,
  expected: string,
): PageAnalysis {
  const blocker = textEditBlocker(ctx);
  if (blocker) {
    throw new Error(blocker);
  }
  const analysis = lineAnalysis(ctx, index);
  const line = Number.isInteger(id) ? analysis.infos[id] : undefined;
  if (!line || line.text !== expected) {
    throw new Error("The page has changed since its text was read. Try again.");
  }
  if (!line.editable) {
    throw new Error(line.reason ?? "This line can't be edited.");
  }
  return analysis;
}
