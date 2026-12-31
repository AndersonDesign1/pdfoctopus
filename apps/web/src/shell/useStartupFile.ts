// SPDX-License-Identifier: AGPL-3.0-or-later

import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";
import { officeAppFor } from "../office/convert";

/** Desktop: open the file the app was launched with ("Open with", double-click), once. */
export function useStartupFile(open: (file: File) => void, onError: (err: unknown) => void) {
  const handled = useRef(false);
  useEffect(() => {
    if (!isTauri() || handled.current) {
      return;
    }
    handled.current = true;
    (async () => {
      const name = await invoke<string | null>("startup_file_name");
      if (!name) {
        return;
      }
      const bytes = await invoke<ArrayBuffer>("read_startup_file");
      // A Word, Excel or PowerPoint file ("Open with") is converted first.
      const type = officeAppFor(name) ? "" : "application/pdf";
      open(new File([bytes], name, { type }));
    })().catch(onError);
  });
}
