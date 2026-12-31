// SPDX-License-Identifier: AGPL-3.0-or-later
//
// "What's new": the few things worth trying after an update, each with a way to try it. All the
// changes are in the changelog. Rewritten for each release with something to show (news.ts).

import { SOURCE_CODE_URL } from "@pdfoctopus/ui";
import type { ReactNode } from "react";
import type { IconName } from "../ui/icons";
import { Icon } from "../ui/icons";
import { Modal } from "../ui/Modal";
import "./welcome.css";

function News({
  icon,
  title,
  children,
  action,
}: {
  icon: IconName;
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <li>
      <Icon name={icon} size={20} />
      <div>
        <h3>{title}</h3>
        <p>{children}</p>
        {action}
      </div>
    </li>
  );
}

function Switch({ on, onChange, children }: { on: boolean; onChange(): void; children: string }) {
  return (
    <label className="whats-new-switch">
      <input type="checkbox" checked={on} onChange={onChange} /> {children}
    </label>
  );
}

export function WhatsNew({
  desktop,
  recent,
  autosave,
  onOpenFiles,
  onRecent,
  onAutosave,
  onClose,
}: {
  desktop: boolean;
  /** Whether recent files are kept; undefined where they can't be. */
  recent: boolean | undefined;
  autosave: boolean;
  onOpenFiles(): void;
  onRecent(): void;
  onAutosave(): void;
  onClose(): void;
}) {
  return (
    <Modal title="What's new in PDFoctopus" onClose={onClose}>
      <ul className="whats-new">
        <News
          icon="file"
          title="Several PDFs at once"
          action={
            <button type="button" className="link-button" onClick={onOpenFiles}>
              Open some files
            </button>
          }
        >
          Each one gets a tab. Choose or drop several files together, or open one while another is
          open.
        </News>
        {recent !== undefined && (
          <News
            icon="pin"
            title="Recent files"
            action={
              <Switch on={recent} onChange={onRecent}>
                Keep a list of recent files
              </Switch>
            }
          >
            Open the files you used last from the start screen, and pin the ones you need often. The
            list stays on this device.
          </News>
        )}
        <News icon="pages" title="Print">
          Press Ctrl+P (⌘P on a Mac), or choose Print under More. Changes you haven't saved are
          printed too.
        </News>
        <News
          icon="editText"
          title="Save by itself"
          action={
            <Switch on={autosave} onChange={onAutosave}>
              Save by itself
            </Switch>
          }
        >
          Changes are saved a few seconds after you make them, once the file has been saved
          {desktop ? " or opened" : " by you"}.
        </News>
        {desktop && (
          <News icon="info" title="Save writes to your file">
            Save now changes the file you opened, without asking where. To keep the original, use
            Save as.
          </News>
        )}
      </ul>
      <div className="pdfo-dialog-actions whats-new-actions">
        <a href={`${SOURCE_CODE_URL}/blob/main/CHANGELOG.md`} target="_blank" rel="noreferrer">
          See every change
        </a>
        <button type="button" className="button" data-autofocus onClick={onClose}>
          Got it
        </button>
      </div>
    </Modal>
  );
}
