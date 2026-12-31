// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Changing an annotation that is already on a page.

import {
  canComment,
  canEditText,
  canRecolor,
  canResize,
  describe,
  invert,
  putRect,
  readColor,
  readOpacity,
  readRect,
  restore,
  shiftAnnotation,
  snapshot,
  subtype,
  transformRect,
} from "../annotationObjects";
import { findAnnotation } from "./annotations";
import { checkColor, checkOpacity, checkRect, checkText, MAX_ANNOTATION_TEXT } from "./checks";
import type { EngineContext } from "./context";
import { checkOnPage, shownTransform } from "./pageGeometry";
import type { AnnotationChange, EditResult, RgbColor } from "./types";

/**
 * Move, resize, recolour or change the text of an annotation, as one undoable step.
 * Moving shifts its coordinates and keeps its appearance, so annotations from other apps
 * move unchanged. Other changes have MuPDF redraw it into a new appearance stream, so the
 * old one is still there for undo.
 */
export function editAnnotation(
  ctx: EngineContext,
  pageIndex: number,
  id: number,
  change: AnnotationChange,
): EditResult {
  const pdf = ctx.requirePdf();
  const [index] = ctx.checkPages([pageIndex]) as [number];
  const object = findAnnotation(ctx, index, id);
  const noun = describe(object);
  const shown = shownTransform(ctx, index);
  const toPdf = invert(shown);

  // Check everything before changing anything.
  let move: [number, number] | null = null;
  let resizeTo: [number, number, number, number] | null = null;
  if (change.rect) {
    const target = checkRect(change.rect);
    const current = transformRect(shown, readRect(object));
    const sameSize =
      Math.abs(target[2] - target[0] - (current[2] - current[0])) < 0.01 &&
      Math.abs(target[3] - target[1] - (current[3] - current[1])) < 0.01;
    checkOnPage(ctx, index, target, "The annotation must stay on the page", sameSize);
    if (sameSize) {
      const dx = target[0] - current[0];
      const dy = target[1] - current[1];
      // Only the linear part: a shift has no origin.
      const pdx = dx * toPdf[0] + dy * toPdf[2];
      const pdy = dx * toPdf[1] + dy * toPdf[3];
      if (Math.abs(pdx) >= 0.001 || Math.abs(pdy) >= 0.001) {
        move = [pdx, pdy];
      }
    } else {
      if (!canResize(object)) {
        throw new Error(`A ${noun} can't be resized`);
      }
      if (target[2] - target[0] < 2 || target[3] - target[1] < 2) {
        throw new Error("The annotation is too small");
      }
      resizeTo = transformRect(toPdf, target);
    }
  }
  let color: RgbColor | null = null;
  if (change.color) {
    if (!canRecolor(object)) {
      throw new Error(`A ${noun}'s colour can't be changed`);
    }
    const next = checkColor(change.color);
    const old = readColor(object);
    color = old?.every((v, i) => Math.abs(v - (next[i] as number)) < 0.001) ? null : next;
  }
  let text: string | null = null;
  if (change.text !== undefined) {
    if (!canEditText(object)) {
      throw new Error(`A ${noun} has no text to edit`);
    }
    text = checkText(change.text);
    const old = object.get("Contents");
    if (old.isString() && old.asString() === text) {
      text = null;
    }
  }
  let opacity: number | null = null;
  if (change.opacity !== undefined) {
    if (!canComment(object)) {
      throw new Error(`A ${noun}'s opacity can't be changed`);
    }
    const next = checkOpacity(change.opacity);
    opacity = Math.abs(next - readOpacity(object)) < 0.001 ? null : next;
  }
  let comment: string | null = null;
  if (change.comment !== undefined) {
    if (!canComment(object)) {
      throw new Error(`A ${noun} can't have a comment`);
    }
    const next = change.comment.trim();
    if (next.length > MAX_ANNOTATION_TEXT) {
      throw new Error("The comment is too long");
    }
    const old = object.get("Contents");
    comment = (old.isString() ? old.asString() : "") === next ? null : next;
  }
  const changes = [move, resizeTo, color, text, opacity, comment].filter((c) => c !== null).length;
  if (changes === 0) {
    return ctx.run({ label: "", undo() {}, redo() {} }, true);
  }

  const popup = object.get("Popup");
  const popupRect = () => (popup.isIndirect() ? readRect(popup) : null);
  const before = { entries: snapshot(pdf, object), popup: popupRect() };

  const page = pdf.loadPage(index);
  try {
    if (move) {
      shiftAnnotation(pdf, object, move[0], move[1]);
      if (popup.isIndirect() && popup.get("Rect").isArray()) {
        shiftAnnotation(pdf, popup, move[0], move[1]);
      }
    }
    let redraw = false;
    if (resizeTo) {
      putRect(pdf, object, resizeTo);
      // A stamp's appearance (a signature image) scales to its box; shapes and text boxes
      // are redrawn at the new size, without the old inner margins.
      if (subtype(object) !== "Stamp") {
        object.delete("RD");
        redraw = true;
      }
    }
    const annot = page.getAnnotations().find((a) => a.getObject().asIndirect() === id);
    if (!annot) {
      throw new Error("That annotation is not on the page");
    }
    if (color) {
      if (subtype(object) === "FreeText") {
        const da = annot.getDefaultAppearance();
        annot.setDefaultAppearance(da.font || "Helv", da.size || 12, color);
      } else {
        annot.setColor(color);
      }
      redraw = true;
    }
    if (opacity !== null) {
      annot.setOpacity(opacity);
      redraw = true;
    }
    if (comment !== null) {
      if (comment) {
        annot.setContents(comment);
      } else {
        object.delete("Contents");
      }
      object.delete("RC");
    }
    if (text !== null) {
      annot.setContents(text);
      // Some viewers show rich text, when there is any, instead of the plain text.
      object.delete("RC");
      if (subtype(object) === "FreeText") {
        redraw = true;
      }
    }
    if (redraw) {
      // Without an appearance MuPDF draws a new stream, leaving the old one for undo.
      object.delete("AP");
      annot.update();
    }
  } catch (err) {
    restore(pdf, object, before.entries);
    if (before.popup && popup.isIndirect()) {
      putRect(pdf, popup, before.popup);
    }
    throw err;
  } finally {
    page.destroy();
  }
  const after = { entries: snapshot(pdf, object), popup: popupRect() };

  const label =
    changes > 1
      ? `Edit ${noun}`
      : move
        ? `Move ${noun}`
        : resizeTo
          ? `Resize ${noun}`
          : color
            ? `Recolour ${noun}`
            : opacity === null
              ? comment === ""
                ? `Remove the comment from ${noun}`
                : comment === null
                  ? `Edit ${noun}`
                  : `Comment on ${noun}`
              : `Change the opacity of ${noun}`;
  let applied = true;
  const apply = (state: typeof before) => {
    restore(pdf, object, state.entries);
    if (state.popup && popup.isIndirect()) {
      putRect(pdf, popup, state.popup);
    }
  };
  return ctx.run({
    label,
    redo: () => {
      if (applied) {
        return;
      }
      apply(after);
      applied = true;
    },
    undo: () => {
      apply(before);
      applied = false;
    },
  });
}
