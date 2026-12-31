// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a tab shows. Those behind the front one stay as they are, hidden and at rest: React
// keeps what's typed and picked in them, and stops everything they listen to.

import { Activity } from "react";
import type { DocumentSession } from "../session/documentSession";
import { useObserved } from "../session/observable";
import { TabNumber } from "../ui/tabScope";
import { DocumentWorkspace } from "../workspace/DocumentWorkspace";
import type { AppShell } from "./appShell";
import { documentPanelId, documentTabId } from "./TabStrip";

export function TabPanel({
  app,
  session,
  front,
  alone,
}: {
  app: AppShell;
  session: DocumentSession;
  front: boolean;
  /** It's the only one, so there's no tab to name it. */
  alone: boolean;
}) {
  const { generation } = useObserved(session);
  return (
    <div
      className="tab-panel"
      hidden={!front}
      id={documentPanelId(session)}
      {...(!alone && { role: "tabpanel", "aria-labelledby": documentTabId(session) })}
    >
      <TabNumber value={session.tabNumber}>
        <Activity mode={front ? "visible" : "hidden"}>
          {/* What was shown of a document goes with it: the next one starts afresh. */}
          <DocumentWorkspace key={generation} app={app} session={session} />
        </Activity>
      </TabNumber>
    </div>
  );
}
