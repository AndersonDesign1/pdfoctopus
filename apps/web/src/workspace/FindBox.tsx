// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Find in document, with marking the matches (or every match of a pattern) for redaction.

import { PATTERNS } from "@pdfoctopus/core";
import type { ReactNode } from "react";
import { Icon } from "../ui/icons";
import { useTabName } from "../ui/tabScope";
import { useMenu } from "../ui/useMenu";
import type { Workspace } from "./useWorkspace";

/** "3 of 12", "No matches", "Searching…", or nothing before a search. */
function matchCount({ searching, searched, hits, currentHit, truncated }: Workspace["find"]) {
  if (searching) {
    return "Searching…";
  }
  if (searched === null) {
    return "";
  }
  if (!hits.length) {
    return "No matches";
  }
  return (
    <>
      <span className="visually-hidden">Match </span>
      {`${currentHit + 1} of ${hits.length}${truncated ? "+" : ""}`}
    </>
  );
}

/** "Redact by pattern", next to the find box. */
function PatternMenu({ ws }: { ws: Workspace }) {
  const tabName = useTabName();
  const menu = useMenu();
  return (
    <div className="menu" ref={menu.ref}>
      <button
        type="button"
        className="tool menu-button"
        disabled={ws.view.locked}
        aria-expanded={menu.open}
        aria-haspopup="true"
        aria-controls={menu.open ? tabName("pdfo-pattern-menu") : undefined}
        onClick={menu.toggle}
        title="Mark every email address, phone number, IBAN, card number, date or web address"
      >
        Patterns
      </button>
      {menu.open && (
        <div id={tabName("pdfo-pattern-menu")} className="menu-list">
          <p className="menu-head">Mark every…</p>
          {PATTERNS.map((p) => (
            <button
              key={p.kind}
              type="button"
              className="tool"
              title={p.hint}
              onClick={() => menu.run(() => ws.find.redactPattern(p.kind))}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function StepButton({
  label,
  title,
  submit = false,
  disabled,
  onClick,
  children,
}: {
  label: string;
  title: string;
  submit?: boolean;
  disabled: boolean;
  onClick?(): void;
  children: ReactNode;
}) {
  return (
    <button
      type={submit ? "submit" : "button"}
      className="tool icon"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={title}
    >
      {children}
    </button>
  );
}

export function FindBox({ ws }: { ws: Workspace }) {
  const { find } = ws;
  const { query, truncated } = find;
  const empty = !query.trim();
  // Only for the search shown: not for results of an earlier one after the box changed.
  const canRedact = find.hits.length > 0 && !find.searching && query.trim() === find.searched;
  return (
    <form
      className="search"
      data-tour="search"
      aria-label="Find in document"
      onSubmit={(e) => {
        e.preventDefault();
        void find.run(1);
      }}
    >
      <input
        ref={find.input}
        type="search"
        placeholder="Find in document"
        aria-label="Find in document"
        aria-keyshortcuts="Control+F"
        value={query}
        onChange={(e) => find.type(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            // Escape clears the box; a second Escape puts it away.
            (query ? find.clear : find.closeBox)();
          } else if (e.key === "Enter" && e.shiftKey) {
            e.preventDefault();
            void find.run(-1);
          }
        }}
      />
      <StepButton
        label="Previous match"
        title="Previous match (Shift+Enter)"
        disabled={empty}
        onClick={() => void find.run(-1)}
      >
        ↑
      </StepButton>
      <StepButton label="Next match" title="Next match (Enter)" disabled={empty} submit>
        ↓
      </StepButton>
      <span className="search-count" aria-live="polite" aria-atomic="true">
        {matchCount(find)}
      </span>
      {canRedact && (
        <button
          type="button"
          className="tool"
          disabled={ws.view.locked}
          onClick={find.redactAll}
          title={
            truncated
              ? "Too many matches to mark them all: search for something more specific"
              : "Mark every match for redaction"
          }
        >
          Redact all
        </button>
      )}
      <PatternMenu ws={ws} />
      <button type="button" className="tool icon" onClick={find.closeBox} aria-label="Close find">
        <Icon name="close" size={16} />
      </button>
    </form>
  );
}
