// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Choosing files to open: the system's dialog in the desktop app, and the browser's picker on
// the web.

import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";
import type { Job } from "../jobs";
import type { RecentFiles } from "../recent/recentFiles";
import type { SaveTarget } from "../saveFile";
import { chooseHandles } from "../saveFile";
import type { OpenRequest } from "../session/opening";

async function chooseOnDesktop(onError: (err: unknown) => void): Promise<OpenRequest[]> {
  const { openRequests, pickFiles } = await import("../desktop/openedFiles");
  return openRequests(await pickFiles(), onError);
}

/** With the files' handles, for the recent files. */
async function chooseWithHandles(accept: string): Promise<OpenRequest[]> {
  const extensions = accept.split(",").filter((type) => type.startsWith("."));
  const handles = await chooseHandles(extensions);
  return Promise.all(
    handles.map(async (handle) => {
      const place: SaveTarget = { kind: "handle", handle };
      return { file: await handle.getFile(), place };
    }),
  );
}

/** The app's one file picker: a way to open it from anywhere, and a hidden input. */
export function useFilePicker(
  accept: string,
  recent: RecentFiles,
  onFiles: (requests: OpenRequest[]) => void,
  onError: (err: unknown) => void,
) {
  const input = useRef<HTMLInputElement>(null);
  /** The job a start screen card asked for, used once its file opens. */
  const wanted = useRef<Job | undefined>(undefined);
  // Closing the file picker without a file forgets the start card's job.
  useEffect(() => {
    const picker = input.current;
    const forget = () => {
      wanted.current = undefined;
    };
    picker?.addEventListener("cancel", forget);
    return () => picker?.removeEventListener("cancel", forget);
  }, []);

  /** Pass the files on, if any, each to open in the job asked for. */
  function chosen(requests: OpenRequest[], job: Job | undefined) {
    if (requests.length > 0) {
      onFiles(requests.map((request) => ({ ...request, job })));
    }
  }

  return {
    choose(job?: Job) {
      if (isTauri()) {
        chooseOnDesktop(onError).then((requests) => chosen(requests, job), onError);
      } else if (recent.state.status === "on") {
        chooseWithHandles(accept).then((requests) => chosen(requests, job), onError);
      } else {
        wanted.current = job;
        input.current?.click();
      }
    },
    element: (
      <input
        ref={input}
        className="visually-hidden"
        type="file"
        accept={accept}
        multiple
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          const job = wanted.current;
          wanted.current = undefined;
          // Reset so choosing the same file again (e.g. to retry) still fires.
          e.target.value = "";
          chosen(
            files.map((file) => ({ file })),
            job,
          );
        }}
      />
    ),
  };
}
