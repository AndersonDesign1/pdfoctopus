// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What shows with nothing open: drop or choose a file, start with a job, or make a new PDF.

import { useEffect } from "react";
import { START_JOBS } from "../jobs";
import { messageOf } from "../session/messages";
import { useObserved } from "../session/observable";
import { Icon } from "../ui/icons";
import { dialogCode, LazyDialog } from "../ui/LazyDialog";
import type { Workspace } from "./useWorkspace";

const RECENT_LIST = dialogCode(() => import("../recent/RecentList").then((m) => m.RecentList));

/** The recent files, or the way to turn them on; nothing where they can't be kept. */
function Recent({ ws }: { ws: Workspace }) {
  const { session } = ws;
  const { tabs } = ws.app;
  const { recent } = tabs;
  const { status, files } = useObserved(recent);
  const failed = (err: unknown) => session.alert(messageOf(err));
  const openRecent = async (id: string) => {
    await tabs.open(await recent.open(id));
  };
  useEffect(() => void recent.refresh(), [recent]);
  if (status === "off") {
    return (
      <button
        type="button"
        className="link-button"
        title="On this device only: where the files are, never what's in them"
        onClick={() => void recent.setEnabled(true).catch(failed)}
      >
        Keep a list of recent files
      </button>
    );
  }
  return (
    status === "on" && (
      <LazyDialog
        code={RECENT_LIST}
        onFailed={(err) => console.error("Couldn't show the recent files", err)}
        props={{
          recent,
          files,
          disabled: ws.view.busy,
          onOpen: (id: string) => void openRecent(id).catch(failed),
          onError: failed,
        }}
      />
    )
  );
}

export function StartScreen({ ws }: { ws: Workspace }) {
  const { app, dialogs } = ws;
  const { busy } = ws.view;
  return (
    <div className="start">
      <h2 className="start-title">
        What do you <em>want to do?</em>
      </h2>
      <button type="button" className="start-drop" disabled={busy} onClick={() => app.chooseFile()}>
        <span className="start-paper" aria-hidden="true">
          <span />
          <span />
        </span>
        <span className="start-drop-title">Drop a PDF here</span>
        <span className="start-drop-line">or click to choose one.</span>
      </button>
      <ul className="start-jobs" aria-label="Start with a job">
        {START_JOBS.map(([id, icon, name, line]) => (
          <li key={id}>
            <button
              type="button"
              className="start-chip"
              disabled={busy}
              onClick={() => app.chooseFile(id)}
              data-tip={line}
            >
              <Icon name={icon} size={18} />
              {name}
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="link-button start-new"
        disabled={busy}
        onClick={() => dialogs.open({ kind: "create" })}
      >
        Make a new PDF
      </button>
      {app.officeOnThisPc && (
        <p className="status">
          Word, Excel and PowerPoint files are converted to PDF with the Microsoft Office on this
          PC.
        </p>
      )}
      <Recent ws={ws} />
    </div>
  );
}
