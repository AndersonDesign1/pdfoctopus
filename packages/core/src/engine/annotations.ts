// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Annotations: highlights, drawings, shapes, notes and text boxes, each one undoable step.

import type * as mupdf from "mupdf";
import {
  canComment,
  canEditText,
  canRecolor,
  canResize,
  describe,
  insertAt,
  isListed,
  readColor,
  readOpacity,
  readRect,
  subtype,
  transformRect,
} from "../annotationObjects";
import { checkColor, checkPoint, checkRect, checkText, checkWidth } from "./checks";
import type { EngineContext } from "./context";
import { ANNOT_FLAG_PRINT, annotationStep, annotsOf, detachAnnotation } from "./pageAnnotations";
import { pageOrigin, shownTransform } from "./pageGeometry";
import type {
  AnnotationInfo,
  AnnotationKind,
  AnnotationSpec,
  EditResult,
  PagePoint,
} from "./types";

/** Undo labels for annotations, e.g. "Add highlight". */
const ANNOTATION_LABELS: Record<AnnotationKind, string> = {
  highlight: "Add highlight",
  underline: "Add underline",
  strikeout: "Add strikethrough",
  ink: "Add drawing",
  rectangle: "Add rectangle",
  ellipse: "Add ellipse",
  line: "Add line",
  arrow: "Add arrow",
  note: "Add note",
  text: "Add text box",
  whiteout: "Add white-out",
  redact: "Mark for redaction",
};

/** How many pages' text layouts are kept for selecting text. */
export const TEXT_CACHE_PAGES = 8;

/** Upper bounds that keep a single annotation reasonable. */
const MAX_INK_POINTS = 20_000;

/**
 * The text between two points on a page, as quads in points from the page's top-left
 * corner as shown: what a highlight from `from` to `to` would cover. Empty if there's no
 * text there (e.g. a scanned page).
 */
export function selectText(
  ctx: EngineContext,
  pageIndex: number,
  from: PagePoint,
  to: PagePoint,
): number[][] {
  const [index] = ctx.checkPages([pageIndex]) as [number];
  const [x0, y0] = pageOrigin(ctx, index);
  return textQuads(ctx, index, from, to).map((q) => q.map((v, i) => v - (i % 2 === 0 ? x0 : y0)));
}

