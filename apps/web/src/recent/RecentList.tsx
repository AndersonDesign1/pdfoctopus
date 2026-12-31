// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The recent files on the start screen, loaded only when there's a list to show.

import { isTauri } from "@tauri-apps/api/core";
import { formatBytes } from "../ui/format";
import { Icon } from "../ui/icons";
import { openedLabel } from "./openedLabel";
import type { RecentEntry, RecentFiles, RecentFilesState } from "./recentFiles";
import "./recent.css";

function Row({
  file,
  disabled,
  onOpen,
  onPin,
  onRemove,
}: {
  file: RecentEntry;
  disabled: boolean;
  onOpen(): void;
  onPin(): void;
  onRemove(): void;
}) {
  const details = file.missing
    ? "Not where it was"
    : `${openedLabel(file.opened, Date.now())} · ${formatBytes(file.size)}`;
  return (
    <li className="recent-file">
      <button
        type="button"
        className="recent-open"
        disabled={disabled}
        onClick={onOpen}
        // On the desktop, the folder tells files with the same name apart.
        title={isTauri() ? file.id : undefined}
      >
        <Icon name="file" size={18} />
        <span className="recent-name">{file.name}</span>
        <span className={file.missing ? "recent-details missing" : "recent-details"}>
          {details}
        </span>
      </button>
      <button
        type="button"
        className="tool icon recent-pin"
        aria-label={`Pin ${file.name}`}
        aria-pressed={file.pinned}
        title={file.pinned ? "Unpin" : "Pin: keep it at the top"}
        onClick={onPin}
      >
        <Icon name="pin" size={16} />
      </button>
      <button
        type="button"
        className="tool icon"
        aria-label={`Remove ${file.name} from the list`}
        title="Remove from the list. The file itself stays"
        onClick={onRemove}
      >
        <Icon name="close" size={16} />
      </button>
    </li>
  );
}

export function RecentList({
  recent,
  files,
  disabled,
  onOpen,
  onError,
}: {
  recent: RecentFiles;
  files: RecentFilesState["files"];
  disabled: boolean;
  onOpen(id: string): void;
  onError(err: unknown): void;
}) {
  const change = (made: Promise<void>) => void made.catch(onError);
  return (
    <section className="recent" aria-labelledby="recent-title">
      <div className="recent-head">
        <h3 id="recent-title">Recent files</h3>
        {files.length > 0 && (
          <button type="button" className="link-button" onClick={() => change(recent.clear())}>
            Clear
          </button>
        )}
        <button
          type="button"
          className="link-button"
          title="Stop keeping this list, and empty it"
          onClick={() => change(recent.setEnabled(false))}
        >
          Turn off
        </button>
      </div>
      {files.length === 0 ? (
        <p className="status">Files you open show here. Only this device knows about them.</p>
      ) : (
        <ul className="recent-files" aria-labelledby="recent-title">
          {files.map((file) => (
            <Row
              key={file.id}
              file={file}
              disabled={disabled}
              onOpen={() => onOpen(file.id)}
              onPin={() => change(recent.pin(file.id, !file.pinned))}
              onRemove={() => change(recent.remove(file.id))}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
