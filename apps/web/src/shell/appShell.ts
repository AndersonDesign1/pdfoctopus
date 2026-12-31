// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a workspace gets from the app around it: the settings every document shares, and opening
// files, which may end up somewhere else than in the workspace that asked.

import type { RgbColor } from "@pdfoctopus/core";
import type { ToolId } from "../annotate/tools";
import type { Job } from "../jobs";
import type { AutosaveSetting } from "../session/autosave";
import type { DocumentTabs } from "../session/documentTabs";
import type { RecoveryOffers } from "../session/recoveryOffers";
import type { Theme } from "../ui/theme";
import type { Welcome } from "../welcome/welcome";
import type { Updates } from "./useUpdates";

export interface AppShell {
  theme: Theme;
  /** Light, dark, or the system's, in turn. */
  cycleTheme(): void;
  darkPages: boolean;
  setDarkPages(on: boolean): void;
  /** Whether the page list shows. */
  sidebar: boolean;
  toggleSidebar(): void;
  /** The colour chosen for each tool (until then, the tool's own default). */
  toolColors: Partial<Record<ToolId, RgbColor>>;
  setToolColor(tool: ToolId, color: RgbColor): void;
  lineWidth: number;
  setLineWidth(width: number): void;
  offline: boolean;
  /** Desktop app: this PC's Microsoft Office can convert files. */
  officeOnThisPc: boolean;
  /** What to say while files are dragged over the app. */
  dropHint(picture: boolean): string;
  recovery: RecoveryOffers;
  autosave: AutosaveSetting;
  updates: Updates;
  /** What's new, and what's asked of new users. */
  welcome: Welcome;
  /** Open the file picker; a start card passes the job the file should open in. */
  chooseFile(job?: Job): void;
  /** The open documents: opening another goes through here. */
  tabs: DocumentTabs;
}
