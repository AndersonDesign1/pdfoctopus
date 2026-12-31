// SPDX-License-Identifier: AGPL-3.0-or-later
//
// "Need a hand?": a small card in the corner when someone seems stuck (stuck.ts says when).
// It names the usual next step for the job they're in and offers the two ways to find more:
// Find an action and the tour. It never covers the page's middle and never takes the focus,
// so it can't get in the way of whatever they were trying.

import { useEffect, useRef } from "react";
import type { IconName } from "./icons";
import { Icon } from "./icons";
import { turnStuckHelpOff } from "./stuck";
import "./StuckHelp.css";

/** The usual next step in each job, in a sentence. */
const NEXT: Record<string, readonly [IconName, string]> = {
  annotate: ["highlight", "Pick a tool above the dock, then drag on the page."],
  sign: ["sign", "Press Sign to draw or type your signature, then place it."],
  fill: ["form", "Click a field on the page and type. Tab goes to the next one."],
  edit: ["editText", "Press Edit text, then click a line on the page to retype it."],
  pages: ["pages", "Select pages in the list on the left, then pick what to do."],
  protect: ["redact", "Drag over text to mark it, then apply the redactions."],
};

export function StuckHelp({
  job,
  onFind,
  onTour,
  onClose,
}: {
  job: string;
  onFind: () => void;
  onTour: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const [icon, line] = NEXT[job] ?? (NEXT.annotate as readonly [IconName, string]);

  // Escape closes it, unless something else (a dialog, a menu) is open and wants Escape.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        !document.querySelector("dialog[open], [role='dialog'], .menu-list")
      ) {
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <section ref={ref} className="pdfo-stuck" aria-labelledby="pdfo-stuck-title">
      <div className="pdfo-stuck-head">
        <h2 id="pdfo-stuck-title">Need a hand?</h2>
        <button type="button" className="tool icon" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={16} />
        </button>
      </div>
      <p className="pdfo-stuck-line">
        <Icon name={icon} size={18} />
        {line}
      </p>
      <div className="pdfo-stuck-actions">
        <button type="button" className="pdfo-stuck-option" onClick={onFind}>
          <Icon name="search" size={18} />
          Find an action by name
        </button>
        <button type="button" className="pdfo-stuck-option" onClick={onTour}>
          <Icon name="help" size={18} />
          Show me the tour
        </button>
      </div>
      <button
        type="button"
        className="pdfo-stuck-off"
        onClick={() => {
          turnStuckHelpOff();
          onClose();
        }}
      >
        Don't show this again
      </button>
    </section>
  );
}
