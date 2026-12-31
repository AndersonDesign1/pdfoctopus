// SPDX-License-Identifier: AGPL-3.0-or-later
//
// "A new version is ready", for the web and for the desktop app. Each is a polite live region
// of its own (always in the page, like the status line), so the update is announced without
// interrupting, and doesn't replace other messages.

import type { ReactNode } from "react";
import { updateAnnouncement } from "../desktopUpdate";
import { ReleaseNotes } from "../ReleaseNotes";
import type { Updates } from "./useUpdates";

function NoticeButton({ onClick, children }: { onClick(): void; children: ReactNode }) {
  return (
    <button type="button" className="button secondary" onClick={onClick}>
      {children}
    </button>
  );
}

/** What the user can do about a desktop update, at each step. */
function DesktopActions({ updates }: { updates: Updates }) {
  const { desktop } = updates;
  const notNow = <NoticeButton onClick={updates.dismiss}>Not now</NoticeButton>;
  switch (desktop.kind) {
    case "ask":
      return (
        <>
          <NoticeButton onClick={() => updates.chooseChecks(true)}>
            Yes, look for updates
          </NoticeButton>
          <NoticeButton onClick={() => updates.chooseChecks(false)}>No</NoticeButton>
        </>
      );
    case "available":
      return (
        <>
          <NoticeButton onClick={() => void updates.install()}>Download and install</NoticeButton>
          {notNow}
          {desktop.update.notes && (
            <details className="update-notes">
              <summary>What's new</summary>
              <ReleaseNotes markdown={desktop.update.notes} />
            </details>
          )}
        </>
      );
    case "downloading":
      return (
        <progress
          // Without a known size the bar just shows that something is happening.
          value={desktop.total ? desktop.done : undefined}
          max={desktop.total || undefined}
          aria-label="Update download"
        />
      );
    case "downloaded":
      return (
        <>
          <NoticeButton onClick={() => void updates.install()}>Install now</NoticeButton>
          {notNow}
        </>
      );
    case "latest":
    case "failed":
      return <NoticeButton onClick={updates.dismiss}>OK</NoticeButton>;
    default:
      return null;
  }
}

export function UpdateNotice({ updates }: { updates: Updates }) {
  return (
    <>
      <div className="update-notice">
        <p className="status" aria-live="polite" aria-atomic="true">
          {updates.ready ? "A new version of PDFoctopus is ready. Reload the page to update." : ""}
        </p>
        {updates.ready && <NoticeButton onClick={updates.reload}>Reload now</NoticeButton>}
      </div>
      {/* Only the desktop app gets here, and only once its build can update. */}
      <div className="update-notice">
        {/* Announced once per step: the download's progress is the bar, not this text. */}
        <p className="status" aria-live="polite" aria-atomic="true">
          {updateAnnouncement(updates.desktop)}
        </p>
        <DesktopActions updates={updates} />
      </div>
    </>
  );
}

/** The footer's settings for looking for updates, once this build can update itself. */
export function UpdateSettings({ updates }: { updates: Updates }) {
  if (!updates.available) {
    return null;
  }
  return (
    <span className="footer-updates">
      <label>
        <input
          type="checkbox"
          checked={updates.checkAtStart}
          onChange={(e) => updates.chooseChecks(e.currentTarget.checked)}
        />{" "}
        Look for updates at start
      </label>
      <button
        type="button"
        className="link-button"
        disabled={["checking", "downloading", "installing"].includes(updates.desktop.kind)}
        onClick={updates.checkNow}
      >
        Check for updates
      </button>
    </span>
  );
}
