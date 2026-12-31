// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Changing an annotation that is already on a page.

import type * as mupdf from "mupdf";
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

type Rect = [number, number, number, number];

/** What an edit changes, checked: null for what stays as it is. */
interface Changes {
  /** How far it moves, in PDF space. */
  move: [number, number] | null;
  /** Its new box, in PDF space. */
  resizeTo: Rect | null;
  color: RgbColor | null;
  text: string | null;
  opacity: number | null;
  comment: string | null;
}

/** The text in an annotation's /Contents ("" if there's none). */
function contentsOf(object: mupdf.PDFObject): string {
  const contents = object.get("Contents");
  return contents.isString() ? contents.asString() : "";
}

/** Where a new box puts the annotation: moved if it's the same size, resized if not. */
function checkPlace(
  ctx: EngineContext,
  index: number,
  object: mupdf.PDFObject,
  rect: readonly number[],
): Pick<Changes, "move" | "resizeTo"> {
  const noun = describe(object);
  const shown = shownTransform(ctx, index);
  const toPdf = invert(shown);
  const target = checkRect(rect);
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
      return { move: [pdx, pdy], resizeTo: null };
    }
  } else {
    if (!canResize(object)) {
      throw new Error(`A ${noun} can't be resized`);
    }
    if (target[2] - target[0] < 2 || target[3] - target[1] < 2) {
      throw new Error("The annotation is too small");
    }
    return { move: null, resizeTo: transformRect(toPdf, target) };
  }
  return { move: null, resizeTo: null };
}

function checkNewColor(object: mupdf.PDFObject, color: readonly number[]): RgbColor | null {
  if (!canRecolor(object)) {
    throw new Error(`A ${describe(object)}'s colour can't be changed`);
  }
  const next = checkColor(color);
  const old = readColor(object);
  return old?.every((v, i) => Math.abs(v - (next[i] as number)) < 0.001) ? null : next;
}

function checkNewText(object: mupdf.PDFObject, text: string): string | null {
  if (!canEditText(object)) {
    throw new Error(`A ${describe(object)} has no text to edit`);
  }
  const next = checkText(text);
  const old = object.get("Contents");
  return old.isString() && old.asString() === next ? null : next;
}

function checkNewOpacity(object: mupdf.PDFObject, opacity: number): number | null {
  if (!canComment(object)) {
    throw new Error(`A ${describe(object)}'s opacity can't be changed`);
  }
  const next = checkOpacity(opacity);
  return Math.abs(next - readOpacity(object)) < 0.001 ? null : next;
}

function checkNewComment(object: mupdf.PDFObject, comment: string): string | null {
  if (!canComment(object)) {
    throw new Error(`A ${describe(object)} can't have a comment`);
  }
  const next = comment.trim();
  if (next.length > MAX_ANNOTATION_TEXT) {
    throw new Error("The comment is too long");
  }
  return contentsOf(object) === next ? null : next;
}

/** Make the changes, and have MuPDF redraw the annotation if they show. */
function applyChanges(
  pdf: mupdf.PDFDocument,
  page: mupdf.PDFPage,
  object: mupdf.PDFObject,
  { move, resizeTo, color, text, opacity, comment }: Changes,
): void {
  const popup = object.get("Popup");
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
  const annot = page
    .getAnnotations()
    .find((a) => a.getObject().asIndirect() === object.asIndirect());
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
}

/** What undo calls the edit. */
function labelFor(noun: string, changes: Changes): string {
  if (Object.values(changes).filter((c) => c !== null).length > 1) {
    return `Edit ${noun}`;
  }
  if (changes.move) {
    return `Move ${noun}`;
  }
  if (changes.resizeTo) {
    return `Resize ${noun}`;
  }
  if (changes.color) {
    return `Recolour ${noun}`;
  }
  if (changes.opacity !== null) {
    return `Change the opacity of ${noun}`;
  }
  if (changes.comment === null) {
    return `Edit ${noun}`;
  }
  return changes.comment === "" ? `Remove the comment from ${noun}` : `Comment on ${noun}`;
}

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

  // Check everything before changing anything.
  const place = change.rect
    ? checkPlace(ctx, index, object, change.rect)
    : { move: null, resizeTo: null };
  const changes: Changes = {
    ...place,
    color: change.color ? checkNewColor(object, change.color) : null,
    text: change.text === undefined ? null : checkNewText(object, change.text),
    opacity: change.opacity === undefined ? null : checkNewOpacity(object, change.opacity),
    comment: change.comment === undefined ? null : checkNewComment(object, change.comment),
  };
  if (Object.values(changes).every((c) => c === null)) {
    return ctx.run({ label: "", undo() {}, redo() {} }, true);
  }
  // Named before it changes: what it's called can depend on what changes.
  const label = labelFor(describe(object), changes);

  const popup = object.get("Popup");
  const popupRect = () => (popup.isIndirect() ? readRect(popup) : null);
  const before = { entries: snapshot(pdf, object), popup: popupRect() };

  const page = pdf.loadPage(index);
  try {
    applyChanges(pdf, page, object, changes);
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
