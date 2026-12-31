// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Desktop app: the recent files, which the native side keeps (desktop/recentFiles.ts).

import { openRequest } from "../desktop/openedFiles";
import {
  clearRecentFiles,
  noteRecentFile,
  openRecentFile,
  pinRecentFile,
  recentFiles,
  removeRecentFile,
  setRecentFilesEnabled,
} from "../desktop/recentFiles";
import type { RecentBackend } from "./recentFiles";

export const desktopRecent: RecentBackend = {
  async read() {
    const { enabled, files } = await recentFiles();
    return { enabled, files: files.map((file) => ({ ...file, id: file.path })) };
  },
  async note(place) {
    if (place.kind === "path") {
      await noteRecentFile(place.path);
    }
  },
  open: async (path) => openRequest(await openRecentFile(path)),
  pin: pinRecentFile,
  remove: removeRecentFile,
  clear: clearRecentFiles,
  setEnabled: setRecentFilesEnabled,
};
