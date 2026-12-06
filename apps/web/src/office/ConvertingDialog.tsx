// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Shown while Microsoft Office converts a Word, Excel or PowerPoint file (desktop app only).
// Office doesn't say how far it has got, so the bar only shows that it's working; Cancel (or
// Escape) stops Office. A cancel always takes effect (startOfficeConversion): before Office
// has started, it never starts, and a PDF that arrives afterwards is dropped.

import { useId, useState } from "react";
import { Modal } from "../ui/Dialogs";
import { convertingMessage, OFFICE_APP_NAMES, type OfficeApp } from "./convert";

export function ConvertingDialog({
  fileName,
  app,
  onCancel,
}: {
  fileName: string;
  app: OfficeApp;
  onCancel(): void;
}) {
  const [cancelling, setCancelling] = useState(false);
  const descriptionId = useId();
  const cancel = () => {
    if (cancelling) return;
    setCancelling(true);
    onCancel();
  };
  return (
    <Modal title="Converting to PDF" onClose={cancel} describedBy={descriptionId}>
      <p id={descriptionId}>{convertingMessage(fileName, app)}</p>
      <progress aria-label={`Converting ${fileName}`} />
      <p className="status">
        {cancelling
          ? "Stopping the conversion…"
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