/** Add a markup annotation as one undoable step. */
export function addAnnotation(ctx: EngineContext, spec: AnnotationSpec): EditResult {
  const pdf = ctx.requirePdf();
  const [index] = ctx.checkPages([spec.page]) as [number];
  const label = ANNOTATION_LABELS[spec.kind];
  if (!label) {
    throw new Error(`Unknown annotation kind: ${String((spec as { kind: unknown }).kind)}`);
  }
  const [ox, oy] = pageOrigin(ctx, index);
  const pt = (p: PagePoint): mupdf.Point => {
    checkPoint(p);
    return [p[0] + ox, p[1] + oy];
  };
  const rect = (r: readonly number[]): mupdf.Rect => {
    const [x0, y0, x1, y1] = checkRect(r);
    return [x0 + ox, y0 + oy, x1 + ox, y1 + oy];
  };

  // Text markup needs text: find it before creating anything.
  let quads: mupdf.Quad[] = [];
  if (spec.kind === "highlight" || spec.kind === "underline" || spec.kind === "strikeout") {
    checkPoint(spec.from);
    checkPoint(spec.to);
    quads = textQuads(ctx, index, spec.from, spec.to);
    if (quads.length === 0) {
      throw new Error("There's no text there to mark");
    }
  }

  // Check everything before anything is created, so bad input leaves the page untouched.
  validateAnnotation(spec);

  let objects: mupdf.PDFObject[];
  const page = pdf.loadPage(index);
  let annot: mupdf.PDFAnnotation | undefined;
  try {
    switch (spec.kind) {
      case "highlight":
      case "underline":
      case "strikeout": {
        const type = {
          highlight: "Highlight",
          underline: "Underline",
          strikeout: "StrikeOut",
        } as const;
        annot = page.createAnnotation(type[spec.kind]);
        annot.setColor(checkColor(spec.color));
        annot.setQuadPoints(quads);
        break;
      }
      case "ink": {
        const strokes = spec.strokes.filter((s) => s.length > 0);
        const count = strokes.reduce((n, s) => n + s.length, 0);
        if (count === 0) {
          throw new Error("There's nothing drawn");
        }
        if (count > MAX_INK_POINTS) {
          throw new Error("The drawing has too many points");
        }
        annot = page.createAnnotation("Ink");
        annot.setColor(checkColor(spec.color));
        annot.setBorderWidth(checkWidth(spec.width));
        annot.setInkList(strokes.map((s) => s.map(pt)));
        break;
      }
      case "rectangle":
      case "ellipse": {
        annot = page.createAnnotation(spec.kind === "rectangle" ? "Square" : "Circle");
        annot.setRect(rect(spec.rect));
        annot.setColor(checkColor(spec.color));
        annot.setBorderWidth(checkWidth(spec.width));
        break;
      }
      case "line":
      case "arrow": {
        const a = pt(spec.from);
        const b = pt(spec.to);
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1) {
          throw new Error("The line is too short");
        }
        annot = page.createAnnotation("Line");
        annot.setLine(a, b);
        annot.setColor(checkColor(spec.color));
        annot.setBorderWidth(checkWidth(spec.width));
        if (spec.kind === "arrow") {
          annot.setLineEndingStyles("None", "ClosedArrow");
        }
        break;
      }
      case "note": {
        const [x, y] = pt(spec.at);
        annot = page.createAnnotation("Text");
        annot.setRect([x, y, x + 20, y + 20]);
        annot.setIcon("Comment");
        annot.setColor(checkColor(spec.color));
        annot.setContents(checkText(spec.text));
        break;
      }
      case "text": {
        if (!(spec.size >= 4 && spec.size <= 144)) {
          throw new Error("Text size must be 4 to 144");
        }
        annot = page.createAnnotation("FreeText");
        annot.setRect(rect(spec.rect));
        annot.setDefaultAppearance("Helv", spec.size, checkColor(spec.color));
        annot.setContents(checkText(spec.text));
        break;
      }
      case "redact": {
        annot = page.createAnnotation("Redact");
        annot.setRect(rect(spec.rect));
        annot.setContents("Marked for redaction");
        break;
      }
      case "whiteout": {
        annot = page.createAnnotation("Square");
        annot.setRect(rect(spec.rect));
        annot.setColor([]);
        annot.setInteriorColor([1, 1, 1]);
        annot.setBorderWidth(0);
        annot.setContents("White-out");
        break;
      }
    }
    annot.setFlags(ANNOT_FLAG_PRINT);
    annot.update();
    const object = annot.getObject();
    // MuPDF gives a sticky note a pop-up window annotation: it comes and goes with the note.
    const popup = object.get("Popup");
    objects = popup.isIndirect() ? [object, popup] : [object];
  } catch (err) {
    if (annot) {
      page.deleteAnnotation(annot);
    }
    throw err;
  } finally {
    page.destroy();
  }
  return annotationStep(ctx, label, index, objects);
}

/** The annotations on a page that can be selected, bottom first (as they're drawn). */
export function listAnnotations(ctx: EngineContext, pageIndex: number): AnnotationInfo[] {
  const pdf = ctx.requirePdf();
  const [index] = ctx.checkPages([pageIndex]) as [number];
  const shown = shownTransform(ctx, index);
  const annots = pdf.findPage(index).get("Annots");
  const list: AnnotationInfo[] = [];
  if (!annots.isArray()) {
    return list;
  }
  for (let i = 0; i < annots.length; i++) {
    const object = annots.get(i);
    if (!isListed(object)) {
      continue;
    }
    const editableText = canEditText(object);
    const commentable = canComment(object);
    const contents = object.get("Contents");
    const said = contents.isString() ? contents.asString() : "";
    list.push({
      id: object.asIndirect(),
      label: describe(object),
      rect: transformRect(shown, readRect(object)),
      color: readColor(object),
      text: editableText ? said : null,
      opacity: readOpacity(object),
      comment: commentable ? said : null,
      canResize: canResize(object),
      canRecolor: canRecolor(object),
      canEditText: editableText,
      canComment: commentable,
    });
  }
  return list;
}

/**
 * Delete an annotation (and a note's pop-up window) as one undoable step. Undo puts the same
 * objects back where they were, so the stacking order is kept.
 */
