// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useRef } from "react";
import type { Job } from "../jobs";

/** The app's one file picker: a hidden input, and a way to open it from anywhere. */
export function useFilePicker(
  accept: string,
  onFiles: (files: File[], job: Job | undefined) => void,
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

  return {
    choose(job?: Job) {
      wanted.current = job;
      input.current?.click();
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
          if (files.length > 0) {
            onFiles(files, job);
          }
        }}
      />
    ),
  };
}
