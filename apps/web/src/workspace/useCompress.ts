// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Compress: a smaller copy of the file, by preset or to a target size. The open file never
// changes.

import type { PdfWorkerClient } from "@pdfoctopus/core";
import { CompressCancelled, isFatalEngineError } from "@pdfoctopus/core";
import { useRef } from "react";
import type { CompressOutcome, CompressRequest } from "../compress/CompressDialog";
import { formatSize } from "../compress/formatSize";
import { chooseDestination, derivedName, writeToDestination } from "../saveFile";
import { messageOf } from "../session/messages";
import type { WorkspaceContext } from "./context";

export function useCompress({ session, dialogs }: WorkspaceContext) {
  /** The last compressed copy's bytes, kept out of state (they can be large). */
  const copy = useRef<Uint8Array | null>(null);
  /** Stops a search for a target size after the compression in progress. */
  const search = useRef<AbortController | null>(null);

  function open() {
    copy.current = null;
    dialogs.open({ kind: "compress" });
    // Where the bytes go: worked out in the worker, so the dialog opens at once and fills in.
    void session.run("measure the file", async (pdf) => {
      try {
        dialogs.change("compress", { breakdown: await pdf.sizeBreakdown() });
      } catch (err) {
        // The breakdown is only extra information: the dialog works without it.
        if (isFatalEngineError(err)) {
          throw err;
        }
      }
    });
  }

  function close() {
    copy.current = null;
    dialogs.close("compress");
  }

  /** Make the copy that was asked for, and say how it went. */
  async function make(pdf: PdfWorkerClient, request: CompressRequest): Promise<CompressOutcome> {
    if ("preset" in request) {
      const result = await pdf.compressedCopy(request.preset);
      copy.current = result.bytes;
      return {
        mode: "preset",
        preset: request.preset,
        size: result.bytes.byteLength,
        images: result.images,
      };
    }
    search.current = new AbortController();
    dialogs.change("compress", { searching: true });
    const result = await pdf.compressToTarget(request.target, { signal: search.current.signal });
    copy.current = result.bytes;
    return {
      mode: "target",
      preset: "balanced",
      size: result.bytes.byteLength,
      images: result.images,
      target: {
        bytes: request.target,
        reached: result.reached,
        over: result.over,
        attempts: result.attempts,
        setting: result.setting,
      },
    };
  }

  function run(request: CompressRequest) {
    void session.run("compress the file", async (pdf) => {
      try {
        const outcome = await make(pdf, request);
        dialogs.change("compress", { outcome, error: undefined });
      } catch (err) {
        if (isFatalEngineError(err)) {
          throw err;
        }
        copy.current = null;
        dialogs.change("compress", {
          outcome: undefined,
          error:
            err instanceof CompressCancelled ? "Stopped. Nothing was changed." : messageOf(err),
        });
      } finally {
        search.current = null;
        dialogs.change("compress", { searching: false });
      }
    });
  }

  function save() {
    const bytes = copy.current;
    const fileName = session.doc?.fileName ?? "document.pdf";
    if (!bytes) {
      return;
    }
    void session.run("save the compressed copy", async () => {
      const destination = await chooseDestination(derivedName(fileName, "compressed"));
      if (!destination) {
        session.say("Not saved.");
        return;
      }
      const outcome = await writeToDestination(destination, bytes);
      close();
      session.say(
        `Saved the compressed copy (${formatSize(bytes.byteLength)}) as ` +
          `${outcome.fileName ?? "a new PDF"}. The open file isn't changed.`,
      );
    });
  }

  return { open, close, run, save, stop: () => search.current?.abort() };
}
