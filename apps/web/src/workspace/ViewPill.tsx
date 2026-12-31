// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The bar over the pages: which page is shown, the zoom, dark pages, and finding text.

import { useEffect, useState } from "react";
import { Icon } from "../ui/icons";
import { percentToScale, scaleToPercent } from "../viewer/layout";
import { FindBox } from "./FindBox";
import type { Workspace } from "./useWorkspace";

const ZOOM_PRESETS = [50, 75, 100, 125, 150, 200, 300, 400];

/** Previous, next, and the page number, which can be typed. */
function PageNav({ ws }: { ws: Workspace }) {
  const { page, pageCount, goToPage, doc } = ws.view;
  const label = doc?.info.labels[page];
  const [typed, setTyped] = useState("1");
  useEffect(() => setTyped(String(page + 1)), [page]);
  return (
    <>
      <button
        type="button"
        className="tool icon"
        onClick={() => goToPage(page - 1)}
        disabled={page === 0}
        aria-label="Previous page"
        title="Previous page"
      >
        <Icon name="prev" />
      </button>
      <form
        className="page-nav"
        onSubmit={(e) => {
          e.preventDefault();
          const n = Number.parseInt(typed, 10);
          if (Number.isFinite(n)) {
            goToPage(n - 1);
          } else {
            setTyped(String(page + 1));
          }
        }}
      >
        <input
          aria-label="Page number"
          inputMode="numeric"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onBlur={() => setTyped(String(page + 1))}
          size={Math.max(2, String(pageCount).length)}
        />
        <span>
          <span className="visually-hidden">of </span>
          <span aria-hidden="true">/ </span>
          {pageCount}
          {label ? ` (${label})` : ""}
        </span>
      </form>
      <button
        type="button"
        className="tool icon"
        onClick={() => goToPage(page + 1)}
        disabled={page >= pageCount - 1}
        aria-label="Next page"
        title="Next page"
      >
        <Icon name="next" />
      </button>
    </>
  );
}

function ZoomControls({ ws }: { ws: Workspace }) {
  const { zoom, setZoom, scale, zoomBy } = ws.view;
  return (
    <>
      <button
        type="button"
        className="tool icon wide-only"
        onClick={() => zoomBy(-1)}
        aria-label="Zoom out"
        title="Zoom out (Ctrl+-)"
        aria-keyshortcuts="Control+-"
      >
        <Icon name="minus" />
      </button>
      <select
        aria-label="Zoom"
        value={zoom.mode}
        onChange={(e) => {
          const v = e.target.value;
          if (v === "fit-width" || v === "fit-page") {
            setZoom({ mode: v, scale });
          } else if (v !== "custom") {
            setZoom({ mode: "custom", scale: percentToScale(Number(v)) });
          }
        }}
      >
        <option value="fit-width">Fit width</option>
        <option value="fit-page">Fit page</option>
        <option value="custom" hidden>
          {scaleToPercent(scale)}%
        </option>
        {ZOOM_PRESETS.map((p) => (
          <option key={p} value={p}>
            {p}%
          </option>
        ))}
      </select>
      <button
        type="button"
        className="tool icon wide-only"
        onClick={() => zoomBy(1)}
        aria-label="Zoom in"
        title="Zoom in (Ctrl++)"
        aria-keyshortcuts="Control++"
      >
        <Icon name="plus" />
      </button>
    </>
  );
}

export function ViewPill({ ws }: { ws: Workspace }) {
  const { app, find } = ws;
  return (
    <div className="view-pill" role="toolbar" aria-label="View">
      <PageNav ws={ws} />
      <span className="divider wide-only" />
      <ZoomControls ws={ws} />
      <button
        type="button"
        className="tool icon wide-only"
        onClick={ws.toggleDarkPages}
        aria-label="Dark pages"
        aria-pressed={app.darkPages}
        title="Dark pages: light text on dark paper (Ctrl+Shift+L)"
        aria-keyshortcuts="Control+Shift+L Meta+Shift+L"
      >
        <Icon name="moon" />
      </button>
      <span className="divider" />
      {find.open ? (
        <FindBox ws={ws} />
      ) : (
        <button
          type="button"
          className="tool icon"
          data-tour="search"
          onClick={find.openBox}
          aria-label="Find in document"
          aria-keyshortcuts="Control+F"
          title="Find words in this PDF"
        >
          <Icon name="search" />
        </button>
      )}
    </div>
  );
}
