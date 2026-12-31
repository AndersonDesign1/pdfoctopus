// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The dock at the bottom: the jobs, and the tray with the picked job's tools (trays.tsx).

import type { CSSProperties } from "react";
import { useCallback } from "react";
import { JOB_TIPS, JOBS } from "../jobs";
import { tabKey } from "../ui/Tabs";
import { useTabName } from "../ui/tabScope";
import { TRAYS } from "./trays";
import type { Workspace } from "./useWorkspace";

export function Dock({ ws }: { ws: Workspace }) {
  const tabName = useTabName();
  const { job } = ws.view.state;
  const jobIndex = JOBS.findIndex(([id]) => id === job);
  const Tray = TRAYS[job];
  /** Leave room under the last page for the dock, however many rows it wraps to. */
  const ref = useCallback((el: HTMLDivElement | null) => {
    if (!el || typeof ResizeObserver === "undefined") {
      return;
    }
    const main = el.parentElement;
    const observer = new ResizeObserver(() =>
      main?.style.setProperty("--dock-room", `${Math.ceil(el.offsetHeight) + 32}px`),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="dock" data-tour="dock" ref={ref}>
      <div
        key={job}
        className="dock-tray"
        role="toolbar"
        aria-label={JOBS[jobIndex]?.[2] ?? "Tools"}
        id={tabName("pdfo-dock-tray")}
      >
        <Tray ws={ws} />
      </div>
      <div
        className="dock-jobs"
        role="tablist"
        aria-label="Jobs"
        style={{ "--job": jobIndex } as CSSProperties}
      >
        <span className="dock-pill" aria-hidden="true" />
        {JOBS.map(([id, name], index) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={tabName(`pdfo-job-${id}`)}
            aria-selected={job === id}
            aria-controls={tabName("pdfo-dock-tray")}
            tabIndex={job === id ? 0 : -1}
            className="dock-job"
            data-tip={JOB_TIPS[id]}
            onClick={() => ws.pickJob(id)}
            onKeyDown={(e) => {
              const n = tabKey(e, index, JOBS.length);
              const to = n === null ? undefined : JOBS[n];
              if (!to) {
                return;
              }
              e.preventDefault();
              ws.pickJob(to[0]);
              document.getElementById(tabName(`pdfo-job-${to[0]}`))?.focus();
            }}
          >
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}
