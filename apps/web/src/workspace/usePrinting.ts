// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Printing: the pages are made ready here, then the browser's or the system's print window
// takes over (print/printPages.ts).

import { isFatalEngineError } from "@pdfoctopus/core";
import { useRef } from "react";
import { messageOf } from "../session/messages";
import type { WorkspaceContext } from "./context";

export function usePrinting({ session, dialogs }: WorkspaceContext) {
  const stopping = useRef<AbortController | null>(null);

  function print(pages: number[]) {
    const { doc } = session;
    if (!doc) {
      return;
    }
    const controller = new AbortController();
    stopping.current = controller;
    const progress = (done: number, total: number) =>
      dialogs.change("print", { progress: { done, total }, error: undefined });
    progress(0, pages.length);
    void session.run("print", async (pdf) => {
      try {
        // Text still being typed in a form field (Ctrl+P) goes in first.
        await session.commitFormDraft?.(pdf);
        const { printMessage, printPages } = await import("../print/printPages");
        const result = await printPages({
          client: pdf,
          pages,
          sizes: session.doc?.info.pages ?? doc.info.pages,
          fileName: doc.fileName,
          signal: controller.signal,
          onProgress: progress,
        });
        if (result === "stopped") {
          // The dialog stays, for fewer pages perhaps.
          dialogs.change("print", { progress: undefined });
        } else {
          dialogs.close("print");
        }
        const message = printMessage(result);
        if (message) {
          session.say(message);
        }
      } catch (err) {
        if (isFatalEngineError(err)) {
          dialogs.close("print");
          throw err;
        }
        dialogs.change("print", { progress: undefined, error: messageOf(err) });
      }
    });
  }

  return { print, stop: () => stopping.current?.abort() };
}
