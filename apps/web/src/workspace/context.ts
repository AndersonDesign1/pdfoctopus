// SPDX-License-Identifier: AGPL-3.0-or-later

import type { DocumentSession } from "../session/documentSession";
import type { AppShell } from "../shell/appShell";
import type { Dialogs } from "./dialogs";
import type { DocumentView } from "./useDocumentView";

/** What every tool in a workspace works with. */
export interface WorkspaceContext {
  app: AppShell;
  session: DocumentSession;
  view: DocumentView;
  dialogs: Dialogs;
}
