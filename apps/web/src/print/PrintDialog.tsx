// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Choosing which pages to print. The printer, paper and copies are chosen next, in the browser's
// or the system's own print window. See printPages.ts for how the two go together.

import type { Printing } from "@pdfoctopus/core";
import { useId, useState } from "react";
import type { PageChoice } from "../export/ExportDialog";
import { chosenPages } from "../export/ExportDialog";
import { Modal } from "../ui/Dialogs";

export interface PrintProgress {
  done: number;
  total: number;
}

export function PrintDialog({
  pageCount,
  current,
  selected,
  printing,
  progress,
  error,
  onPrint,
  onStop,
  onUnlock,
  onClose,
}: {
  pageCount: number;
  /** The page shown now (0-based). */
  current: number;
  /** The pages selected in the sidebar (0-based); offered when there are several. */
  selected: readonly number[];
  /** What the file allows (DocumentInfo.security.printing). */
  printing: Printing;
  /** While the pages are being made ready: how far it has got. */
  progress?: PrintProgress;
  error?: string;
  /** Print these pages (0-based, in order, each once). */
  onPrint(pages: number[]): void;
  onStop(): void;
  /** Open the password dialog, to unlock a file that doesn't allow printing. */
  onUnlock(): void;
  onClose(): void;
}) {
  // Several documents can be open at once, each with its own dialogs in the page.
  const id = useId();
  const [choice, setChoice] = useState<PageChoice>(selected.length > 1 ? "selected" : "all");
  const [range, setRange] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  if (printing === "none") {
    return (
      <Modal title="Print" onClose={onClose} describedBy={`${id}-refused`}>
        <p id={`${id}-refused`}>
          This file doesn't allow printing. To print it, unlock it with its{" "}
          <strong>permissions password</strong> first.
        </p>
        <div className="pdfo-dialog-actions">
          <button type="button" className="button secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="button" data-autofocus onClick={onUnlock}>
            Unlock…
          </button>
        </div>
      </Modal>
    );
  }

  const working = progress !== undefined;
  const choices: { id: PageChoice; label: string }[] = [
    { id: "all", label: `All (${countPages(pageCount)})` },
    { id: "current", label: `This page (page ${current + 1})` },
  ];
  if (selected.length > 1) {
    choices.push({
      id: "selected",
      label: `The selected pages (${countPages(selected.length)})`,
    });
  }

  const print = () => {
    if (working) {
      return;
    }
    try {
      const pages = chosenPages(choice, { pageCount, current, selected, range });
      if (pages.length === 0) {
        throw new Error("Choose at least one page.");
      }
      setProblem(null);
      onPrint(pages);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Modal
      title="Print"
      onClose={() => {
        if (!working) {
          onClose();
        }
      }}
    >
      <form
        className="pdfo-field-form"
        onSubmit={(e) => {
          e.preventDefault();
          print();
        }}
      >
        <fieldset className="pdfo-fieldset">
          <legend>Pages</legend>
          {choices.map(({ id: pages, label }) => (
            <label key={pages} className="pdfo-choice">
              <input
                type="radio"
                name={`${id}-pages`}
                checked={choice === pages}
                disabled={working}
                onChange={() => setChoice(pages)}
              />
              {label}
            </label>
          ))}
          <div className="pdfo-choice">
            <input
              id={`${id}-range`}
              type="radio"
              name={`${id}-pages`}
              checked={choice === "range"}
              disabled={working}
              onChange={() => setChoice("range")}
            />
            <label htmlFor={`${id}-range`}>Pages</label>
            <input
              type="text"
              aria-label="Pages to print, such as 1-3, 5"
              placeholder="e.g. 1-3, 5"
              value={range}
              disabled={working}
              onFocus={() => setChoice("range")}
              onChange={(e) => setRange(e.target.value)}
            />
          </div>
        </fieldset>
        <p className="status" aria-live="polite">
          {working
            ? progress.done < progress.total
              ? `Getting page ${progress.done + 1} of ${progress.total} ready…`
              : "Opening the print window…"
            : `Choose the printer and paper in the next window.${
                printing === "low" ? " This file only allows low-quality printing." : ""
              }`}
        </p>
        {(problem || error) && (
          <p className="pdfo-error" role="alert">
            {problem ?? error}
          </p>
        )}
        <div className="pdfo-dialog-actions">
          <button
            type="button"
            className="button secondary"
            disabled={working && progress.done >= progress.total}
            onClick={working ? onStop : onClose}
          >
            {working ? "Stop" : "Cancel"}
          </button>
          <button type="submit" className="button" disabled={working}>
            {working ? "Getting ready…" : "Print"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function countPages(n: number): string {
  return `${n} ${n === 1 ? "page" : "pages"}`;
}
