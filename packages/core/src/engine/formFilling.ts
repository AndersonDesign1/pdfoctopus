// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Forms: list and fill in fields, and flatten a form into ordinary page content.

import * as mupdf from "mupdf";
import { copyContainer, copyDirect, readRect, subtype, transformRect } from "../annotationObjects";
import type { FieldKind, FieldSnapshot } from "../forms";
import {
  acroForm,
  fieldKind,
  fieldObjects,
  fieldOf,
  isFillable,
  isOn,
  restoreField,
  snapshotField,
} from "../forms";
import { MAX_ANNOTATION_TEXT } from "./checks";
import type { EngineContext } from "./context";
import { shownTransform } from "./pageGeometry";
import { capturePage, restorePage } from "./pageState";
import type { EditResult, FormField, FormInfo } from "./types";

/** How many form field boxes there are, and whether the form has XFA. */
export function formInfo(ctx: EngineContext): FormInfo {
  const pdf = ctx.doc?.asPDF();
  if (!pdf) {
    return { fields: 0, xfa: "none" };
  }
  let fields = 0;
  for (let i = 0; i < pdf.countPages(); i++) {
    const annots = pdf.findPage(i).get("Annots");
    if (!annots.isArray()) {
      continue;
    }
    for (let j = 0; j < annots.length; j++) {
      if (subtype(annots.get(j)) === "Widget") {
        fields++;
      }
    }
  }
  const form = acroForm(pdf);
  const hasXfa = form !== null && !form.get("XFA").isNull();
  return { fields, xfa: hasXfa ? (fields > 0 ? "hybrid" : "dynamic") : "none" };
}

/** The form field boxes on a page, in the order the page lists them. */
export function listFields(ctx: EngineContext, pageIndex: number): FormField[] {
  const pdf = ctx.requirePdf();
  const [index] = ctx.checkPages([pageIndex]) as [number];
  const shown = shownTransform(ctx, index);
  const page = pdf.loadPage(index);
  try {
    return page.getWidgets().map((w) => {
      const object = w.getObject();
      const kind = fieldKind(w);
      const flags = w.getFieldFlags();
      const choice = kind === "combobox" || kind === "listbox";
      const labels = choice ? w.getOptions(false) : [];
      const values = choice ? w.getOptions(true) : [];
      const maxLength = kind === "text" ? w.getMaxLen() : 0;
      return {
        id: object.asIndirect(),
        name: w.getName(),
        label: w.getLabel() || w.getName(),
        kind,
        rect: transformRect(shown, readRect(object)),
        value: kind === "checkbox" || kind === "radio" ? onState(object) : w.getValue(),
        checked: (kind === "checkbox" || kind === "radio") && isOn(object),
        options: labels.map((label, i) => ({ label, value: values[i] ?? label })),
        readOnly: w.isReadOnly(),
        required: (flags & mupdf.PDFWidget.FIELD_IS_REQUIRED) !== 0,
        multiline: kind === "text" && w.isMultiline(),
        editable: kind === "combobox" && (flags & mupdf.PDFWidget.CH_FIELD_IS_EDIT) !== 0,
        maxLength: maxLength > 0 ? maxLength : null,
        partialName: textOf(fieldOf(object).get("T")),
        defaultValue: textOf(inherited(object, "DV")),
        date: kind === "text" && isDateField(object),
      };
    });
  } finally {
    page.destroy();
  }
}

/** What sets a field to a value, once the value is checked, or null if it has it already. */
function valueChange(
  widget: mupdf.PDFWidget,
  kind: FieldKind,
  value: string | boolean,
): (() => void) | null {
  switch (kind) {
    case "text":
      return textChange(widget, value);
    case "checkbox":
      if (typeof value !== "boolean") {
        throw new Error("A checkbox is ticked or not");
      }
      return isOn(widget.getObject()) === value ? null : () => widget.toggle();
    case "radio":
      if (value !== true) {
        throw new Error("A radio button can only be chosen");
      }
      return isOn(widget.getObject()) ? null : () => widget.toggle();
    default:
      return choiceChange(widget, kind, value);
  }
}

