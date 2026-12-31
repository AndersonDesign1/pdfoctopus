// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The open documents, above everything else: only there once there's more than one. One Tab stop
// for the row, like every tab list; the arrow keys move along it, and Delete closes a tab.

import { useEffect, useRef } from "react";
import type { DocumentSession } from "../session/documentSession";
import type { DocumentTabs } from "../session/documentTabs";
import { useObserved } from "../session/observable";
import { Icon } from "../ui/icons";
import { tabKey } from "../ui/Tabs";

export const documentTabId = (session: DocumentSession) => `pdfo-doc-tab-${session.id}`;
export const documentPanelId = (session: DocumentSession) => `pdfo-doc-panel-${session.id}`;

function DocumentTab({ tabs, session }: { tabs: DocumentTabs; session: DocumentSession }) {
  const { active } = useObserved(tabs);
  const { doc, opening, dirty } = useObserved(session);
  const front = session === active;
  const name = doc?.fileName ?? opening ?? "New tab";
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (front) {
      ref.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [front]);
  return (
    <button
      ref={ref}
      type="button"
      role="tab"
      id={documentTabId(session)}
      className="doc-tab"
      aria-selected={front}
      aria-controls={documentPanelId(session)}
      aria-description="Press Delete to close it"
      tabIndex={front ? 0 : -1}
      title={name}
      onClick={(e) => {
        // The cross is part of the tab, for the pointer; the keyboard has Delete.
        if ((e.target as Element).closest(".doc-tab-close")) {
          void tabs.close(session);
        } else {
          tabs.activate(session);
        }
      }}
      onAuxClick={(e) => {
        if (e.button === 1) {
          void tabs.close(session);
        }
      }}
      // Or the middle button starts scrolling the page.
      onMouseDown={(e) => e.button === 1 && e.preventDefault()}
    >
      <span className="doc-tab-name">{name}</span>
      {dirty && (
        <span className="doc-tab-unsaved">
          <span aria-hidden="true">•</span>
          <span className="visually-hidden">(unsaved changes)</span>
        </span>
      )}
      <span className="doc-tab-close" aria-hidden="true">
        <Icon name="close" size={14} />
      </span>
    </button>
  );
}

export function TabStrip({ tabs }: { tabs: DocumentTabs }) {
  const { tabs: sessions, active } = useObserved(tabs);
  if (sessions.length < 2) {
    return null;
  }
  const focus = (session: DocumentSession | undefined) =>
    session && document.getElementById(documentTabId(session))?.focus();
  return (
    <nav className="doc-tabs" aria-label="Open documents">
      <div
        className="doc-tab-list"
        role="tablist"
        aria-label="Open documents"
        onKeyDown={(e) => {
          if (e.key === "Delete") {
            e.preventDefault();
            void tabs.close(active).then(() => focus(tabs.active));
            return;
          }
          const to = sessions[tabKey(e, sessions.indexOf(active), sessions.length) ?? -1];
          if (to) {
            e.preventDefault();
            tabs.activate(to);
            focus(to);
          }
        }}
      >
        {sessions.map((session) => (
          <DocumentTab key={session.id} tabs={tabs} session={session} />
        ))}
      </div>
      <button
        type="button"
        className="tool icon"
        aria-label="New tab"
        title="Open another file in a new tab"
        onClick={() => tabs.addEmpty()}
      >
        <Icon name="plus" size={16} />
      </button>
    </nav>
  );
}
