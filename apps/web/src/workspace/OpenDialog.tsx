// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The dialog open over the workspace, if any.

import { useEffect } from "react";
import { messageOf } from "../session/messages";
import { Commands } from "../ui/Commands";
import { dialogCode, LazyDialog } from "../ui/LazyDialog";
import { commandsFor } from "./commands";
import type { Workspace } from "./useWorkspace";

const loadDialogs = () => import("./DocumentDialogs").then((m) => m.DocumentDialogs);
const DIALOGS = dialogCode(loadDialogs);

export function OpenDialog({ ws }: { ws: Workspace }) {
  const dialog = ws.dialogs.current;
  const ready = ws.view.doc !== undefined;
  // Fetched once a document shows, so the first dialog opens at once.
  useEffect(() => {
    if (ready) {
      loadDialogs().catch(() => {}); // Tried again when one is opened.
    }
  }, [ready]);

  if (!dialog) {
    return null;
  }
  if (dialog.kind === "commands") {
    return <Commands commands={commandsFor(ws)} onClose={() => ws.dialogs.close("commands")} />;
  }
  return (
    <LazyDialog
      code={DIALOGS}
      props={{ ws, dialog }}
      onFailed={(err) => {
        if (dialog.kind === "text-confirm") {
          dialog.answer(false); // The edit is waiting for it.
        }
        ws.dialogs.close(dialog.kind);
        ws.session.alert(
          `Could not open this: ${messageOf(err)}. Check your connection and try again. ` +
            "Your document is unchanged.",
        );
      }}
    />
  );
}
