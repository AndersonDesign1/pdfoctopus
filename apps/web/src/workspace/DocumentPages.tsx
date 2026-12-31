// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The document itself: the page list, the bar over the pages, and the pages.

import type { KeyboardEvent } from "react";
import type { OpenDocument } from "../session/documentSession";
import { useTabName } from "../ui/tabScope";
import { EMPTY_SELECTION, selectAll } from "../viewer/selection";
import { Thumbnails } from "../viewer/Thumbnails";
import { Viewer } from "../viewer/Viewer";
import { PageOverlay } from "./PageOverlay";
import type { Workspace } from "./useWorkspace";
import { ViewPill } from "./ViewPill";

export function DocumentPages({ ws, doc }: { ws: Workspace; doc: OpenDocument }) {
  const tabName = useTabName();
  const { app, view, pages, forms, find, stamps } = ws;
  const { locked, pageCount, setSelection, selectedAnnot, textDraft } = view;

  function onListKey(e: KeyboardEvent) {
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      if (!locked && view.targets.length < pageCount) {
        pages.remove();
      }
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setSelection(selectAll(pageCount));
    } else if (e.key === "Escape") {
      setSelection(EMPTY_SELECTION);
    }
  }

  return (
    // Keyed by document, so a newly opened file starts with fresh views and caches.
    <div className="workspace" key={doc.id}>
      {app.sidebar && (
        <Thumbnails
          pages={doc.info.pages}
          labels={doc.info.labels}
          renderer={doc.renderer}
          dark={app.darkPages}
          current={view.page}
          selected={view.selection.pages}
          onClickPage={pages.clickThumbnail}
          onMovePages={locked ? undefined : pages.dropBefore}
          onShowPage={view.goToPage}
          onKeyDown={onListKey}
        />
      )}
      <div className="view-area">
        <ViewPill ws={ws} />
        <Viewer
          ref={view.viewer}
          id={tabName("pdfo-document")}
          pages={doc.info.pages}
          labels={doc.info.labels}
          renderer={doc.renderer}
          dark={app.darkPages}
          zoom={view.zoom}
          onZoomChange={view.setZoom}
          onScaleChange={view.setScale}
          onCurrentPageChange={view.setPage}
          hits={find.hits}
          currentHit={find.currentHit}
          onPageClick={view.pending && !view.busy ? stamps.moveTo : undefined}
          // A draft, or the selection (so it stays up to date), keeps its page loaded.
          keepPage={view.draftPage ?? forms.draftPage ?? selectedAnnot?.page ?? textDraft?.page}
          renderPageOverlay={(index, scale) => (
            <PageOverlay
              ws={ws}
              index={index}
              scale={scale}
              size={doc.info.pages[index] ?? { width: 1, height: 1 }}
            />
          )}
        />
      </div>
    </div>
  );
}
