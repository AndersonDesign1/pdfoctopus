// SPDX-License-Identifier: AGPL-3.0-or-later
//
// "A new version is ready", for the web and for the desktop app. The card's text is a polite live
// region of its own (always in the page, like the status line), so the update is announced
// without interrupting, and doesn't replace other messages.

import type { ReactNode } from "react";
import { useId } from "react";
import { updateAnnouncement } from "../desktopUpdate";
import { ReleaseNotes } from "../ReleaseNotes";
import { Modal } from "../ui/Modal";
import type { Updates } from "./useUpdates";

function NoticeButton({
  onClick,
  primary = false,
  children,
}: {
  onClick(): void;
  primary?: boolean;
  children: ReactNode;
}) {
  return (
    <button type="button" className={primary ? "button" : "button secondary"} onClick={onClick}>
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
          <NoticeButton primary onClick={() => updates.chooseChecks(true)}>
            Yes, look for updates
          </NoticeButton>
          <NoticeButton onClick={() => updates.chooseChecks(false)}>No</NoticeButton>
        </>
      );
    case "available":
      return (
        <>
          <NoticeButton primary onClick={() => void updates.install()}>
            Download and install
          </NoticeButton>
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
          <NoticeButton primary onClick={() => void updates.install()}>
            Install now
          </NoticeButton>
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

/** What to say, and what can be done about it. The web app and the desktop app each have their own. */
function contentOf(updates: Updates) {
  if (updates.ready) {
    return {
      title: "A new version is ready",
      text: "A new version of PDFoctopus is ready. Reload the page to update.",
      // A pop-up once: it would come straight back while another tab keeps the old version going.
      asks: !updates.reloaded,
      actions: (
        <>
          <NoticeButton primary onClick={updates.reload}>
            Reload now
          </NoticeButton>
          <NoticeButton onClick={updates.reloadLater}>Not now</NoticeButton>
        </>
      ),
      close: updates.reloadLater,
    };
  }
  const { kind } = updates.desktop;
  return {
    title: kind === "ask" ? "Look for updates?" : "Update PDFoctopus",
    // Announced once per step: the download's progress is the bar, not this text.
    text: updateAnnouncement(updates.desktop),
    asks: kind === "ask" || kind === "available",
    actions: <DesktopActions updates={updates} />,
    close: updates.dismiss,
  };
}

/**
 * A pop-up in the middle when nothing else is going on (`quiet`), so it can't be missed. Otherwise
 * a card in the corner: a pop-up would take the focus from whoever is working, and what they type.
 */
export function UpdateNotice({ updates, quiet }: { updates: Updates; quiet: boolean }) {
  const { title, text, asks, actions, close } = contentOf(updates);
  const textId = useId();
  const popUp = quiet && asks;
  const card = text !== "" && !popUp;
  return (
    <>
      <div className={card ? "pdfo-update" : "visually-hidden"}>
        <p aria-live="polite" aria-atomic="true">
          {card ? text : ""}
        </p>
        {card && <div className="pdfo-update-actions">{actions}</div>}
      </div>
      {popUp && (
        <Modal title={title} onClose={close} describedBy={textId}>
          <p id={textId}>{text}</p>
          <div className="pdfo-update-actions">{actions}</div>
        </Modal>
      )}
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
