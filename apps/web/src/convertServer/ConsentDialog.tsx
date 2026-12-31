// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Asked every time, before any file is sent to PDFoctopus's conversion server (web app only):
// what is sent, where, what happens to it, and how many conversions are left today. Nothing
// is sent unless "Send and convert" is pressed; closing the dialog, Cancel or Escape sends
// nothing. The limits come from the server (`status`, which sends no file), asked only once
// this dialog is open.

import type { Status } from "@pdfoctopus/convert-api";
import { LOW_LEFT, leftToday } from "@pdfoctopus/convert-api";
import { useEffect, useId, useState } from "react";
import { Modal } from "../ui/Dialogs";
import type { TimeOptions } from "./client";
import { status as fetchStatus, resetPhrase, ServerConvertError } from "./client";

export type ConsentState =
  { kind: "loading" } | { kind: "ready"; status: Status } | { kind: "error"; message: string };

/** What the dialog says will be sent: "Budget.xlsx", or "3 pages of Report.pdf". */
export interface ConsentRequest {
  what: string;
  /** What comes back: "a PDF". */
  result: string;
}

export function ConsentDialog({
  request,
  onAccept,
  onCancel,
  loadStatus = fetchStatus,
  initial,
}: {
  request: ConsentRequest;
  onAccept(): void;
  onCancel(): void;
  loadStatus?: () => Promise<Status>;
  /** For tests (rendered on the server, where effects don't run). */
  initial?: ConsentState;
}) {
  const [state, setState] = useState<ConsentState>(initial ?? { kind: "loading" });
  const descriptionId = useId();
  useEffect(() => {
    if (initial) {
      return;
    }
    let current = true;
    loadStatus().then(
      (status) => current && setState({ kind: "ready", status }),
      (err) =>
        current &&
        setState({
          kind: "error",
          message:
            err instanceof ServerConvertError
              ? err.message
              : "PDFoctopus's conversion server couldn't be reached.",
        }),
    );
    return () => {
      current = false;
    };
  }, [loadStatus, initial]);

  const left = state.kind === "ready" ? leftToday(state.status) : null;
  const canSend = state.kind === "ready" && state.status.enabled && left !== null && left > 0;
  return (
    <Modal title="Convert on PDFoctopus's server?" onClose={onCancel} describedBy={descriptionId}>
      <div id={descriptionId}>
        <p>
          The browser can't make {request.result} from this by itself, so {request.what} would be
          sent to PDFoctopus's conversion server, over an encrypted connection.
        </p>
        <ul>
          <li>
            Only the file is sent, not its name. It's used for this conversion and nothing else.
          </li>
          <li>
            It's deleted from the server as soon as {request.result} is made (or the conversion
            fails), and nothing about it is logged.
          </li>
          <li>
            The server has no internet access, so nothing in the file can fetch anything while it's
            converted.
          </li>
        </ul>
      </div>
      <p className="status" aria-live="polite">
        {statusLine(state, left)}
      </p>
      <div className="pdfo-dialog-actions">
        <button type="button" className="button secondary" onClick={onCancel} data-autofocus>
          Cancel
        </button>
        {canSend && (
          <button type="button" className="button" onClick={onAccept}>
            Send and convert
          </button>
        )}
      </div>
    </Modal>
  );
}

/**
 * The line under the explanation: the limits and when they reset (in the user's own time), or
 * why nothing can be sent now.
 */
export function statusLine(
  state: ConsentState,
  left: number | null,
  time: TimeOptions = {},
): string {
  if (state.kind === "loading") {
    return "Checking the conversion server…";
  }
  if (state.kind === "error") {
    return `${state.message} Nothing was sent.`;
  }
  const { status } = state;
  if (!status.enabled) {
    return "Conversions on PDFoctopus's server are switched off right now. Nothing was sent.";
  }
  const size = `Files up to ${status.maxFileBytes / (1024 * 1024)} MB`;
  const resets = `resets ${resetPhrase(status.resetsAt, time)}`;
  // Everyone's conversions together run out before this person's own.
  const shared =
    status.globalLeft !== null && status.ipLeft !== null && status.globalLeft < status.ipLeft;
  if (left === null || left <= 0) {
    return shared
      ? `PDFoctopus's conversions for today are used up; they reset ${resetPhrase(status.resetsAt, time)}. Nothing was sent.`
      : `No conversions are left today; the limit ${resets}. Nothing was sent.`;
  }
  const only = left <= LOW_LEFT ? "Only " : "";
  const count = shared
    ? `${only}${left} ${left === 1 ? "conversion" : "conversions"} left today for everyone`
    : `${only}${left} of ${status.dailyPerIp} left today`;
  return `${count}, ${resets}. ${size}. Nothing is sent until you press "Send and convert".`;
}
