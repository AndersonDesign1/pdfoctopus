// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Hover tips: rest the pointer on a control (or reach it with Tab) and a small card says what
// it's called, what it does and its shortcut. One card for the whole app, fed by what each
// control already says about itself, so nothing has to be written twice:
//   - its name: aria-label, else its own text;
//   - what it does: data-tip, else its title (moved into data-tip the first time it's shown,
//     so the browser's own tooltip doesn't pop up on top of this one);
//   - its shortcut: aria-keyshortcuts.
// While a card shows for the focused control, the control points at it with
// aria-describedby, so screen readers read the same words.

import { useEffect, useRef, useState } from "react";

const DELAY_MS = 450;
/** Controls that get a card. Plain text with a title (a file name cut short) gets one too. */
const TARGET =
  "[data-tip], [title], [aria-keyshortcuts], button[aria-label], [role='tab'][aria-label], " +
  "input[aria-label]:not([type='search']), select[aria-label]";

interface Tip {
  id: number;
  name: string;
  body: string;
  keys: string;
  x: number;
  y: number;
  below: boolean;
}

const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** "Control+Shift+S Meta+Shift+S" → "Ctrl+Shift+S" (or "⌘⇧S" on a Mac): the first one. */
export function formatKeys(shortcuts: string | null, onMac = mac): string {
  const first = shortcuts?.trim().split(/\s+/)[0];
  if (!first) {
    return "";
  }
  // Split on the pluses between keys, keeping a plus that is itself the key ("Control++").
  const parts = first.split(/\+(?=.)/).filter(Boolean);
  if (onMac) {
    const sym: Record<string, string> = { Control: "⌘", Meta: "⌘", Shift: "⇧", Alt: "⌥" };
    return parts.map((p) => sym[p] ?? p.toUpperCase()).join("");
  }
  return parts.map((p) => (p === "Control" || p === "Meta" ? "Ctrl" : p)).join("+");
}

/** What a title says, without a shortcut in brackets at its end (the card shows that apart). */
export function tipBody(name: string, title: string): string {
  const body = title.replace(/\s*\((?:Ctrl|Shift|Alt|⌘|Enter|Escape|Esc)[^)]*\)\s*$/, "").trim();
  return body.toLowerCase() === name.toLowerCase() ? "" : body;
}

function nameOf(el: Element): string {
  const label = el.getAttribute("aria-label");
  if (label) {
    return label;
  }
  // Its own words, without the parts hidden from screen readers (a shortcut shown on it).
  const copy = el.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
    hidden.remove();
  }
  return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
}

let nextId = 1;

export function Tips() {
  const [tip, setTip] = useState<Tip | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const current = useRef<Element | null>(null);

  useEffect(() => {
    const hide = () => {
      window.clearTimeout(timer.current);
      const el = current.current;
      // Take only the tip's id off, leaving any description the control had of its own.
      const ids = (el?.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
      if (el && ids.includes("pdfo-tip")) {
        const rest = ids.filter((id) => id !== "pdfo-tip");
        if (rest.length) {
          el.setAttribute("aria-describedby", rest.join(" "));
        } else {
          el.removeAttribute("aria-describedby");
        }
      }
      current.current = null;
      setTip(null);
    };

    const show = (el: Element, focused: boolean) => {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        if (!el.isConnected) {
          return;
        }
        // The browser's own tooltip would show too: keep its words, drop the attribute.
        const title = el.getAttribute("title");
        if (title) {
          el.setAttribute("data-tip", title);
          el.removeAttribute("title");
        }
        const name = nameOf(el);
        const body = tipBody(name, el.getAttribute("data-tip") ?? "");
        const keys = formatKeys(el.getAttribute("aria-keyshortcuts"));
        // A control whose own words already say it all, with nothing to add, gets no card.
        if (!body && !keys && (el.textContent ?? "").trim() && !el.getAttribute("data-tip")) {
          return;
        }
        if (!name && !body) {
          return;
        }
        const r = el.getBoundingClientRect();
        // Below, unless that's off the bottom of the window (the dock): then above.
        const below = r.bottom + 96 < window.innerHeight;
        current.current = el;
        if (focused) {
          const ids = (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
          if (!ids.includes("pdfo-tip")) {
            el.setAttribute("aria-describedby", [...ids, "pdfo-tip"].join(" "));
          }
        }
        setTip({
          id: nextId++,
          name,
          body,
          keys,
          x: Math.min(Math.max(r.left + r.width / 2, 130), window.innerWidth - 130),
          y: below ? r.bottom + 8 : r.top - 8,
          below,
        });
      }, DELAY_MS);
    };

    const target = (e: Event) => {
      const el = (e.target as Element | null)?.closest?.(TARGET);
      // Not on a disabled control, and not on the pages themselves (they say what they are).
      if (!el || el.closest(".pdfo-scroller .pdfo-page")) {
        return null;
      }
      return el;
    };

    const onOver = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") {
        return;
      }
      const el = target(e);
      if (el === current.current) {
        return;
      }
      hide();
      if (el) {
        show(el, false);
      }
    };
    const onOut = (e: PointerEvent) => {
      const to = e.relatedTarget as Element | null;
      const el = target(e);
      if (el && to && el.contains(to)) {
        return;
      }
      if (el && (el === current.current || !current.current)) {
        hide();
      }
    };
    const onFocus = (e: FocusEvent) => {
      const el = target(e);
      hide();
      if (el && (e.target as Element).matches(":focus-visible")) {
        show(el, true);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      // Also before the tip shows, so a dismissed one doesn't pop up a moment later.
      if (e.key === "Escape") {
        hide();
      }
    };

    document.addEventListener("pointerover", onOver);
    document.addEventListener("pointerout", onOut);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", hide);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("blur", hide);
    return () => {
      hide();
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointerout", onOut);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("blur", hide);
    };
  }, []);

  if (!tip) {
    return null;
  }
  return (
    <div
      key={tip.id}
      id="pdfo-tip"
      role="tooltip"
      className={tip.below ? "pdfo-tip" : "pdfo-tip above"}
      style={{ left: tip.x, top: tip.y }}
    >
      <span className="pdfo-tip-head">
        <span className="pdfo-tip-name">{tip.name}</span>
        {tip.keys && <kbd>{tip.keys}</kbd>}
      </span>
      {tip.body && <span className="pdfo-tip-body">{tip.body}</span>}
    </div>
  );
}
