// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Web app: asks new users once whether to keep a list of recent files. Without a yes, nothing is.

import { Modal } from "../ui/Modal";

export function RecentOffer({ onYes, onNo }: { onYes(): void; onNo(): void }) {
  return (
    <Modal title="Keep a list of recent files?" onClose={onNo} describedBy="pdfo-recent-offer">
      <p id="pdfo-recent-offer">
        Next time, open the files you used last straight from the start screen. The list stays in
        this browser and says where the files are, never what's in them. You can turn it off
        whenever you like.
      </p>
      <div className="pdfo-dialog-actions">
        <button type="button" className="button secondary" onClick={onNo}>
          No thanks
        </button>
        <button type="button" className="button" data-autofocus onClick={onYes}>
          Keep a list
        </button>
      </div>
    </Modal>
  );
}
