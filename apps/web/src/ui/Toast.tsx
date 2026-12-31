// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What just happened ("Saved report.pdf."), or an error: a card that slides in at the side.
// Its two live regions are always in the page, even when empty, so screen readers announce what
// appears in them. A message that has had its time is only hidden from sight: it can still be
// read with a screen reader, and showing the next one doesn't add or remove a region.

import { useEffect, useState } from "react";
import { Icon } from "./icons";
import type { ToastMessage } from "./toastTime";
import { isOngoing, toastTime } from "./toastTime";

/** `message` is a new object each time, so the same words said twice show twice. */
export function Toast({ message }: { message: ToastMessage }) {
  const { text, alert } = message;
  const [closed, setClosed] = useState<ToastMessage>();
  // Someone is reading it, or about to press Close: don't take it away. Two things can hold it,
  // and it waits for both to let go.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const held = hovered || focused;
  const shown = text !== "" && closed !== message;

  useEffect(() => {
    const time = toastTime(message);
    if (!shown || held || time === null) {
      return;
    }
    const timer = setTimeout(() => setClosed(message), time);
    return () => clearTimeout(timer);
  }, [message, shown, held]);

  function close() {
    setHovered(false);
    setFocused(false);
    setClosed(message);
    // The button goes away: don't leave the keyboard nowhere (no document: the start screen).
    const next = document.getElementById("pdfo-document") ?? document.getElementById("pdfo-main");
    next?.focus({ preventScroll: true });
  }

  const tone = alert ? "error" : isOngoing(text) ? "ongoing" : "done";
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only pauses the timer while it's read
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions: only a shortcut or a pause for the pointer; the keyboard has its own way
    <div
      className={shown ? `pdfo-toast ${tone}` : "visually-hidden"}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      {shown && (
        <span className="pdfo-toast-icon" aria-hidden="true">
          {tone !== "ongoing" && <Icon name="info" size={18} />}
        </span>
      )}
      <div className="pdfo-toast-text">
        <p role="status">{alert ? "" : text}</p>
        <p role="alert">{alert ? text : ""}</p>
      </div>
      {shown && (
        <button
          type="button"
          className="tool icon pdfo-toast-close"
          aria-label="Close message"
          onClick={close}
        >
          <Icon name="close" size={16} />
        </button>
      )}
    </div>
  );
}
