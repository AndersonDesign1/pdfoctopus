// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The keyboard, wherever the focus is. Each group below takes the key or leaves it to the next.

import { useEffect, useRef } from "react";
import { arrowDelta, moveBox, sameBox } from "../annotate/edit";
import { placementKey } from "../sign/ink";
import { dialogOpen } from "../ui/tabScope";
import type { Workspace } from "./useWorkspace";

/** True when a key press is meant for a text field rather than the app. */
function typingInField(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

const hasMod = (e: KeyboardEvent) => e.ctrlKey || e.metaKey;

/** Takes the key and says so by returning true; false leaves it to the next group. */
type KeyGroup = (e: KeyboardEvent, ws: Workspace) => boolean;

const isPrint = (e: KeyboardEvent) =>
  hasMod(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "p";

/** Open a file, find an action: with or without a document. */
const appKeys: KeyGroup = (e, { app, view, dialogs }) => {
  if (!hasMod(e)) {
    return false;
  }
  const key = e.key.toLowerCase();
  if (key === "o") {
    e.preventDefault();
    app.chooseFile();
    return true;
  }
  if (isPrint(e)) {
    if (view.doc && !view.locked) {
      dialogs.open({ kind: "print" });
    }
    return true;
  }
  if (key === "k" && !view.drafting && view.textDraft === null) {
    e.preventDefault();
    dialogs.open({ kind: "commands" });
    return true;
  }
  return false;
};

/**
 * The keys browsers have for their own tabs. They never reach a page in a browser tab; in the
 * desktop app, or installed as an app, they're for the documents.
 */
const tabKeys: KeyGroup = (e, { app, session }) => {
  if (!e.ctrlKey && !(e.metaKey && e.key !== "Tab")) {
    return false;
  }
  const { tabs } = app;
  const key = e.key.toLowerCase();
  if (key === "tab") {
    tabs.step(e.shiftKey ? -1 : 1);
  } else if (key === "w" && !e.shiftKey) {
    // With nothing open in the only tab, it's the window that closes.
    if (!session.doc && tabs.state.tabs.length === 1) {
      return false;
    }
    void tabs.close(session);
  } else if (key === "t" && !e.shiftKey) {
    tabs.addEmpty();
  } else {
    return false;
  }
  e.preventDefault();
  return true;
};

/** Escape: the first lets go of the selection, the next puts the tool down. */
const escapeKey: KeyGroup = (e, { session, view }) => {
  if (e.key !== "Escape" || view.mode.kind === "none" || view.drafting || typingInField(e.target)) {
    return false;
  }
  if (view.selectedAnnot) {
    view.setSelectedAnnot(null);
  } else {
    view.pick();
  }
  session.say("");
  return true;
};

/**
 * Delete and the arrows work on the selected annotation wherever the focus is (it's lost for a
 * moment while the page is redrawn after each change).
 */
const selectionKeys: KeyGroup = (e, { view, annotations }) => {
  const { selectedAnnot, doc, busy } = view;
  if (!selectedAnnot || !doc || view.drafting || hasMod(e) || typingInField(e.target)) {
    return false;
  }
  const { page, annotation } = selectedAnnot;
  if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault();
    if (!busy) {
      annotations.remove(page, annotation);
    }
    return true;
  }
  const nudge = e.altKey ? null : arrowDelta(e.key, e.shiftKey);
  if (!nudge) {
    return false;
  }
  e.preventDefault();
  const size = doc.info.pages[page];
  const rect = size && moveBox(annotation.rect, nudge[0], nudge[1], size);
  if (rect && !busy && !sameBox(rect, annotation.rect)) {
    annotations.edit(page, annotation, { rect });
  }
  return true;
};

/**
 * While a stamp is being placed, its keys work wherever the focus is, even when its page has
 * scrolled out of view. Enter on a button is that button's own click.
 */
const placementKeys: KeyGroup = (e, { view, stamps }) => {
  const { pending, busy } = view;
  if (!pending || hasMod(e) || e.altKey || typingInField(e.target)) {
    return false;
  }
  const size = view.doc?.info.pages[pending.page];
  const enterOnButton = e.key === "Enter" && e.target instanceof HTMLButtonElement;
  const action =
    size && !enterOnButton ? placementKey(e.key, e.shiftKey, pending.rect, size) : null;
  if (!action) {
    return false;
  }
  e.preventDefault();
  if (action.type === "change") {
    view.setPending({ ...pending, rect: action.rect });
  } else if (!busy) {
    (action.type === "apply" ? stamps.apply : stamps.cancel)();
  }
  return true;
};

/** Save, undo, redo: not over something half done on the page, which isn't in the file yet. */
const editKeys: KeyGroup = (e, ws) => {
  const { view, stamps } = ws;
  const key = e.key.toLowerCase();
  if (!hasMod(e)) {
    return false;
  }
  if (key === "s") {
    e.preventDefault();
    if (!view.pending && !view.drafting) {
      ws.save(e.shiftKey);
    }
    return true;
  }
  if ((key !== "z" && key !== "y") || typingInField(e.target)) {
    return false;
  }
  e.preventDefault();
  if (!view.pending) {
    if (!view.drafting) {
      ws.undoOrRedo(key === "y" || e.shiftKey ? "redo" : "undo");
    }
  } else if (!view.busy) {
    // Undo while placing a stamp means "never mind the stamp" (unless it's being applied).
    stamps.cancel();
  }
  return true;
};

const viewKeys: KeyGroup = (e, ws) => {
  if (!hasMod(e)) {
    return false;
  }
  const { view } = ws;
  const key = e.key.toLowerCase();
  if (key === "l" && e.shiftKey) {
    ws.toggleDarkPages();
  } else if (key === "f") {
    ws.find.openBox();
  } else if (key === "=" || key === "+") {
    view.zoomBy(1);
  } else if (key === "-") {
    view.zoomBy(-1);
  } else if (key === "0") {
    view.setZoom({ mode: "fit-width", scale: view.scale });
  } else {
    return false;
  }
  e.preventDefault();
  return true;
};

/** Home, End and the arrows turn pages (the arrows unless there's something to scroll to). */
const pageKeys: KeyGroup = (e, { view }) => {
  if (hasMod(e) || e.altKey || typingInField(e.target)) {
    return false;
  }
  const { page, pageCount } = view;
  const sideways = e.key === "ArrowLeft" || e.key === "ArrowRight";
  if (sideways && view.viewer.current?.canScrollHorizontally()) {
    return false;
  }
  const to: Record<string, number> = {
    Home: 0,
    End: pageCount - 1,
    ArrowRight: page + 1,
    ArrowLeft: page - 1,
  };
  const target = Object.hasOwn(to, e.key) ? to[e.key] : undefined;
  if (target === undefined) {
    return false;
  }
  e.preventDefault();
  view.goToPage(target);
  return true;
};

const DOCUMENT_KEYS: readonly KeyGroup[] = [
  escapeKey,
  selectionKeys,
  placementKeys,
  editKeys,
  viewKeys,
  pageKeys,
];

export function useShortcuts(workspace: Workspace): void {
  const latest = useRef(workspace);
  latest.current = workspace;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ws = latest.current;
      if (e.defaultPrevented) {
        return; // Used already by what has the focus: a row of tabs, say.
      }
      if (isPrint(e)) {
        e.preventDefault(); // Always, or the browser prints the app's own window.
      }
      // No shortcuts while a dialog is open: it has the user's attention (and its own keys).
      if (dialogOpen() || ws.dialogs.current || appKeys(e, ws) || tabKeys(e, ws) || !ws.view.doc) {
        return;
      }
      DOCUMENT_KEYS.some((group) => group(e, ws));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
