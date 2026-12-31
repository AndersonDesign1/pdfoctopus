// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Write files to the user's disk:
// - Desktop (Tauri): the native "Save as" dialog, then a write to the chosen path.
// - Browsers with the File System Access API (Chrome, Edge): the browser's "Save as" dialog.
// - Other browsers: a normal download.
//
// Where the platform allows it, a save returns a `SaveTarget`. Passing it to the next save
// writes to the same file again without asking ("Save" after a first "Save as").
//
// Choosing where to save and writing are separate steps (`chooseDestination` then
// `writeToDestination`), because browsers only show their pickers right after a click: the
// caller asks first, then does the slow work in the worker, then writes.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { fileCommand, OpenedFileError } from "./desktop/openedFiles";

export type SaveResult = "saved" | "downloaded" | "cancelled";

interface WritableFile {
  createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }>;
}
interface HandleAccess {
  mode: "read" | "readwrite";
}
export interface FileHandle extends WritableFile {
  readonly kind: "file" | "directory";
  readonly name: string;
  getFile(): Promise<File>;
  queryPermission(access: HandleAccess): Promise<PermissionState>;
  requestPermission(access: HandleAccess): Promise<PermissionState>;
  isSameEntry(other: FileHandle): Promise<boolean>;
}
export interface DirectoryHandle {
  /** Rejects with a "NotFoundError" DOMException when the file doesn't exist and !create. */
  getFileHandle(name: string, options: { create: boolean }): Promise<WritableFile>;
}

