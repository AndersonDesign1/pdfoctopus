// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Annotate job: drawing with the tools, and selecting, changing and deleting what's there.

import type {
  AnnotationChange,
  AnnotationInfo,
  AnnotationSpec,
  EditResult,
} from "@pdfoctopus/core";
import type { ToolId } from "../annotate/tools";
import { toolById } from "../annotate/tools";
import { articled } from "../session/messages";
import type { WorkspaceContext } from "./context";

/** What the Details panel shows of an annotation after `change`, until the page is read again. */
export function shownChange(change: AnnotationChange): Partial<AnnotationInfo> {
  const shown: Partial<AnnotationInfo> = {};
  if (change.opacity !== undefined) {
    shown.opacity = change.opacity;
  }
  if (change.color) {
    shown.color = change.color;
  }
  // Trimmed, as the engine saves them.
  if (change.text !== undefined) {
    shown.text = change.text.trim();
  }
  if (change.comment !== undefined) {
    shown.comment = change.comment.trim();
  }
  return shown;
}

/** What to say after a change to an annotation: "Moved the rectangle." */
export function changedMessage(noun: string, change: AnnotationChange, result: EditResult): string {
  if (change.text !== undefined) {
    return `Updated ${noun}.`;
  }
  if (change.comment !== undefined) {
    return change.comment.trim()
      ? `Saved the comment on ${noun}.`
      : `Removed the comment from ${noun}.`;
  }
  if (change.opacity !== undefined) {
    return `Set ${noun} to ${Math.round(change.opacity * 100)}% opacity.`;
  }
  if (change.color) {
    return `Changed the colour of ${noun}.`;
  }
  return (result.history.undoLabel ?? "").startsWith("Resize")
    ? `Resized ${noun}.`
    : `Moved ${noun}.`;
}

export function useAnnotations({ session, view }: WorkspaceContext) {
  const { mode, pick, applyEdit, setSelectedAnnot } = view;

  /** Pick a tool, or put it down if it's already picked. */
  function pickTool(tool: ToolId) {
    if (mode.kind === "draw" && mode.tool === tool) {
      pick();
      session.say("");
      return;
    }
    pick({ kind: "draw", tool });
    session.say(`${toolById(tool).hint}. Press Escape when you're done.`);
  }

  /** Pick the Select tool, or put it down. */
  function pickSelect() {
    if (mode.kind === "select") {
      pick();
      session.say("");
      return;
    }
    pick({ kind: "select" });
    session.say("Click an annotation to select it. Press Escape when you're done.");
  }

  /** Add an annotation; resolves to whether it was added. */
  async function add(spec: AnnotationSpec): Promise<boolean> {
    const { noun } = toolById(spec.kind);
    let added = false;
    await session.run(`add ${noun}`, async (pdf) => {
      const result = await pdf.addAnnotation(spec);
      applyEdit(result, `Added ${noun} to page ${spec.page + 1}.`);
      added = true;
    });
    return added;
  }

  function select(page: number, annotation: AnnotationInfo | null) {
    setSelectedAnnot(annotation ? { page, annotation } : null);
    if (!annotation) {
      return;
    }
    const can = [
      "drag to move it",
      annotation.canResize ? "drag its corner to resize it" : null,
      "press Delete to remove it",
    ].filter(Boolean);
    session.say(`Selected ${articled(annotation.label)}: ${can.join(", ")}.`);
  }

  function edit(page: number, annotation: AnnotationInfo, change: AnnotationChange) {
    const noun = `the ${annotation.label}`;
    void session.run(`change ${noun}`, async (pdf) => {
      const result = await pdf.editAnnotation(page, annotation.id, change);
      applyEdit(result, `${changedMessage(noun, change, result)} Undo with Ctrl+Z.`, {
        keepAnnotation: true,
      });
      // The layer reads the annotation again only once its page has redrawn. Until then the
      // Details panel would show the old values and put its controls back: an opacity slider
      // jumps back, and the next arrow key starts from there.
      const shown = shownChange(change);
      if (Object.keys(shown).length === 0) {
        return;
      }
      setSelectedAnnot((current) =>
        current && current.page === page && current.annotation.id === annotation.id
          ? { page, annotation: { ...current.annotation, ...shown } }
          : current,
      );
    });
  }

  function remove(page: number, annotation: AnnotationInfo) {
    const noun = `the ${annotation.label}`;
    void session.run(`delete ${noun}`, async (pdf) => {
      const result = await pdf.deleteAnnotation(page, annotation.id);
      applyEdit(result, `Deleted ${noun} from page ${page + 1}. Undo with Ctrl+Z.`);
    });
  }

  return { pickTool, pickSelect, add, select, edit, remove };
}
