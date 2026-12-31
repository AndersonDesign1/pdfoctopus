// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Desktop app: the files the user opens, which the native side knows the place of
// (apps/desktop/src-tauri/src/files). The page can only read files it was given here, and
// `saveFile.ts` can write back to them with the target `{ kind: "path", path }`.

import type { InvokeArgs, InvokeOptions } from "@tauri-apps/api/core";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { officeAppFor } from "../office/convert";
import type { OpenRequest } from "../session/opening";

/** A file on the user's disk. */
export interface OpenedFile {
  /** The full path, which also names the file to the functions here. */
  path: string;
  name: string;
  size: number;
  /** When it was last changed, in milliseconds since 1970 (0 when the system can't say). */
  modified: number;
}

/**
 * - "missing": it isn't there any more (moved, renamed or deleted).
 * - "not-allowed": not a file the user chose, or not in the recent list.
 * - "changed": it wasn't saved, as another program changed it since it was opened or saved here.
 * - "not-saved": it couldn't be saved; the message says why, and what became of the old file.
 * - "failed": anything else; the message says what.
 */
export type OpenedFileErrorCode = "missing" | "not-allowed" | "changed" | "not-saved" | "failed";

const CODES: readonly OpenedFileErrorCode[] = [
  "missing",
  "not-allowed",
  "changed",
  "not-saved",
  "failed",
];

/** What went wrong with a file, with a message to show. */
export class OpenedFileError extends Error {
  override readonly name = "OpenedFileError";
  readonly code: OpenedFileErrorCode;

  constructor(code: OpenedFileErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** The native side rejects with `{ code, message }` (FileError in files/mod.rs). */
function openedFileError(err: unknown): OpenedFileError {
  if (typeof err === "object" && err !== null && "code" in err && "message" in err) {
    const code = CODES.find((known) => known === err.code) ?? "failed";
    return new OpenedFileError(code, String(err.message));
  }
  return new OpenedFileError("failed", err instanceof Error ? err.message : String(err));
}

/** Calls one of the native side's file commands. Throws an OpenedFileError. */
export async function fileCommand<T>(
  command: string,
  args?: InvokeArgs,
  options?: InvokeOptions,
): Promise<T> {
  try {
    return await invoke<T>(command, args, options);
  } catch (err) {
    throw openedFileError(err);
  }
}

/** Ask for files to open, with the system's dialog. Empty if the user cancelled. */
export function pickFiles(): Promise<OpenedFile[]> {
  return fileCommand("pick_files");
}

/** The contents of a file from `pickFiles`, `onFilesOpened` or `openRecentFile`. */
export async function readOpenedFile(path: string): Promise<Uint8Array> {
  return new Uint8Array(await fileCommand<ArrayBuffer>("read_opened_file", { path }));
}

/** Read a file, to open it in the app. Save writes back to it. */
export async function openRequest({
  path,
  name,
  size,
  modified,
}: OpenedFile): Promise<OpenRequest> {
  const bytes = await readOpenedFile(path);
  // A Word, Excel or PowerPoint file is converted first.
  const type = officeAppFor(name) ? "" : "application/pdf";
  return {
    file: new File([bytes as BlobPart], name, { type, lastModified: modified }),
    place: { kind: "path", path, seen: { size, modified } },
  };
}

/** Read several files to open. One that can't be read is reported, and the others still open. */
export async function openRequests(
  files: readonly OpenedFile[],
  onError: (err: unknown) => void,
): Promise<OpenRequest[]> {
  const requests: OpenRequest[] = [];
  for (const read of await Promise.allSettled(files.map(openRequest))) {
    if (read.status === "fulfilled") {
      requests.push(read.value);
    } else {
      onError(read.reason);
    }
  }
  return requests;
}

/**
 * Calls `callback` with the files the app was started with ("Open with", double-click, the
 * command line), and again whenever another start hands its files to this running app. Returns
 * a function that stops it. Does nothing in a browser.
 */
export function onFilesOpened(callback: (files: OpenedFile[]) => void): () => void {
  if (!isTauri()) {
    return () => {};
  }
  let stopped = false;
  let unlisten: (() => void) | undefined;
  // The native side keeps the files until they're taken, and each is given out once. So they're
  // passed on even if this was stopped while they were on their way: nobody else gets them.
  const take = async () => {
    if (stopped) {
      return;
    }
    try {
      const files = await fileCommand<OpenedFile[]>("take_opened_files");
      if (files.length > 0) {
        callback(files);
      }
    } catch (err) {
      console.error("Couldn't take the files to open", err);
    }
  };
  const start = async () => {
    try {
      const { listen } = await import("@tauri-apps/api/event");
      unlisten = await listen("files-opened", take);
      if (stopped) {
        unlisten();
      }
    } catch (err) {
      console.error("Files opened from outside the app won't reach it", err);
    }
    // Only once it's listening, so files that arrive in between aren't left waiting.
    await take();
  };
  void start();
  return () => {
    stopped = true;
    unlisten?.();
  };
}
