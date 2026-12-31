// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The bar at the top: the file's name, finding an action, undo, the More menu and Save; or,
// with nothing open, the app's name and Open.

import type { OpenDocument } from "../session/documentSession";
import { Icon, Octopus } from "../ui/icons";
import { useTabName } from "../ui/tabScope";
import { MoreMenu } from "./MoreMenu";
import { ThemeButton } from "./ThemeButton";
import type { Workspace } from "./useWorkspace";

/** Shortcuts read ⌘K on a Mac and Ctrl K elsewhere. */
const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

function FindActionButton({ ws }: { ws: Workspace }) {
  const { view, dialogs } = ws;
  const { doc } = view;
  return (
    <button
      type="button"
      className={doc ? "find-action" : "tool icon"}
      data-tour="actions"
      disabled={view.drafting || view.textDraft !== null}
      onClick={() => dialogs.open({ kind: "commands" })}
      // With the words showing, they are its name (the shortcut is shown, not read).
      aria-label={doc ? undefined : "Find an action"}
      title="Every tool in one search: type what you want to do"
      aria-keyshortcuts="Control+K Meta+K"
    >
      <Icon name="search" size={18} />
      {doc && (
        <>
          <span className="find-action-text">Find an action</span>
          <span className="find-action-keys" aria-hidden="true">
            {MAC ? "⌘K" : "Ctrl K"}
          </span>
        </>
      )}
    </button>
  );
}

function HistoryButton({ ws, which }: { ws: Workspace; which: "undo" | "redo" }) {
  const { locked, state } = ws.view;
  const undo = which === "undo";
  const can = undo ? state.history.canUndo : state.history.canRedo;
  const what = undo ? state.history.undoLabel : state.history.redoLabel;
  const name = undo ? "Undo" : "Redo";
  return (
    <button
      type="button"
      className="tool icon"
      disabled={locked || !can}
      onClick={() => ws.undoOrRedo(which)}
      aria-keyshortcuts={undo ? "Control+Z" : "Control+Y"}
      aria-label={what ? `${name} ${what}` : name}
      title={what ? `${name} ${what}` : `Nothing to ${which}`}
    >
      <Icon name={which} />
    </button>
  );
}

function SaveButton({ ws }: { ws: Workspace }) {
  return (
    <button
      type="button"
      className="button save-button"
      data-tour="save"
      disabled={ws.view.locked}
      onClick={() => ws.save()}
      title="Save your changes to the file"
      aria-keyshortcuts="Control+S"
    >
      Save
      {ws.view.state.dirty && (
        <span className="unsaved-dot">
          <span aria-hidden="true">•</span>
          <span className="visually-hidden">(unsaved changes)</span>
        </span>
      )}
    </button>
  );
}

function PictureInput({ ws }: { ws: Workspace }) {
  return (
    <input
      ref={ws.pictureInput}
      className="visually-hidden"
      type="file"
      accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif"
      tabIndex={-1}
      aria-hidden="true"
      onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (file) {
          void ws.stamps.placePicture(file);
        }
      }}
    />
  );
}

function StartEnd({ ws }: { ws: Workspace }) {
  return (
    <div className="bar-end">
      <FindActionButton ws={ws} />
      <ThemeButton app={ws.app} />
      <button
        type="button"
        className="button"
        disabled={ws.view.busy}
        onClick={() => ws.app.chooseFile()}
      >
        Open a PDF
      </button>
    </div>
  );
}

function DocumentEnd({ ws }: { ws: Workspace }) {
  return (
    <div className="bar-end">
      <FindActionButton ws={ws} />
      <HistoryButton ws={ws} which="undo" />
      {/* On wide screens these sit in the bar; on narrow ones they're under More. */}
      <span className="wide-bar">
        <HistoryButton ws={ws} which="redo" />
        <ThemeButton app={ws.app} />
        <button
          type="button"
          className="tool icon"
          onClick={() => ws.setTouring(true)}
          aria-label="Show the tour"
          title="A short walk through the app"
        >
          <Icon name="help" />
        </button>
      </span>
      <MoreMenu ws={ws} />
      <SaveButton ws={ws} />
    </div>
  );
}

/** Whether the document is saved, and when that was. */
function docState({ autosave, view }: Workspace, doc: OpenDocument): string {
  const { dirty, signatures } = view.state;
  if (dirty) {
    // It doesn't save this one by itself (session/autosave.ts).
    const waits = autosave && (signatures || !doc.saveTarget);
    return waits ? "Unsaved changes: press Save" : "Unsaved changes";
  }
  return doc.savedAt === undefined
    ? "No unsaved changes"
    : `Saved at ${new Date(doc.savedAt).toLocaleTimeString(undefined, { timeStyle: "short" })}`;
}

export function TopBar({ ws }: { ws: Workspace }) {
  const tabName = useTabName();
  const { app, view } = ws;
  const { doc } = view;
  return (
    <header className="app-header">
      <div className="toolbar" role="toolbar" aria-label="Document">
        <div className="bar-start">
          {doc && (
            <button
              type="button"
              className="tool icon"
              aria-pressed={app.sidebar}
              aria-controls={app.sidebar ? tabName("pdfo-thumbs") : undefined}
              onClick={app.toggleSidebar}
              aria-label="Pages"
              title="Show or hide page thumbnails"
            >
              <Icon name="sidebar" />
            </button>
          )}
          <h1 className="brand">
            <Octopus />
            <span className={doc ? "visually-hidden" : undefined}>PDFoctopus</span>
          </h1>
          {doc && (
            <p className="doc-title">
              <span className="doc-name" title={doc.fileName}>
                {doc.fileName}
              </span>
              <span className="doc-state" aria-hidden="true">
                {docState(ws, doc)}
              </span>
            </p>
          )}
        </div>
        {doc ? <DocumentEnd ws={ws} /> : <StartEnd ws={ws} />}
      </div>
      {doc && <PictureInput ws={ws} />}
    </header>
  );
}