export function deleteAnnotation(ctx: EngineContext, pageIndex: number, id: number): EditResult {
  const pdf = ctx.requirePdf();
  const [index] = ctx.checkPages([pageIndex]) as [number];
  const object = findAnnotation(ctx, index, id);
  const annots = annotsOf(pdf, index);
  // The annotation and any pop-up that belongs to it, with their places in /Annots.
  const removed: { at: number; object: mupdf.PDFObject }[] = [];
  for (let i = 0; i < annots.length; i++) {
    const item = annots.get(i);
    const parent = item.get("Parent");
    const isOwnPopup =
      subtype(item) === "Popup" && parent.isIndirect() && parent.asIndirect() === id;
    if (item.asIndirect() === id || isOwnPopup) {
      removed.push({ at: i, object: item });
    }
  }
  return ctx.run({
    label: `Delete ${describe(object)}`,
    redo: () => {
      for (const { object: item } of removed.slice().reverse()) {
        detachAnnotation(pdf, index, item);
      }
    },
    undo: () => {
      const list = annotsOf(pdf, index);
      for (const { at, object: item } of removed) {
        insertAt(list, at, item);
      }
    },
  });
}

/** The annotation with this object number on a page, if it's one that can be edited. */
export function findAnnotation(ctx: EngineContext, index: number, id: number): mupdf.PDFObject {
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error("That annotation is not on the page");
  }
  const annots = ctx.requirePdf().findPage(index).get("Annots");
  if (annots.isArray()) {
    for (let i = 0; i < annots.length; i++) {
      const item = annots.get(i);
      if (item.asIndirect() === id && isListed(item)) {
        return item;
      }
    }
  }
  throw new Error("That annotation is not on the page");
}

/** Quads of the text between two points, in MuPDF's page coordinates. */
function textQuads(
  ctx: EngineContext,
  index: number,
  from: PagePoint,
  to: PagePoint,
): mupdf.Quad[] {
  const [x0, y0] = pageOrigin(ctx, index);
  return pageText(ctx, index).highlight(
    [from[0] + x0, from[1] + y0],
    [to[0] + x0, to[1] + y0],
    2000,
  );
}

function pageText(ctx: EngineContext, index: number): mupdf.StructuredText {
  let text = ctx.textCache.get(index);
  if (text) {
    // Most recently used goes last (a Map keeps insertion order).
    ctx.textCache.delete(index);
  } else {
    const doc = ctx.requireDoc();
    ctx.checkDrawable(index);
    const page = doc.loadPage(index);
    try {
      text = page.toStructuredText("preserve-whitespace");
    } finally {
      page.destroy();
    }
    while (ctx.textCache.size >= TEXT_CACHE_PAGES) {
      const [oldest, layout] = ctx.textCache.entries().next().value as [
        number,
        mupdf.StructuredText,
      ];
      layout.destroy();
      ctx.textCache.delete(oldest);
    }
  }
  ctx.textCache.set(index, text);
  return text;
}

/** Check an annotation's values (all but the page and the text under markup). */
function validateAnnotation(spec: AnnotationSpec): void {
  if ("color" in spec) {
    checkColor(spec.color);
  }
  if ("width" in spec) {
    checkWidth(spec.width);
  }
  if ("rect" in spec) {
    checkRect(spec.rect);
  }
  if ("text" in spec) {
    checkText(spec.text);
  }
  if ("from" in spec) {
    checkPoint(spec.from);
  }
  if ("to" in spec) {
    checkPoint(spec.to);
  }
  if ("at" in spec) {
    checkPoint(spec.at);
  }
  if (spec.kind === "text" && !(spec.size >= 4 && spec.size <= 144)) {
    throw new Error("Text size must be 4 to 144");
  }
  if (spec.kind === "ink") {
    const count = spec.strokes.reduce((n, s) => n + s.length, 0);
    if (count === 0) {
      throw new Error("There's nothing drawn");
    }
    if (count > MAX_INK_POINTS) {
      throw new Error("The drawing has too many points");
    }
    for (const stroke of spec.strokes) {
      for (const p of stroke) {
        checkPoint(p);
      }
    }
  }
  if (
    (spec.kind === "line" || spec.kind === "arrow") &&
    Math.hypot(spec.to[0] - spec.from[0], spec.to[1] - spec.from[1]) < 1
  ) {
    throw new Error("The line is too short");
  }
}
