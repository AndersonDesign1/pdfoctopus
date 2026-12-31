// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What shows with nothing open: drop or choose a file, start with a job, or make a new PDF.

import { START_JOBS } from "../jobs";
import { Icon } from "../ui/icons";
import type { Workspace } from "./useWorkspace";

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
    </div>
  );
}
