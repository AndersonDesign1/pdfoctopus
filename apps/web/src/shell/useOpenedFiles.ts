// SPDX-License-Identifier: AGPL-3.0-or-later

import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";
import type { OpenRequest } from "../session/opening";

/**
 * Desktop: open the files the app is started with ("Open with", double-click), and those that
 * another start of it hands to this one.
 */
export function useOpenedFiles(
  open: (requests: OpenRequest[]) => void,
  onError: (err: unknown) => void,
) {
  const latest = useRef({ open, onError });
  latest.current = { open, onError };
  useEffect(() => {
    if (!isTauri()) {
      return;
    }
    let stopped = false;
    let stop = () => {
      stopped = true;
    };
    const listen = async () => {
      const { onFilesOpened, openRequests } = await import("../desktop/openedFiles");
      if (!stopped) {
        stop = onFilesOpened(async (files) => {
          latest.current.open(await openRequests(files, (err) => latest.current.onError(err)));
        });
      }
    };
    void listen();
    return () => stop();
  }, []);
}
