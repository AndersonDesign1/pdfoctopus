// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Fill job: filling in a form's fields, flattening it, and adding or changing fields.

import type { FieldChanges, FormField, NewFieldKind, PdfWorkerClient } from "@pdfoctopus/core";
import { isFatalEngineError } from "@pdfoctopus/core";
import { useRef, useState } from "react";
import type { FieldProperties } from "../form/FieldDialog";
import { FIELD_KIND_NAMES } from "../form/fieldKinds";
import { articled, messageOf } from "../session/messages";
import type { WorkspaceContext } from "./context";

/**
 * A field label worth quoting back: words ("Last Name"), not a name only software reads
 * ("f1_01[0]"), which is all some forms have.
 */
const READABLE_LABEL = /^\p{L}[\p{L}\p{N} '’.,:?()/-]{0,60}$/u;

/**
 * A name for a new field that no field has yet ("Text field 3"), or for a radio button, the
 * group the last one joined if it's still there.
 */
export function suggestName(
  kind: NewFieldKind,
  names: ReadonlySet<string>,
  lastRadioGroup: string | null,
): string {
  if (kind === "radio" && lastRadioGroup && names.has(lastRadioGroup)) {
    return lastRadioGroup;
  }
  const base = kind === "radio" ? "Group" : FIELD_KIND_NAMES[kind];
  let n = 1;
  while (names.has(`${base} ${n}`)) {
    n++;
  }
  return `${base} ${n}`;
}

export function useForms({ session, view, dialogs }: WorkspaceContext) {
  const { mode, pick, applyEdit } = view;
  /** The form field that has the focus, so it gets it back after a change redraws the page. */
  const [focusedField, setFocusedField] = useState<number | null>(null);
  /** The page text is being typed on, which stays loaded (scrolling away would lose the text). */
  const [draftPage, setDraftPage] = useState<number | null>(null);
  /** The last radio group a button was added to, offered for the next one. */
  const lastRadioGroup = useRef<string | null>(null);

  function keepDraft(draft: typeof session.formDraft) {
    session.formDraft = draft;
    session.setDrafts({ form: draft !== null });
    setDraftPage(draft?.page ?? null);
  }

  /** Note text typed in a field that isn't in the document yet (null: there's none). */
  function setDraft(page: number, field: FormField, value: string | null) {
    if (value !== null) {
      keepDraft({ page, field, value });
    } else if (session.formDraft?.field.id === field.id) {
      keepDraft(null);
    }
  }

  /** Put a field's new value in the document and show it. */
  async function put(
    pdf: PdfWorkerClient,
    page: number,
    field: FormField,
    value: string | boolean,
  ) {
    if (session.formDraft?.field.id === field.id) {
      keepDraft(null);
    }
    const hybrid = session.doc?.info.form.xfa === "hybrid";
    const result = await pdf.setFieldValue(page, field.id, value);
    const note =
      hybrid && result.info.form.xfa === "none"
        ? " The form's XFA copy was removed, so every app shows what you filled in."
        : "";
    const what = READABLE_LABEL.test(field.label) ? `"${field.label}"` : "a form field";
    applyEdit(result, `Filled in ${what} on page ${page + 1}.${note} Undo with Ctrl+Z.`);
  }

  /** Put in text still being typed in a field, if any (part of a running task). */
  async function commitDraft(pdf: PdfWorkerClient) {
    const draft = session.formDraft;
    if (draft) {
      await put(pdf, draft.page, draft.field, draft.value);
    }
  }
  // Saving puts it in first, whatever's in front.
  session.commitFormDraft = commitDraft;

  /** Fill in a field, from its box on the page. */
  function setValue(page: number, field: FormField, value: string | boolean) {
    void session.run("fill in the form field", async (pdf) => {
      // Text still being typed in another field goes in first, as its own step.
      if (session.formDraft?.field.id !== field.id) {
        await commitDraft(pdf);
      }
      await put(pdf, page, field, value);
    });
  }

  function flatten() {
    dialogs.close("flatten");
    void session.run("flatten the form", async (pdf) => {
      const result = await pdf.flattenForm();
      setFocusedField(null);
      applyEdit(
        result,
        "Flattened the form: what was filled in is now part of the pages and can't be changed. " +
          "Undo with Ctrl+Z.",
      );
    });
  }

  // ---- Building forms ----

  function pickFormTool(tool: NewFieldKind | "edit") {
    if (mode.kind === "form" && mode.tool === tool) {
      pick();
      session.say("");
      return;
    }
    pick({ kind: "form", tool });
    session.say(
      tool === "edit"
        ? "Click a field to change its name, options or default, or to delete it. Press Escape when you're done."
        : `Drag on a page where the ${FIELD_KIND_NAMES[tool].toLowerCase()} goes, or click for the usual size. Press Escape when you're done.`,
    );
  }

  /** Open the dialog for a new field whose box was just drawn. */
  async function openAdd(
    field: NewFieldKind,
    page: number,
    rect: [number, number, number, number],
  ): Promise<void> {
    const names = await session
      .engine()
      .listFieldNames()
      .catch(() => []);
    const suggestedName = suggestName(field, new Set(names), lastRadioGroup.current);
    dialogs.open({ kind: "add-field", field, page, rect, suggestedName });
  }

  /** Run a field change from the dialog: an error keeps the dialog open and shows there. */
  function runFromDialog(
    kind: "add-field" | "edit-field",
    action: string,
    task: (pdf: PdfWorkerClient) => Promise<void>,
  ) {
    void session.run(action, async (pdf) => {
      try {
        await task(pdf);
      } catch (err) {
        if (isFatalEngineError(err)) {
          throw err;
        }
        dialogs.change(kind, { error: messageOf(err) });
      }
    });
  }

  function addField(props: FieldProperties) {
    const d = dialogs.current;
    if (d?.kind !== "add-field") {
      return;
    }
    const noun = FIELD_KIND_NAMES[d.field].toLowerCase();
    runFromDialog("add-field", `add the ${noun}`, async (pdf) => {
      const result = await pdf.addField({
        page: d.page,
        kind: d.field,
        rect: d.rect,
        name: props.name,
        required: props.required,
        defaultValue: props.defaultValue,
        options: props.options,
        value: props.value,
        multiline: props.multiline,
      });
      if (d.field === "radio") {
        lastRadioGroup.current = props.name.trim();
      }
      dialogs.close("add-field");
      applyEdit(result, `Added ${articled(noun)} to page ${d.page + 1}. Undo with Ctrl+Z.`);
    });
  }

  function changeField(changes: FieldChanges) {
    const d = dialogs.current;
    if (d?.kind !== "edit-field") {
      return;
    }
    runFromDialog("edit-field", "change the field", async (pdf) => {
      const result = await pdf.updateField(d.page, d.field.id, changes);
      // The group the next radio button is offered follows a rename.
      if (d.field.kind === "radio" && changes.name && lastRadioGroup.current === d.field.name) {
        lastRadioGroup.current = changes.name.trim();
      }
      dialogs.close("edit-field");
      applyEdit(result, `Changed "${changes.name ?? d.field.name}". Undo with Ctrl+Z.`);
    });
  }

  function deleteField() {
    const d = dialogs.current;
    if (d?.kind !== "edit-field") {
      return;
    }
    runFromDialog("edit-field", "delete the field", async (pdf) => {
      const result = await pdf.deleteField(d.page, d.field.id);
      dialogs.close("edit-field");
      applyEdit(result, `Deleted "${d.field.name}" from page ${d.page + 1}. Undo with Ctrl+Z.`);
    });
  }

  return {
    focusedField,
    setFocusedField,
    draftPage,
    setDraft,
    setValue,
    flatten,
    pickFormTool,
    openAdd,
    addField,
    changeField,
    deleteField,
  };
}
