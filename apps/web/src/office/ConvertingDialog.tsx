// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Shown while Microsoft Office (desktop app), or the conversion server (web app, after the
// user agreed to send the file), converts a Word, Excel or PowerPoint file.
// Office doesn't say how far it has got, so the bar only shows that it's working; Cancel (or
// Escape) stops Office. A cancel always takes effect (startOfficeConversion): before Office
// has started, it never starts, and a PDF that arrives afterwards is dropped.

import { useId, useState } from "react";
import { Modal } from "../ui/Dialogs";
import type { OfficeApp } from "./convert";
import { convertingMessage, OFFICE_APP_NAMES } from "./convert";

export function ConvertingDialog({
  fileName,
  app,
  server = false,
  onCancel,
}: {
  fileName: string;
  app: OfficeApp;
  /** Converted on PDFoctopus's conversion server (the web app). */
  server?: boolean;
  onCancel(): void;
}) {
  const [cancelling, setCancelling] = useState(false);
  const descriptionId = useId();
  const cancel = () => {
    if (cancelling) {
      return;
    }
    setCancelling(true);
    onCancel();
  };
  return (
    <Modal title="Converting to PDF" onClose={cancel} describedBy={descriptionId}>
      <p id={descriptionId}>{convertingMessage(fileName, app, server)}</p>
      <progress aria-label={`Converting ${fileName}`} />
      <p className="status">
        {cancelling
          ? "Stopping the conversion…"
          : server
            ? "The file is being sent and converted; it's deleted from the server once the PDF " +
              "is made. This can take up to a minute. Your original file isn't changed."
            : `${OFFICE_APP_NAMES[app]} works in the background, on this PC; nothing is ` +
              "uploaded. Large files can take a few minutes. Your original file isn't changed."}
      </p>
      <div className="pdfo-dialog-actions">
        <button
          type="button"
          className="button secondary"
          // Not `disabled`, which would drop the focus out of the dialog; pressing it again
          // does nothing.
          aria-disabled={cancelling}
          onClick={cancel}
          data-autofocus
        >
          Cancel
        </button>
      </div>
    </Modal>
  );
}