function textChange(widget: mupdf.PDFWidget, value: string | boolean): (() => void) | null {
  if (typeof value !== "string") {
    throw new Error("A text field takes text");
  }
  if (value.length > MAX_ANNOTATION_TEXT) {
    throw new Error("The text is too long");
  }
  const max = widget.getMaxLen();
  if (max > 0 && value.length > max) {
    throw new Error(`This field takes ${max} characters at most`);
  }
  return widget.getValue() === value ? null : () => widget.setTextValue(value);
}

function choiceChange(
  widget: mupdf.PDFWidget,
  kind: FieldKind,
  value: string | boolean,
): (() => void) | null {
  if (typeof value !== "string") {
    throw new Error("Choose one of the options");
  }
  const editable =
    kind === "combobox" && (widget.getFieldFlags() & mupdf.PDFWidget.CH_FIELD_IS_EDIT) !== 0;
  if (!editable && !widget.getOptions(true).includes(value)) {
    throw new Error("That isn't one of the options");
  }
  return widget.getValue() === value ? null : () => widget.setChoiceValue(value);
}

/**
 * Fill in a form field, as one undoable step: text for a text field, true or false for a
 * checkbox, true to choose a radio button, an option's value for a dropdown or list. In a
 * hybrid form, the XFA copy is removed at the same time, so apps that would show it (Adobe
 * Reader) show what was typed instead.
 */
export function setFieldValue(
  ctx: EngineContext,
  pageIndex: number,
  id: number,
  value: string | boolean,
): EditResult {
  const pdf = ctx.requirePdf();
  const [index] = ctx.checkPages([pageIndex]) as [number];
  const page = pdf.loadPage(index);
  let before: ReturnType<typeof snapshotField> | null = null;
  try {
    const widget = page.getWidgets().find((w) => w.getObject().asIndirect() === id);
    if (!widget) {
      throw new Error("That form field is not on the page");
    }
    const kind = fieldKind(widget);
    if (!isFillable(kind)) {
      throw new Error("This kind of field can't be filled in here");
    }
    if (widget.isReadOnly()) {
      throw new Error("This field is read-only");
    }
    const object = widget.getObject();
    const objects = fieldObjects(fieldOf(object));

    // Check the value, and whether it changes anything, before touching the field.
    const change = valueChange(widget, kind, value);
    if (!change) {
      return ctx.run({ label: "", undo() {}, redo() {} }, true);
    }

    const form = acroForm(pdf);
    const xfa = form?.get("XFA");
    const xfaBefore = xfa && !xfa.isNull() ? copyDirect(pdf, xfa) : null;
    before = snapshotField(pdf, objects);
    change();
    widget.update();
    // The field's other boxes on this page show the new value too. (MuPDF already redraws a
    // text field's boxes on every page; forms.test.ts checks that.)
    const ids = new Set(objects.map((o) => o.asIndirect()));
    for (const other of page.getWidgets()) {
      if (other !== widget && ids.has(other.getObject().asIndirect())) {
        other.update();
      }
    }
    if (xfaBefore) {
      form?.delete("XFA");
    }
    const after = snapshotField(pdf, objects);
    const saved = before;

    let applied = true;
    return ctx.run({
      label: kind === "checkbox" || kind === "radio" ? "Change form field" : "Fill in form field",
      redo: () => {
        if (applied) {
          return;
        }
        restoreField(pdf, after);
        if (xfaBefore) {
          form?.delete("XFA");
        }
        applied = true;
      },
      undo: () => {
        restoreField(pdf, saved);
        if (xfaBefore) {
          form?.put("XFA", copyDirect(pdf, xfaBefore));
        }
        applied = false;
      },
    });
  } catch (err) {
    if (before) {
      restoreField(pdf, before);
    }
    throw err;
  } finally {
    page.destroy();
  }
}

/**
 * Flatten the form, as one undoable step: every field box becomes ordinary page content
 * showing its current value, and the form is gone, so nothing can be changed any more.
 */
