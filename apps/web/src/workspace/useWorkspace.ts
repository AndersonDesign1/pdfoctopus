// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Everything one document's workspace can do, put together from the hooks of each job. The
// components take it whole.

import type { CreateSpec, HistoryState } from "@pdfoctopus/core";
import { isFatalEngineError } from "@pdfoctopus/core";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Job } from "../jobs";
import type { DocumentSession } from "../session/documentSession";
import { messageOf } from "../session/messages";
import { useObserved } from "../session/observable";
import { saveDocument } from "../session/saving";
import type { AppShell } from "../shell/appShell";
import { useStuck } from "../ui/stuck";
import { tourSeen } from "../ui/tourSeen";
import { EMPTY_SELECTION } from "../viewer/selection";
import type { WorkspaceContext } from "./context";
import { useDialogs } from "./dialogs";
import { useAnnotations } from "./useAnnotations";
import { useCompress } from "./useCompress";
import type { DocumentView, Mode } from "./useDocumentView";
import { useDocumentView } from "./useDocumentView";
import { useExport } from "./useExport";
import { useFind } from "./useFind";
import { useForms } from "./useForms";
import { usePageTools } from "./usePageTools";
import { usePrinting } from "./usePrinting";
import { useProtect } from "./useProtect";
import { useStamping } from "./useStamping";
import { useTextEditing } from "./useTextEditing";

/** What the tool in use is, as text: a change of it counts as getting somewhere. */
function modeName(mode: Mode): string {
  return "tool" in mode ? `${mode.kind} ${mode.tool}` : mode.kind;
}

/** Tells screen readers which page is shown, and how many are selected. */
function useAnnouncement({ doc, page, pageCount, selection }: DocumentView): string {
  const [announcement, setAnnouncement] = useState("");
  const label = doc?.info.labels[page];
  const docId = doc?.id;
  // Once scrolling settles, rather than every page scrolled past. Not when a file is opened:
  // the status line says what happened then.
  const announcedDoc = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (docId === undefined || !pageCount) {
      return;
    }
    if (announcedDoc.current !== docId) {
      announcedDoc.current = docId;
      return;
    }
    const text = `Page ${page + 1} of ${pageCount}${label ? ` (${label})` : ""}`;
    const timer = setTimeout(() => setAnnouncement(text), 500);
    return () => clearTimeout(timer);
  }, [docId, page, pageCount, label]);

  const selected = selection.pages.length;
  const lastSelected = useRef(0);
  useEffect(() => {
    const before = lastSelected.current;
    lastSelected.current = selected;
    if (selected === before) {
      return;
    }
    setAnnouncement(
      selected > 0 ? `${selected} page${selected === 1 ? "" : "s"} selected` : "No pages selected",
    );
  }, [selected]);
  return announcement;
}

export function useWorkspace(app: AppShell, session: DocumentSession) {
  const view = useDocumentView(session);
  const dialogs = useDialogs();
  const context: WorkspaceContext = { app, session, view, dialogs };
  const { state, doc, pick } = view;
  const { on: autosave } = useObserved(app.autosave);

  /** Switch jobs, putting down any tool from the last one; false when it can't now. */
  function pickJob(next: Job): boolean {
    if (next === state.job) {
      return true;
    }
    // A note, text box, text edit or stamp being placed would go with its tool: finish it first.
    if (view.adding) {
      session.say("Finish or cancel what you're adding first.");
      return false;
    }
    if (view.mode.kind !== "none") {
      pick();
      session.say("");
    }
    session.pickJob(next);
    return true;
  }

  const pages = usePageTools(context);
  const stamps = useStamping(context);
  const annotations = useAnnotations(context);
  const text = useTextEditing(context);
  const forms = useForms(context);
  const protect = useProtect(context);
  const compress = useCompress(context);
  const exports = useExport(context);
  const printing = usePrinting(context);
  const find = useFind(context, () => pickJob("protect"));

  /** The Details panel, for the selected annotation. It goes with the selection. */
  const [details, setDetails] = useState(false);
  useEffect(() => {
    if (!view.selectedAnnot) {
      setDetails(false);
    }
  }, [view.selectedAnnot]);

  // The very first file opened shows the tour.
  const [touring, setTouring] = useState(false);
  const docId = doc?.id;
  useEffect(() => {
    if (docId !== undefined && !tourSeen()) {
      setTouring(true);
    }
  }, [docId]);

  // "Need a hand?" when someone seems stuck: an edit, a new job or a tool counts as progress.
  const [stuck, notStuck] = useStuck(
    !!doc && !touring && dialogs.current?.kind !== "commands",
    `${state.editVersion}:${state.job}:${modeName(view.mode)}:${view.page}`,
  );

  function undoOrRedo(which: "undo" | "redo") {
    const { history } = state;
    if (!(which === "undo" ? history.canUndo : history.canRedo)) {
      return;
    }
    const label = which === "undo" ? history.undoLabel : history.redoLabel;
    void session.run(which, async (pdf) => {
      const result: { info: NonNullable<typeof doc>["info"]; history: HistoryState } | null =
        await (which === "undo" ? pdf.undo() : pdf.redo());
      if (result) {
        view.applyEdit(
          result,
          `${which === "undo" ? "Undone" : "Redone"}: ${label ?? "last change"}.`,
          { select: EMPTY_SELECTION },
        );
      }
    });
  }

  function toggleDarkPages() {
    app.setDarkPages(!app.darkPages);
    session.say(app.darkPages ? "Dark pages off." : "Dark pages on.");
  }

  /** Saving by itself, on or off, and what that means for this document. */
  function toggleAutosave() {
    app.autosave.toggle();
    if (!app.autosave.state.on) {
      session.say("Changes wait for you to press Save again.");
    } else if (state.signatures) {
      session.say("Changes save by themselves now, but not to this file: it's signed. Press Save.");
    } else if (doc?.saveTarget) {
      session.say("Changes save by themselves now, a few seconds after you make them.");
    } else {
      session.say("Changes save by themselves now, once you've saved this document yourself.");
    }
  }

  /** Make a new PDF, and open it. */
  async function create(spec: CreateSpec, name: string) {
    const bytes = await session.exclusive(async () => {
      try {
        return await session.engine().createPdf(spec);
      } catch (err) {
        if (isFatalEngineError(err)) {
          session.reportError("make the PDF", err);
        } else {
          dialogs.change("create", { error: messageOf(err) });
        }
      }
    });
    if (bytes) {
      dialogs.close("create");
      const file = new File([bytes as BlobPart], `${name}.pdf`, { type: "application/pdf" });
      await app.tabs.open({ file, fresh: true });
    }
  }

  /** The hidden file picker for a picture to put on the page. */
  const pictureInput = useRef<HTMLInputElement>(null);

  return {
    ...context,
    pickJob,
    pages,
    stamps,
    annotations,
    text,
    forms,
    protect,
    compress,
    exports,
    printing,
    find,
    details: details && view.selectedAnnot !== null,
    setDetails,
    touring,
    setTouring,
    stuck,
    notStuck,
    announcement: useAnnouncement(view),
    undoOrRedo,
    toggleDarkPages,
    /** Whether documents save by themselves. */
    autosave,
    toggleAutosave,
    create,
    save: useCallback((as = false) => void saveDocument(session, as), [session]),
    pictureInput,
    choosePicture: () => pictureInput.current?.click(),
  };
}

export type Workspace = ReturnType<typeof useWorkspace>;
