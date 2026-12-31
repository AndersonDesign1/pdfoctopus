// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One document and everything around it, or the start screen while there's none. What belongs to
// the document and must outlast this component is in its session (session/documentSession.ts).

import { lazy, Suspense } from "react";
import type { DocumentSession } from "../session/documentSession";
import type { AppShell } from "../shell/appShell";
import { UpdateNotice } from "../shell/UpdateNotice";
import { updateShowing } from "../shell/useUpdates";
import { SignatureBanner } from "../signatures/SignaturesPanel";
import { Details } from "../ui/Details";
import { LazyBoundary } from "../ui/LazyBoundary";
import { Toast } from "../ui/Toast";
import { findInTab, useTabName } from "../ui/tabScope";
import { useQuiet, WelcomePopups } from "../welcome/WelcomePopups";
import { Dock } from "./Dock";
import { DocumentPages } from "./DocumentPages";
import { Notices } from "./Notices";
import { OpenDialog } from "./OpenDialog";
import { OpeningDialogs } from "./OpeningDialogs";
import { StartScreen } from "./StartScreen";
import { TopBar } from "./TopBar";
import { useFileDrop } from "./useFileDrop";
import { useShortcuts } from "./useShortcuts";
import type { Workspace } from "./useWorkspace";
import { useWorkspace } from "./useWorkspace";

/** The first-run tour, with its styles, loaded only when it opens. */
const Tour = lazy(() => import("../ui/Tour").then((m) => ({ default: m.Tour })));
const StuckHelp = lazy(() => import("../ui/StuckHelp").then((m) => ({ default: m.StuckHelp })));

function DetailsPanel({ ws }: { ws: Workspace }) {
  const { view, annotations } = ws;
  if (!view.selectedAnnot || !ws.details) {
    return null;
  }
  const { page, annotation } = view.selectedAnnot;
  return (
    <Details
      key={`${page}-${annotation.id}`}
      annotation={annotation}
      page={page}
      busy={view.busy}
      onEdit={(change) => annotations.edit(page, annotation, change)}
      onDelete={() => annotations.remove(page, annotation)}
      onClose={() => {
        ws.setDetails(false);
        findInTab(".pdfo-selection-box")?.focus();
      }}
    />
  );
}

/** "Need a hand?" */
function StuckOffer({ ws }: { ws: Workspace }) {
  // An update's card has the same corner.
  if (!ws.stuck || updateShowing(ws.app.updates)) {
    return null;
  }
  return (
    <LazyBoundary onError={ws.notStuck}>
      <Suspense fallback={null}>
        <StuckHelp
          job={ws.view.state.job}
          onFind={() => {
            ws.notStuck();
            ws.dialogs.open({ kind: "commands" });
          }}
          onTour={() => {
            ws.notStuck();
            ws.setTouring(true);
          }}
          onClose={ws.notStuck}
        />
      </Suspense>
    </LazyBoundary>
  );
}

function FirstTour({ ws }: { ws: Workspace }) {
  if (!ws.touring) {
    return null;
  }
  return (
    <LazyBoundary
      onError={() => {
        ws.setTouring(false);
        ws.session.alert("Could not load the tour. Check your connection and try again.");
      }}
    >
      <Suspense fallback={null}>
        <Tour onClose={() => ws.setTouring(false)} />
      </Suspense>
    </LazyBoundary>
  );
}

export function DocumentWorkspace({ app, session }: { app: AppShell; session: DocumentSession }) {
  const tabName = useTabName();
  const ws = useWorkspace(app, session);
  useShortcuts(ws);
  const drop = useFileDrop(ws);
  const quiet = useQuiet(ws);
  const { doc, state } = ws.view;
  return (
    <>
      <a className="skip-link" href={`#${tabName(doc ? "pdfo-document" : "pdfo-main")}`}>
        {doc ? "Skip to the document" : "Skip to the main content"}
      </a>
      <TopBar ws={ws} />
      <Notices ws={ws} />
      {doc && state.signatures && (
        <SignatureBanner
          state={state.signatures}
          onShow={() => ws.dialogs.open({ kind: "signatures" })}
        />
      )}
      {/* After the signature bar, so a message never covers its button. */}
      <div className="toast-place">
        <Toast message={state.message} />
      </div>
      <main className={doc ? "app-main" : "app-main empty"} id={tabName("pdfo-main")} tabIndex={-1}>
        {doc && <DocumentPages ws={ws} doc={doc} />}
        {!doc &&
          (state.opening ? (
            <h1 className="tab-opening">Opening {state.opening}…</h1>
          ) : (
            <StartScreen ws={ws} />
          ))}
        {doc && (
          <>
            <DetailsPanel ws={ws} />
            <Dock ws={ws} />
            <StuckOffer ws={ws} />
          </>
        )}
        <UpdateNotice updates={app.updates} quiet={quiet} />
      </main>
      {doc && <FirstTour ws={ws} />}
      {drop && (
        <div className="drop-overlay" aria-hidden="true">
          {app.dropHint(drop.picture)}
        </div>
      )}
      <OpeningDialogs ws={ws} />
      <OpenDialog ws={ws} />
      <WelcomePopups ws={ws} quiet={quiet} />
    </>
  );
}
