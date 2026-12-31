// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Dropping files on the app: a picture goes on the page of an open document, anything else is
// opened.

import { useEffect, useRef, useState } from "react";
import type { Workspace } from "./useWorkspace";

/**
 * Whether a file looks like a picture to place: by its type, or by its name when the browser
 * doesn't know the type. pictureToImage checks what's really inside.
 */
function isPictureFile(file: File): boolean {
  return file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name);
}

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

/** What dropping something now would do, or null while nothing is dragged over. */
export function useFileDrop(ws: Workspace): { picture: boolean } | null {
  const [dragging, setDragging] = useState(false);
  const { view, dialogs } = ws;
  const { passwordPrompt, consent } = view.state;
  /** A picture can be placed: a document is open and nothing else is in progress. */
  const picture = !!view.doc && !view.locked && !dialogs.current && !passwordPrompt && !consent;

  function take(files: File[]) {
    const documents = files.filter((file) => !isPictureFile(file));
    const [image] = files;
    if (documents.length === 0 && image && picture) {
      void ws.stamps.placePicture(image);
    } else {
      // Pictures dropped along with documents, or that can't be placed now: only the documents
      // are opened, or the message says that a picture can't be.
      const toOpen = documents.length > 0 ? documents : files.slice(0, 1);
      void ws.app.tabs.openAll(toOpen.map((file) => ({ file })));
    }
  }
  const latest = useRef(take);
  latest.current = take;

  // Installed once, so the enter/leave counter survives re-renders.
  useEffect(() => {
    let depth = 0;
    /** Handles the event if files are being dragged. */
    const withFiles = (handle: (e: DragEvent) => void, claim: boolean) => (e: DragEvent) => {
      if (hasFiles(e)) {
        if (claim) {
          e.preventDefault();
        }
        handle(e);
        setDragging(depth > 0);
      }
    };
    const listeners = {
      dragenter: withFiles(() => {
        depth++;
      }, true),
      dragover: withFiles((e) => {
        if (e.dataTransfer) {
          e.dataTransfer.dropEffect = "copy";
        }
      }, true),
      dragleave: withFiles(() => {
        depth = Math.max(0, depth - 1);
      }, false),
      drop: withFiles((e) => {
        depth = 0;
        latest.current(Array.from(e.dataTransfer?.files ?? []));
      }, true),
    };
    const all = Object.entries(listeners) as [keyof typeof listeners, (e: DragEvent) => void][];
    for (const [name, listener] of all) {
      window.addEventListener(name, listener);
    }
    return () => {
      for (const [name, listener] of all) {
        window.removeEventListener(name, listener);
      }
    };
  }, []);

  return dragging ? { picture } : null;
}
