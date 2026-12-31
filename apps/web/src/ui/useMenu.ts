// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A button that shows a list of things to do. It closes on Escape (back to its button) and on a
// press anywhere else.

import { useEffect, useRef, useState } from "react";

export function useMenu() {
  const [open, setOpen] = useState(false);
  /** Around the button and its list; the button has the class `menu-button`. */
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointer = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Only the menu's: not the find box around it, or the tool in use.
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        ref.current?.querySelector<HTMLElement>(".menu-button")?.focus();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        // "Find an action" opens over it.
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  return {
    open,
    ref,
    toggle: () => setOpen((now) => !now),
    /** Do something from the menu, and close it. */
    run(action: () => void) {
      setOpen(false);
      // The menu's items go when it closes, so a dialog hands the focus back to the button.
      ref.current?.querySelector<HTMLElement>(".menu-button")?.focus();
      action();
    },
  };
}
