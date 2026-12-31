// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Stamps (signatures, initials, dates, pictures, text). Each is added as a stamp annotation on
// top of the page, so the page's own content is never touched and saving only appends to the file.

import * as mupdf from "mupdf";
import { invert, putRect, transformRect } from "../annotationObjects";
import { checkStampText, MAX_STAMP_DETAIL, MAX_STAMP_TEXT, stampName } from "../stampRules";
import { stampAppearance } from "../textStamp";
import { checkColor, checkRect } from "./checks";
import type { EngineContext } from "./context";
import { ANNOT_FLAG_PRINT, annotationStep } from "./pageAnnotations";
import { checkOnPage, readRotation, shownTransform } from "./pageGeometry";
import type { EditResult, ImageStamp, StampKind, TextStamp } from "./types";

/** Upper bound on a stamp image's size, so a huge photo can't bloat the PDF. */
export const MAX_STAMP_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * Upper bound on a stamp image's pixels. A small file can still decode to an enormous image
 * (it compresses well), which would use a lot of memory and make the PDF much bigger.
 */
export const MAX_STAMP_IMAGE_PIXELS = 4096 * 4096;

/** Annotation flag (PDF 1.7, 12.5.3): can't be moved or changed. */
const ANNOT_FLAG_LOCKED = 128;

const STAMP_LABELS: Record<StampKind, { undo: string; contents: string }> = {
  signature: { undo: "Add signature", contents: "Signature" },
  initials: { undo: "Add initials", contents: "Initials" },
  date: { undo: "Add date", contents: "Date" },
  image: { undo: "Add image", contents: "Image" },
};

/**
 * Put an image (a signature, initials, a date) on a page as one undoable step. The image
 * is shown upright as the page is displayed, even on rotated pages, and prints.
 */
export function addImageStamp(ctx: EngineContext, stamp: ImageStamp): EditResult {
  const pdf = ctx.requirePdf();
  const [index] = ctx.checkPages([stamp.page]) as [number];
  const labels = STAMP_LABELS[stamp.kind];
  if (!labels) {
    throw new Error(`Unknown stamp kind: ${String(stamp.kind)}`);
  }
  const [x0, y0, x1, y1] = checkRect(stamp.rect);
  if (stamp.image.byteLength === 0) {
    throw new Error("The image is empty");
  }
  if (stamp.image.byteLength > MAX_STAMP_IMAGE_BYTES) {
    throw new Error("The image is too large (10 MB at most)");
  }
  let image: mupdf.Image;
  try {
    image = new mupdf.Image(stamp.image);
  } catch {
    throw new Error("The image couldn't be read. Use a PNG or JPEG file.");
  }
  if (image.getWidth() * image.getHeight() > MAX_STAMP_IMAGE_PIXELS) {
    image.destroy();
    throw new Error("The image has too many pixels (about 16.8 million at most, e.g. 4096 × 4096)");
  }

  let object: mupdf.PDFObject;
  const page = pdf.loadPage(index);
  try {
    const [bx0, by0, bx1, by1] = page.getBounds();
    const slack = 0.5; // Rounding in the UI can put an edge a fraction of a point outside.
    if (x0 < -slack || y0 < -slack || x1 > bx1 - bx0 + slack || y1 > by1 - by0 + slack) {
      throw new Error("The stamp must be inside the page");
    }
    const annot = page.createAnnotation("Stamp");
    annot.setRect([bx0 + x0, by0 + y0, bx0 + x1, by0 + y1]);
    annot.setStampImage(image);
    // Signatures, initials and dates are locked, so other apps don't let them be moved by
    // accident; a picture is ordinary content that may be moved anywhere.
    annot.setFlags(ANNOT_FLAG_PRINT | (stamp.kind === "image" ? 0 : ANNOT_FLAG_LOCKED));
    annot.setContents(stamp.text?.trim() || labels.contents);
    annot.update();
    object = annot.getObject();
    // Not one of the standard stamp names (MuPDF defaults to "Draft"), so no viewer draws
    // a stock "DRAFT" stamp in its place; and no border colour, which an image doesn't use.
    object.put("Name", pdf.newName(`PDFoctopus${capitalise(stamp.kind)}`));
    object.delete("C");
    // MuPDF draws the image upright for an unrotated page. On a rotated page, turn the
    // appearance back by the page's rotation so it's upright as the page is shown. This is
    // set after update(), which would otherwise rebuild the appearance without it.
    const rotation = readRotation(pdf.findPage(index));
    if (rotation !== 0) {
      const t = (rotation * Math.PI) / 180;
      const c = Math.round(Math.cos(t));
      const s = Math.round(Math.sin(t));
      const matrix = pdf.newArray();
      for (const v of [c, s, -s, c, 0, 0]) {
        matrix.push(v);
      }
      object.get("AP").get("N").put("Matrix", matrix);
    }
  } finally {
    page.destroy();
    image.destroy();
  }

  return annotationStep(ctx, labels.undo, index, [object]);
}

/**
 * Add a text stamp ("APPROVED", "DRAFT", …) as one undoable step. It's drawn as vector
 * graphics with a standard font, scaled to fit `rect` and centred in it.
 */
export function addTextStamp(ctx: EngineContext, stamp: TextStamp): EditResult {
  const pdf = ctx.requirePdf();
  const [index] = ctx.checkPages([stamp.page]) as [number];
  const [x0, y0, x1, y1] = checkRect(stamp.rect);
  const text = checkStampText(stamp.text, MAX_STAMP_TEXT, "stamp text");
  if (!text) {
    throw new Error("The stamp needs some text");
  }
  const detail = stamp.detail ? checkStampText(stamp.detail, MAX_STAMP_DETAIL, "second line") : "";
  const color = checkColor(stamp.color);
  checkOnPage(ctx, index, [x0, y0, x1, y1], "The stamp must be inside the page");

  let object: mupdf.PDFObject;
  const page = pdf.loadPage(index);
  let annot: mupdf.PDFAnnotation | undefined;
  try {
    const [bx0, by0] = page.getBounds();
    annot = page.createAnnotation("Stamp");
    annot.setRect([bx0 + x0, by0 + y0, bx0 + x1, by0 + y1]);
    annot.setFlags(ANNOT_FLAG_PRINT);
    annot.setContents(detail ? `${text}\n${detail}` : text);
    annot.update();
    object = annot.getObject();
    // Replace MuPDF's stock appearance with ours, after update(), which would redraw it.
    const ap = pdf.newDictionary();
    ap.put(
      "N",
      stampAppearance(
        pdf,
        { text, detail: detail || null, color },
        x1 - x0,
        y1 - y0,
        readRotation(pdf.findPage(index)),
      ),
    );
    object.put("AP", ap);
    // update() resized the box to suit MuPDF's stock stamp; put back the one asked for.
    putRect(pdf, object, transformRect(invert(shownTransform(ctx, index)), [x0, y0, x1, y1]));
    object.put("Name", pdf.newName(stampName(text)));
    const c = pdf.newArray();
    for (const v of color) {
      c.push(v);
    }
    object.put("C", c);
  } catch (err) {
    if (annot) {
      page.deleteAnnotation(annot);
    }
    throw err;
  } finally {
    page.destroy();
  }
  return annotationStep(ctx, "Add stamp", index, [object]);
}

function capitalise(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}
