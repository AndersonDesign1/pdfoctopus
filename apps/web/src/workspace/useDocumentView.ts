// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What's shown of the document and what's picked in it: the page, the zoom, the pages and the
// annotation selected, the tool in use, and what's half done on the page. The other hooks here
// build on this one.

import type { AnnotationInfo, EditResult, NewFieldKind, StampKind } from "@pdfoctopus/core";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ToolId } from "../annotate/tools";
import type { DocumentSession } from "../session/documentSession";
import { useObserved } from "../session/observable";
import type { CertificateChoice } from "../sign/CertificatePanel";
import type { PageRect } from "../sign/ink";
import type { ChosenStamp } from "../sign/StampDialog";
import type { StampImage } from "../sign/stampImage";
import type { TextDraft } from "../textedit/TextEditLayer";
import { isChanged } from "../textedit/TextEditLayer";
import { stepZoom } from "../viewer/layout";
import type { Selection } from "../viewer/selection";
import { clampSelection, EMPTY_SELECTION, targetPages } from "../viewer/selection";
import type { ViewerHandle, Zoom } from "../viewer/Viewer";

/** The tool in use: what a click or a drag on a page does. */
export type Mode =
  /** None: a click fills in the form, if there is one. */
  | { kind: "none" }
  /** Dragging draws with this annotation tool. */
  | { kind: "draw"; tool: ToolId }
  /** Clicking an annotation selects it. */
  | { kind: "select" }
  /** Clicking a line of text edits it. */
  | { kind: "text" }
  /** Dragging adds a field of this kind, or ("edit") clicking a field changes it. */
  | { kind: "form"; tool: NewFieldKind | "edit" };
const NO_MODE: Mode = { kind: "none" };

/** A signature, initials or date being positioned on a page, before it's applied. */
export interface PendingStamp {
  kind: StampKind | "stamp" | "certificate";
  /** The picture shown while placing it (and, except for text stamps, what's added). */
  image: StampImage;
  page: number;
  rect: PageRect;
  /** What the stamp says, when it's text (the date). */
  text?: string;
  /** For a text stamp: what it says, drawn by the engine as vector graphics. */
  textStamp?: Pick<ChosenStamp, "text" | "detail" | "color">;
  /** For a digital signature: the digital ID to sign with, and the reason and location. */
  certificate?: CertificateChoice;
}

export interface EditOptions {
  select?: Selection;
  scrollTo?: number;
  /**
   * The selected annotation stays selected: it's the selection's own change, after which its
   * layer reports where it is now.
   */
  keepAnnotation?: boolean;
}

export function useDocumentView(session: DocumentSession) {
  const state = useObserved(session);
  const { doc, busy } = state;
  const viewer = useRef<ViewerHandle>(null);
  const [selection, setSelection] = useState<Selection>(EMPTY_SELECTION);
  const [zoom, setZoom] = useState<Zoom>({ mode: "fit-width", scale: 1 });
  const [scale, setScale] = useState(1);
  const [shownPage, setPage] = useState(0);
  const [mode, setMode] = useState<Mode>(NO_MODE);
  /** The selected annotation and its page, if any. */
  const [selectedAnnot, setSelectedAnnot] = useState<{
    page: number;
    annotation: AnnotationInfo;
  } | null>(null);
  /**
   * The page where a note or text box is being typed, if any. Other edits (and drawing on other
   * pages, and saving) wait for it, and its page stays loaded even when scrolled away.
   */
  const [draftPage, setDraftPage] = useState<number | null>(null);
  /**
   * The line being edited and the text typed so far, with its page, which stays loaded until
   * the edit is applied or cancelled (scrolling it away would otherwise lose the text).
   */
  const [textDraft, setTextDraft] = useState<(TextDraft & { page: number }) | null>(null);
  /** A stamp being positioned. Page tools wait until it's applied or cancelled. */
  const [pending, setPending] = useState<PendingStamp>();

  const pageCount = doc?.info.pageCount ?? 0;
  // An edit can take away the page that was shown.
  const page = Math.min(shownPage, Math.max(0, pageCount - 1));
  /** The latest page, for work that finishes after a wait (reading a picture). */
  const pageRef = useRef(page);
  pageRef.current = page;

  const drafting = draftPage !== null;
  /** Something half done on the page, which another tool or dialog would sweep away. */
  const adding = drafting || textDraft !== null || pending !== undefined;
  const textUnapplied = textDraft !== null && isChanged(textDraft);
  useEffect(
    () => session.setDrafts({ adding, text: textUnapplied }),
    [session, adding, textUnapplied],
  );

  /** Pick a tool, putting down the last one and letting go of what was selected with it. */
  const pick = useCallback((next: Mode = NO_MODE) => {
    setMode(next);
    setSelectedAnnot(null);
    if (next.kind !== "text") {
      setTextDraft(null);
    }
  }, []);

  /** A page to scroll to once the viewer has the edited document. */
  const pendingScroll = useRef<number | null>(null);
  useEffect(() => {
    if (!doc || pendingScroll.current === null) {
      return;
    }
    const target = pendingScroll.current;
    pendingScroll.current = null;
    // After the viewer has laid out the new pages.
    requestAnimationFrame(() => viewer.current?.scrollToPage(target));
  }, [doc]);

  /** Show the edited document. */
  function applyEdit(result: EditResult, message: string, options: EditOptions = {}): void {
    if (!session.doc) {
      return;
    }
    session.showEdit(result, message);
    // A selected annotation may have moved or gone (undo, page edits): let go of it.
    if (!options.keepAnnotation) {
      setSelectedAnnot(null);
    }
    // A line being edited may have moved or changed; its layer starts afresh anyway.
    setTextDraft(null);
    const count = result.info.pageCount;
    setSelection((now) => options.select ?? clampSelection(now, count));
    setPage((now) => Math.min(now, count - 1));
    if (options.scrollTo !== undefined) {
      pendingScroll.current = Math.min(options.scrollTo, count - 1);
    }
  }

  const goToPage = useCallback(
    (index: number) => {
      if (pageCount) {
        viewer.current?.scrollToPage(Math.min(pageCount - 1, Math.max(0, index)));
      }
    },
    [pageCount],
  );
  const zoomBy = useCallback(
    (direction: 1 | -1) => setZoom({ mode: "custom", scale: stepZoom(scale, direction) }),
    [scale],
  );

  return {
    state,
    doc,
    busy,
    viewer,
    pageCount,
    page,
    pageRef,
    setPage,
    goToPage,
    zoom,
    setZoom,
    scale,
    setScale,
    zoomBy,
    selection,
    setSelection,
    /** The pages the page tools work on: the ones selected, or the one shown. */
    targets: targetPages(selection, page),
    mode,
    pick,
    selectedAnnot,
    setSelectedAnnot,
    draftPage,
    setDraftPage,
    drafting,
    textDraft,
    setTextDraft,
    textUnapplied,
    pending,
    setPending,
    adding,
    /** Page tools and saving wait while a stamp is being placed or a note typed. */
    locked: busy || pending !== undefined || drafting,
    applyEdit,
  };
}

export type DocumentView = ReturnType<typeof useDocumentView>;
