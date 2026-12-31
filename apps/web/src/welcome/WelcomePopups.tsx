// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Which pop-up shows over the start screen, if any. One at a time, never over a document or
// another dialog, and an update's own pop-up (shell/UpdateNotice.tsx) goes first.

import { isTauri } from "@tauri-apps/api/core";
import { messageOf } from "../session/messages";
import { useObserved } from "../session/observable";
import { updateShowing } from "../shell/useUpdates";
import { dialogCode, LazyDialog } from "../ui/LazyDialog";
import type { Workspace } from "../workspace/useWorkspace";

const WHATS_NEW = dialogCode(() => import("./WhatsNew").then((m) => m.WhatsNew));
const RECENT_OFFER = dialogCode(() => import("./RecentOffer").then((m) => m.RecentOffer));

/** Whether the user is on the start screen with nothing going on, so a pop-up can't get in the way. */
export function useQuiet(ws: Workspace): boolean {
  const { tabs, recovery } = ws.app;
  const { doc, state } = ws.view;
  const recovered = useObserved(recovery);
  const alone = useObserved(tabs).tabs.length === 1;
  return (
    alone &&
    !doc &&
    !state.busy &&
    !state.opening &&
    !ws.dialogs.current &&
    state.engine.status === "ready" &&
    recovered.checked &&
    recovered.records.length === 0
  );
}

export function WelcomePopups({ ws, quiet }: { ws: Workspace; quiet: boolean }) {
  const { session } = ws;
  const { welcome, autosave, tabs, updates, chooseFile } = ws.app;
  const { recent } = tabs;
  const { news, offerRecent } = useObserved(welcome);
  const { status } = useObserved(recent);
  const keepRecent = (on: boolean) =>
    void recent.setEnabled(on).catch((err) => session.alert(messageOf(err)));
  const onFailed = (err: unknown) => {
    console.error("Couldn't show a pop-up", err);
    welcome.notNow();
  };
  const free = quiet && !updateShowing(updates);

  // Until the list has been read, it isn't known whether there's a switch to show for it.
  if (news === "asked" || (news === "due" && free && status !== "unknown")) {
    return (
      <LazyDialog
        code={WHATS_NEW}
        onFailed={onFailed}
        props={{
          desktop: isTauri(),
          recent: status === "on" || status === "off" ? status === "on" : undefined,
          autosave: ws.autosave,
          onOpenFiles: () => {
            welcome.newsSeen();
            chooseFile();
          },
          onRecent: () => keepRecent(status !== "on"),
          onAutosave: () => autosave.toggle(),
          onClose: () => welcome.newsSeen(),
        }}
      />
    );
  }
  // The desktop app keeps the list from the start: there, off means it was turned off.
  if (offerRecent && free && status === "off" && !isTauri()) {
    return (
      <LazyDialog
        code={RECENT_OFFER}
        onFailed={onFailed}
        props={{
          onYes: () => {
            welcome.recentAnswered();
            keepRecent(true);
          },
          onNo: () => welcome.recentAnswered(),
        }}
      />
    );
  }
  return null;
}
