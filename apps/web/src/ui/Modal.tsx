// SPDX-License-Identifier: AGPL-3.0-or-later

import type { ReactNode } from "react";
import { useEffect, useId, useRef } from "react";

/**
 * A native modal <dialog>: focus moves to its first control (the password field, say), or to
 * one marked `data-autofocus`, stays inside while it's open, and Escape closes it. When it closes, focus goes
 * back to what had it before (usually the button that opened it), so keyboard users carry on
 * where they were.
 */
export function Modal({
  title,
  onClose,
  describedBy,
  children,
}: {
  title: string;
  onClose(): void;
  /** The id of the text that says what the dialog is for, read out when it opens. */
  describedBy?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    // What had the focus before the dialog opened (the dialog itself is not shown yet).
    const opener = document.activeElement;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
    // The browser focuses the first control; a dialog can mark a better one (React doesn't
    // write `autofocus` into the page, so the dialog can't see that).
    dialog?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      // Removing an open dialog leaves the focus nowhere: give it back, unless it has already
      // moved on (to another dialog, say), or what had it is gone.
      const focus = document.activeElement;
      if (focus && focus !== document.body && !dialog?.contains(focus)) {
        return;
      }
      if (!(opener instanceof HTMLElement) || opener === document.body) {
        return;
      }
      // After this render. The button may be disabled for a moment by what the dialog started
      // (a page move, say): wait for it, for up to two seconds, unless the focus moves on.
      let tries = 0;
      const giveBack = () => {
        const now = document.activeElement;
        if ((now && now !== document.body) || !opener.isConnected) {
          return;
        }
        if ((opener as HTMLButtonElement).disabled && tries++ < 40) {
          setTimeout(giveBack, 50);
          return;
        }
        opener.focus();
      };
      requestAnimationFrame(giveBack);
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="pdfo-dialog"
      aria-labelledby={titleId}
      aria-describedby={describedBy}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <h2 id={titleId}>{title}</h2>
      {children}
    </dialog>
  );
}