export function flattenForm(ctx: EngineContext): EditResult {
  const pdf = ctx.requirePdf();
  if (formInfo(ctx).fields === 0) {
    throw new Error("There's no form to flatten");
  }
  const root = pdf.getTrailer().get("Root");
  const pageCount = pdf.countPages();
  const capture = () => ({
    pages: Array.from({ length: pageCount }, (_, i) => capturePage(pdf, i)),
    form: root.get("AcroForm").isNull() ? null : copyContainer(pdf, root.get("AcroForm")),
  });
  const putBack = (state: ReturnType<typeof capture>) => {
    state.pages.forEach((page, i) => {
      restorePage(pdf, i, page);
    });
    if (state.form === null) {
      root.delete("AcroForm");
    } else {
      root.put("AcroForm", copyDirect(pdf, state.form));
    }
  };
  const before = capture();
  // A form that asks apps to draw its fields (NeedAppearances) may have empty or stale
  // appearances; flattening keeps only appearances, so draw the text ones first. Each gets a
  // new stream (MuPDF would otherwise rewrite the old one in place), so undo can put the old
  // ones back.
  const redrawn = redrawFieldsIfNeeded(pdf);
  try {
    pdf.bake(false, true);
    // Whatever MuPDF leaves of the form, there are no fields now.
    root.delete("AcroForm");
  } catch (err) {
    putBack(before);
    restoreField(pdf, redrawn);
    throw err;
  }
  const after = capture();
  let applied = true;
  return ctx.run({
    label: "Flatten form",
    redo: () => {
      if (applied) {
        return;
      }
      putBack(after);
      applied = true;
    },
    undo: () => {
      putBack(before);
      restoreField(pdf, redrawn);
      applied = false;
    },
  });
}

/**
 * If the form asks apps to draw its fields (NeedAppearances), give every text and choice
 * field box a freshly drawn appearance. Returns what they had, to put back on undo.
 */
function redrawFieldsIfNeeded(pdf: mupdf.PDFDocument): FieldSnapshot {
  const form = acroForm(pdf);
  const need = form?.get("NeedAppearances");
  if (!need?.isBoolean() || !need.asBoolean()) {
    return [];
  }
  const snapshot: FieldSnapshot = [];
  try {
    for (let i = 0; i < pdf.countPages(); i++) {
      const page = pdf.loadPage(i);
      try {
        for (const w of page.getWidgets()) {
          const kind = fieldKind(w);
          if (kind !== "text" && kind !== "combobox" && kind !== "listbox") {
            continue;
          }
          const object = w.getObject();
          snapshot.push(...snapshotField(pdf, [object]));
          object.delete("AP");
          w.update();
        }
      } finally {
        page.destroy();
      }
    }
  } catch (err) {
    // Put back the appearances already redrawn, so a failure changes nothing.
    restoreField(pdf, snapshot);
    throw err;
  }
  return snapshot;
}

/** Whether a text field is formatted as a date (Acrobat's AFDate scripts). */
function isDateField(object: mupdf.PDFObject): boolean {
  const aa = inherited(object, "AA");
  const format = aa.isDictionary() ? aa.get("F") : null;
  const js = format?.isDictionary() ? format.get("JS") : null;
  return js?.isString() === true && js.asString().includes("AFDate_");
}

/** A string or name as text ("" for anything else). */
export function textOf(value: mupdf.PDFObject): string {
  if (value.isString()) {
    return value.asString();
  }
  if (value.isName()) {
    return value.asName();
  }
  return "";
}

/** An entry a form field inherits: from the box itself, or the nearest parent that has it. */
export function inherited(object: mupdf.PDFObject, key: string): mupdf.PDFObject {
  let node = object;
  for (let depth = 0; depth < 32 && !node.isNull(); depth++) {
    const value = node.get(key);
    if (!value.isNull()) {
      return value;
    }
    node = node.get("Parent");
  }
  return node.isNull() ? node : node.get(key);
}

/** The name of a checkbox's or radio button's "on" state: its appearance other than /Off. */
function onState(widget: mupdf.PDFObject): string {
  const ap = widget.get("AP");
  const normal = ap.isDictionary() ? ap.get("N") : ap;
  let name = "";
  if (normal.isDictionary()) {
    normal.forEach((_v, key) => {
      if (key !== "Off" && !name) {
        name = String(key);
      }
    });
  }
  return name || "Yes";
}