// Not yet in TypeScript's DOM types.
interface FileSystemAccessWindow {
  showOpenFilePicker?: (options: {
    multiple: boolean;
    types: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<FileHandle[]>;
  showSaveFilePicker?: (options: {
    suggestedName?: string;
    types?: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<FileHandle>;
  showDirectoryPicker?: (options?: { mode?: "readwrite" }) => Promise<DirectoryHandle>;
}

/** Where a file was saved, so it can be saved there again without asking. */
/** What a file was when it was last opened or saved here. */
export interface FileSeen {
  size: number;
  /** In milliseconds since 1970; 0 when unknown. */
  modified: number;
}

/** With `seen`, writing fails with FileChangedError if another program changed the file since. */
export type SaveTarget = (
  | { kind: "path"; path: string }
  | { kind: "handle"; handle: FileHandle }
) & { seen?: FileSeen };

/** Not written: another program changed the file since it was opened or saved here. */
export class FileChangedError extends Error {
  override readonly name = "FileChangedError";

  constructor() {
    super("another program changed it since you opened or saved it here");
  }
}

export interface SaveOutcome {
  result: SaveResult;
  /** Set when the file was written to a place it can be written to again. */
  target?: SaveTarget;
  /** The name the user chose, when known. */
  fileName?: string;
}

/** A kind of file to save: what the pickers call it, its media type and extension. */
export interface FileKind {
  label: string;
  mime: string;
  extension: string;
}

export const PDF_KIND: FileKind = {
  label: "PDF document",
  mime: "application/pdf",
  extension: "pdf",
};

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

function blobOf(bytes: Uint8Array, mime: string): Blob {
  return new Blob([bytes as BlobPart], { type: mime });
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** The folder last chosen in a dialog (saved to or not), for an AppImage's next dialog. */
let lastFolder: string | undefined;

/**
 * The folder a desktop dialog should start in, or undefined to leave it to the system. Only an
 * AppImage needs one: its dialogs would start inside the app itself (`save_folder` in appimage.rs).
 */
async function startFolder(): Promise<string | undefined> {
  if (lastFolder !== undefined) {
    return lastFolder;
  }
  try {
    return (await invoke<string | null>("save_folder")) ?? undefined;
  } catch (err) {
    console.error("Couldn't find a folder to start saving in", err);
    return undefined;
  }
}

/**
 * Write a file in the desktop app, which replaces one that's there only once the new contents
 * are safe on the disk (files/replace.rs). Throws an OpenedFileError.
 */
async function tauriWrite(path: string, bytes: Uint8Array, seen?: FileSeen): Promise<FileSeen> {
  const headers: Record<string, string> = { "x-file-path": encodeURIComponent(path) };
  if (seen) {
    headers["x-file-seen"] = `${seen.size}:${seen.modified}`;
  }
  try {
    const { size, modified } = await fileCommand<FileSeen>("save_file", bytes, { headers });
    return { size, modified };
  } catch (err) {
    throw err instanceof OpenedFileError && err.code === "changed" ? new FileChangedError() : err;
  }
}

/** The file as it is now, or null if it can't be read (it may be gone). */
async function look(handle: FileHandle): Promise<FileSeen | null> {
  try {
    const { size, lastModified } = await handle.getFile();
    return { size, modified: lastModified };
  } catch {
    return null;
  }
}

async function handleWrite(
  handle: WritableFile,
  bytes: Uint8Array,
  mime = PDF_KIND.mime,
): Promise<void> {
  const writable = await handle.createWritable();
  await writable.write(blobOf(bytes, mime));
  await writable.close();
}

function download(bytes: Uint8Array, suggestedName: string, mime = PDF_KIND.mime): SaveOutcome {
  const url = URL.createObjectURL(blobOf(bytes, mime));
  const a = document.createElement("a");
  a.href = url;
  a.download = suggestedName;
  a.rel = "noopener";
  document.body.append(a);
  a.click();
  a.remove();
  // Give the browser time to start the download before releasing the data.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return { result: "downloaded", fileName: suggestedName };
}

/** Where one file will be written, chosen before the bytes exist. */
export type Destination = (
  | { kind: "target"; target: SaveTarget; fileName: string }
  | { kind: "download"; fileName: string }
) & {
  /** The media type written (a PDF when not given). */
  mime?: string;
};

/**
 * Ask where to save one file ("Save as"; a PDF unless `fileKind` says otherwise), or reuse
 * `target` from an earlier save without asking. Resolves to null if the user cancelled. Call
 * it straight from the click handler, before any slow work, so the browser still allows its
 * picker.
 */
export async function chooseDestination(
  suggestedName: string,
  target?: SaveTarget,
  fileKind: FileKind = PDF_KIND,
): Promise<Destination | null> {
  const mime = fileKind.mime;
  if (target) {
    const fileName = target.kind === "path" ? baseName(target.path) : target.handle.name;
    return { kind: "target", target, fileName, mime };
  }
  if (isTauri()) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const folder = await startFolder();
    const path = await save({
      defaultPath:
        folder === undefined ? suggestedName : `${folder.replace(/\/$/, "")}/${suggestedName}`,
      filters: [{ name: fileKind.label, extensions: [fileKind.extension] }],
    });
    if (!path) {
      return null;
    }
    // Only on Linux, where a file's name can have a backslash in it (so not `baseName`).
    if (folder !== undefined) {
      lastFolder = path.slice(0, path.lastIndexOf("/")) || "/";
    }
    return { kind: "target", target: { kind: "path", path }, fileName: baseName(path), mime };
  }
  const fsWindow = window as FileSystemAccessWindow;
  if (!fsWindow.showSaveFilePicker) {
    return { kind: "download", fileName: suggestedName, mime };
  }
  try {
    // Called as a method: the browser rejects it when detached from `window`.
    const handle = await fsWindow.showSaveFilePicker({
      suggestedName,
      types: [{ description: fileKind.label, accept: { [mime]: [`.${fileKind.extension}`] } }],
    });
    return { kind: "target", target: { kind: "handle", handle }, fileName: handle.name, mime };
  } catch (err) {
    if (isAbort(err)) {
      return null;
    }
    // E.g. the browser refused the picker. Fall back to a plain download rather than failing.
    return { kind: "download", fileName: suggestedName, mime };
  }
}

/**
 * Write a file to a destination from `chooseDestination`. Errors writing a chosen file (disk
 * full, no permission) are real failures and are thrown, not hidden behind a download.
 */
export async function writeToDestination(
  destination: Destination,
  bytes: Uint8Array,
): Promise<SaveOutcome> {
  if (destination.kind === "download") {
    return download(bytes, destination.fileName, destination.mime);
  }
  const { target } = destination;
  let seen: FileSeen | undefined;
  if (target.kind === "path") {
    seen = await tauriWrite(target.path, bytes, target.seen);
  } else {
    const now = target.seen && (await look(target.handle));
    if (now && (now.size !== target.seen?.size || now.modified !== target.seen.modified)) {
      throw new FileChangedError();
    }
    await handleWrite(target.handle, bytes, destination.mime);
    seen = (await look(target.handle)) ?? undefined;
  }
  return { result: "saved", target: { ...target, seen }, fileName: destination.fileName };
}

/**
 * Browsers only: files to open, with their handles, so they can be opened again another time.
 * Resolves to an empty list if the user cancelled. Rejects where the browser has no such picker.
 */
export async function chooseHandles(extensions: string[]): Promise<FileHandle[]> {
  const fsWindow = window as FileSystemAccessWindow;
  if (!fsWindow.showOpenFilePicker) {
    throw new Error("This browser can't open files again.");
  }
  try {
    return await fsWindow.showOpenFilePicker({
      multiple: true,
      types: [{ description: "Documents", accept: { "application/pdf": extensions } }],
    });
  } catch (err) {
    if (isAbort(err)) {
      return [];
    }
    throw err;
  }
}

/** Choose a destination and write to it in one go, for bytes that are already at hand. */
export async function saveFile(
  bytes: Uint8Array,
  suggestedName: string,
  target?: SaveTarget,
): Promise<SaveOutcome> {
  const destination = await chooseDestination(suggestedName, target);
  if (!destination) {
    return { result: "cancelled" };
  }
  return writeToDestination(destination, bytes);
}

export interface NamedFile {
  name: string;
  bytes: Uint8Array;
}

/**
 * A name not yet taken in a folder: "report (page-1).pdf", else "report (page-1) 2.pdf", and
 * so on. `taken` also covers names chosen earlier in the same batch.
 */
export async function unusedName(
  name: string,
  exists: (candidate: string) => Promise<boolean>,
  taken: ReadonlySet<string> = new Set(),
): Promise<string> {
  const stem = name.replace(/\.pdf$/i, "");
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${stem} ${n}.pdf`;
    if (!taken.has(candidate.toLowerCase()) && !(await exists(candidate))) {
      return candidate;
    }
  }
}

/** A folder to write several files into, or downloads when there's no folder picker. */
export type Folder =
  | { kind: "path"; path: string }
  | { kind: "handle"; handle: DirectoryHandle }
  | { kind: "download" };

/**
 * Ask for a folder to save several PDFs into (e.g. the parts of a split). Resolves to null
 * if the user cancelled. Call it straight from the click handler, like `chooseDestination`.
 */
export async function chooseFolder(): Promise<Folder | null> {
  if (isTauri()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const folder = await startFolder();
    const path = await open({
      directory: true,
      title: "Choose a folder for the new files",
      defaultPath: folder,
    });
    if (typeof path !== "string") {
      return null;
    }
    if (folder !== undefined) {
      lastFolder = path;
    }
    return { kind: "path", path };
  }
  const fsWindow = window as FileSystemAccessWindow;
  if (!fsWindow.showDirectoryPicker) {
    return { kind: "download" };
  }
  try {
    return { kind: "handle", handle: await fsWindow.showDirectoryPicker({ mode: "readwrite" }) };
  } catch (err) {
    if (isAbort(err)) {
      return null;
    }
    // Refused for another reason: fall back to downloads.
    return { kind: "download" };
  }
}

/**
 * Write several PDFs into a folder from `chooseFolder`. Existing files are never replaced: a
 * name already in use gets a number added. Downloads let the browser pick unused names.
 */
export async function writeFiles(
  folder: Folder,
  files: readonly NamedFile[],
): Promise<"saved" | "downloaded"> {
  if (folder.kind === "download") {
    for (const file of files) {
      download(file.bytes, file.name);
      // Browsers may drop downloads started in the same instant.
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return "downloaded";
  }

  let exists: (name: string) => Promise<boolean>;
  let write: (name: string, bytes: Uint8Array) => Promise<unknown>;
  if (folder.kind === "path") {
    const fs = await import("@tauri-apps/plugin-fs");
    const separator = folder.path.includes("\\") ? "\\" : "/";
    const pathOf = (name: string) => `${folder.path.replace(/[\\/]$/, "")}${separator}${name}`;
    exists = (name) => fs.exists(pathOf(name));
    write = (name, bytes) => tauriWrite(pathOf(name), bytes);
  } else {
    const dir = folder.handle;
    exists = async (name) => {
      try {
        await dir.getFileHandle(name, { create: false });
        return true;
      } catch (err) {
        if (err instanceof DOMException && err.name === "NotFoundError") {
          return false;
        }
        // A folder with that name: the name is taken, so try the next one.
        if (err instanceof DOMException && err.name === "TypeMismatchError") {
          return true;
        }
        throw err;
      }
    };
    write = async (name, bytes) =>
      handleWrite(await dir.getFileHandle(name, { create: true }), bytes);
  }

  const taken = new Set<string>();
  for (const file of files) {
    const name = await unusedName(file.name, exists, taken);
    taken.add(name.toLowerCase());
    await write(name, file.bytes);
  }
  return "saved";
}

/** "report.pdf" + "pages-1-3" → "report (pages-1-3).pdf". */
export function derivedName(fileName: string, suffix: string): string {
  const stem = fileName.replace(/\.pdf$/i, "");
  return `${stem} (${suffix}).pdf`;
}
