// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The neutral notice offering unsaved changes that were kept after a crash or a closed tab.

import type { RecoveryRecord } from "./recoveryStore";

/** "Recovered unsaved changes to report.pdf from 21 Dec 2026, 14:03." */
export function recoveryMessage(record: RecoveryRecord, locale?: string): string {
  const time = new Date(record.savedAt).toLocaleString(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return `Recovered unsaved changes to ${record.fileName} from ${time}.`;
}

export function RecoveryNotice({
  record,
  onRestore,
  onDiscard,
}: {
  record: RecoveryRecord;
  onRestore: () => void;
  onDiscard: () => void;
}) {
  return (
    <div className="update-notice">
      <p className="status" aria-live="polite" aria-atomic="true">
        {recoveryMessage(record)}
      </p>
      <button type="button" className="button secondary" onClick={onRestore}>
        Restore
      </button>
      <button type="button" className="button secondary" onClick={onDiscard}>
        Discard
      </button>
    </div>
  );
}
