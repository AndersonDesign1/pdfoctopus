// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The strip under the top bar: the engine loading, recovered work, and new versions.

import type { LoadProgress } from "@pdfoctopus/core";
import { updateMessage } from "../desktopUpdate";
import { engineLoadMessage } from "../offline";
import { RecoveryNotice } from "../recovery/RecoveryNotice";
import { useObserved } from "../session/observable";
import { UpdateNotice } from "../shell/UpdateNotice";
import type { Workspace } from "./useWorkspace";

const MB = 1024 * 1024;

export function formatProgress(progress: LoadProgress | null): string {
  if (!progress) {
    return "Loading the PDF engine…";
  }
  const loaded = (progress.loaded / MB).toFixed(1);
  if (progress.total === null) {
    return `Loading the PDF engine… ${loaded} MB`;
  }
  return `Loading the PDF engine… ${loaded} of ${(progress.total / MB).toFixed(1)} MB`;
}

function EngineNotice({ ws }: { ws: Workspace }) {
  const { engine } = ws.view.state;
  if (engine.status === "ready") {
    return null;
  }
  if (engine.status === "failed") {
    return (
      <div className="engine-loading" role="alert">
        <span className="status" title={engine.message}>
          {engineLoadMessage(ws.app.offline)}
        </span>
        <button type="button" className="button secondary" onClick={() => ws.session.startEngine()}>
          Try again
        </button>
      </div>
    );
  }
  const { progress } = engine;
  return (
    <div className="engine-loading">
      <progress
        value={progress?.total ? Math.min(progress.loaded, progress.total) : undefined}
        max={progress?.total ?? undefined}
        aria-label="PDF engine download"
      />
      <span className="status">{formatProgress(progress)}</span>
    </div>
  );
}

export function Notices({ ws }: { ws: Workspace }) {
  const { app, session, view } = ws;
  const { updates, recovery } = app;
  const [recovered] = useObserved(recovery).records;
  const showing =
    view.state.engine.status !== "ready" ||
    updates.ready ||
    recovered !== undefined ||
    updateMessage(updates.desktop) !== "";
  return (
    // Always there, even when empty, so screen readers notice when a message appears.
    <div className={showing ? "notices" : "notices empty"}>
      <EngineNotice ws={ws} />
      <p className="visually-hidden" aria-live="polite" aria-atomic="true">
        {ws.announcement}
      </p>
      {recovered && (
        <RecoveryNotice
          record={recovered}
          onRestore={() => void app.tabs.restore(recovered)}
          onDiscard={async () => session.say(await recovery.discard(recovered))}
        />
      )}
      <UpdateNotice updates={updates} />
    </div>
  );
}
