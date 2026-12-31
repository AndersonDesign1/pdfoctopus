// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Desktop app: the recent files. The native side keeps the list, in the app's own folder on
// this computer (apps/desktop/src-tauri/src/files/recent.rs). Every function throws an
// OpenedFileError.

import type { OpenedFile } from "./openedFiles";
import { fileCommand } from "./openedFiles";

export interface RecentFile extends OpenedFile {
  /** When it was last opened in the app, in milliseconds since 1970. */
  opened: number;
  /** Pinned files stay however many others are opened. */
  pinned: boolean;
  /** It's known to be gone. False too when its disk didn't answer in time. */
  missing: boolean;
}

export interface RecentFiles {
  /** Whether the user wants the list (they do until they turn it off). */
  enabled: boolean;
  /** The file opened last comes first, pinned or not. */
  files: RecentFile[];
}

export function recentFiles(): Promise<RecentFiles> {
  return fileCommand("recent_list");
}

/**
 * Put a file first in the list, once it's open or saved: one from `openedFiles.ts`, or one the
 * user just chose in the "Save as" dialog. Does nothing while the list is off.
 */
export function noteRecentFile(path: string): Promise<void> {
  return fileCommand("recent_note", { path });
}

/** Open a file from the list, to read with `readOpenedFile`. Throws "missing" if it's gone. */
export function openRecentFile(path: string): Promise<OpenedFile> {
  return fileCommand("recent_open", { path });
}

export function pinRecentFile(path: string, pinned: boolean): Promise<void> {
  return fileCommand("recent_pin", { path, pinned });
}

/** Take a file off the list. The file itself isn't touched. */
export function removeRecentFile(path: string): Promise<void> {
  return fileCommand("recent_remove", { path });
}

/** Empty the list, pinned files too. */
export function clearRecentFiles(): Promise<void> {
  return fileCommand("recent_clear");
}

/** Turn the list on or off. Off also empties it. */
export function setRecentFilesEnabled(enabled: boolean): Promise<void> {
  return fileCommand("recent_set_enabled", { enabled });
}
