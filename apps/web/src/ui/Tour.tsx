// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The first-run tour: a few short steps, each pointing at one part of the app with a tiny
// looping demo of what to do there. The first step is the one place the app says that files
// stay on the device (DESIGN.md). It opens by itself the first time a document is open, and the
// help button in the top bar plays it again. It never blocks the app: clicks go through.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Octopus } from "./icons";

const KEY = "pdfoctopus.tour";

/** Whether the tour has been seen (or can't be remembered, so it doesn't open every time). */
export function tourSeen(): boolean {
  if (seenThisSession) return true;
  try {
    return localStorage.getItem(KEY) === "done";
  } catch {
    return true;
  }
}

/** Seen in this session, for when storage can't remember it (full, or turned off). */
let seenThisSession = false;

function markSeen() {
  seenThisSession = true;
  try {
    localStorage.setItem(KEY, "done");
  } catch {
    // Not remembered; it just won't open by itself again this session.
  }
}

type Demo = "privacy" | "dock" | "pages" | "search" | "save";

export interface TourStep {
  /** A selector for the element the step points at; none for a centred step. */
  target?: string;
  title: string;
  body: string;
  demo: Demo;
}

export const TOUR_STEPS: readonly TourStep[] = [
  {
    title: "Your files stay on this device",
    body: "PDFoctopus works right here in your browser or app. Nothing is uploaded unless you say yes first.",
    demo: "privacy",
  },
  {
    target: '[data-tour="dock"]',
    title: "Pick a job",
    body: "Choose a job down here, and only its tools show above it.",
    demo: "dock",
  },
  {
    target: "#pdfo-thumbs",
    title: "Drag pages to sort them",
    body: "Select pages here, then rotate, move or split them from the Pages job.",
    demo: "pages",
  },
  {
    target: '[data-tour="search"]',
    title: "Find words in the file",
    body: "Type here and press Enter to jump from match to match.",
    demo: "search",
  },
  {
    target: '[data-tour="actions"]',
    title: "Find any action",
    body: "Press Ctrl+K, or ⌘K on a Mac, and type what you want to do. Enter runs it.",
    demo: "search",
  },
  {
    target: '[data-tour="save"]',
    title: "Save when you're done",
    body: "Save keeps your changes in the file. Save as, Export and Properties are in the File menu.",
    demo: "save",
  },
];

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

const CARD_WIDTH = 340;
const GAP = 14;
const PAD = 8;

function placeCard(hole: Box | null, vw: number, vh: number): { top: number; left: number } {
  const spot = place(hole, vw, vh);
  // Never above the window: a short window (a phone on its side) keeps Skip and Next in view,
  // and the card scrolls inside itself if it's still too tall.
  return { top: Math.max(GAP, spot.top), left: Math.max(GAP, spot.left) };
}

function place(hole: Box | null, vw: number, vh: number): { top: number; left: number } {
  const width = Math.min(CARD_WIDTH, vw - 2 * GAP);
  if (!hole) return { top: Math.max(GAP, vh / 2 - 180), left: (vw - width) / 2 };
  const left = Math.min(Math.max(GAP, hole.left + hole.width / 2 - width / 2), vw - width - GAP);
  // Above the target when there's room (the dock is at the bottom), otherwise below it, or
  // beside it when it's tall (the page list).
  if (hole.height > vh / 2) {
    const beside = hole.left + hole.width + GAP;
    return { top: Math.max(GAP, hole.top + 24), left: Math.min(beside, vw - width - GAP) };
  }
  if (hole.top > 360) return { top: Math.max(GAP, hole.top - GAP - 320), left };
  return { top: Math.min(hole.top + hole.height + GAP, vh - 340), left };
}

export function Tour({ onClose }: { onClose(): void }) {
  // Steps whose target isn't on screen (the page list is hidden on phones, say) are skipped.
  const [steps] = useState(() =>
    TOUR_STEPS.filter(
      (s) => !s.target || document.querySelector(s.target)?.getClientRects().length,
    ),
  );
  // Where the focus was, to hand it back when the tour closes.
  const [opener] = useState(() => document.activeElement);
  const cardRef = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const [hole, setHole] = useState<Box | null>(null);
  // The window's size, so the card moves and resizes with it even when there's no target.
  const [viewport, setViewport] = useState(() => ({
    vw: window.innerWidth,
    vh: window.innerHeight,
  }));
  const next = useRef<HTMLButtonElement>(null);
  const step = steps[index] ?? steps[0];

  const close = useCallback(() => {
    markSeen();
    // Only when the focus is still on the tour: someone who clicked elsewhere stays there.
    const active = document.activeElement;
    if (!active || active === document.body || cardRef.current?.contains(active)) {
      const back =
        opener instanceof HTMLElement &&
        opener !== document.body &&
        opener.isConnected &&
        !opener.matches('input[type="file"]')
          ? opener
          : document.getElementById("pdfo-document");
      back?.focus();
    }
    onClose();
  }, [onClose, opener]);

  useLayoutEffect(() => {
    const measure = () => {
      setViewport({ vw: window.innerWidth, vh: window.innerHeight });
      const el = step?.target ? document.querySelector(step.target) : null;
      if (!el) {
        setHole(null);
      } else {
        const r = el.getBoundingClientRect();
        setHole({
          top: r.top - PAD,
          left: r.left - PAD,
          width: r.width + 2 * PAD,
          height: r.height + 2 * PAD,
        });
      }
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [step]);

  // Each new step puts the focus back on Next, so Enter walks through the tour.
  useEffect(() => {
    if (index >= 0) next.current?.focus();
  }, [index]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  if (!step) return null;
  const last = index === steps.length - 1;
  const { vw, vh } = viewport;
  const card = placeCard(hole, vw, vh);
  const holeStyle = hole ?? { top: vh / 2, left: vw / 2, width: 0, height: 0 };

  return (
    <div className="pdfo-tour">
      <div
        className="pdfo-tour-hole"
        aria-hidden="true"
        style={{
          top: holeStyle.top,
          left: holeStyle.left,
          width: holeStyle.width,
          height: holeStyle.height,
        }}
      />
      <div
        ref={cardRef}
        className="pdfo-tour-card"
        role="dialog"
        aria-labelledby="pdfo-tour-title"
        aria-describedby="pdfo-tour-body"
        style={{ top: card.top, left: card.left, width: Math.min(CARD_WIDTH, vw - 2 * GAP) }}
      >
        <div className="pdfo-tour-demo" key={step.demo} data-demo={step.demo} aria-hidden="true">
          <TourDemo demo={step.demo} />
        </div>
        <h2 id="pdfo-tour-title" className="pdfo-tour-title">
          {step.title}
        </h2>
        <p id="pdfo-tour-body" className="pdfo-tour-body">
          {step.body}
        </p>
        <div className="pdfo-tour-actions">
          <span className="pdfo-tour-dots" aria-hidden="true">
            {steps.map((s, i) => (
              <span key={s.title} className={i === index ? "current" : undefined} />
            ))}
          </span>
          <span className="visually-hidden">
            Step {index + 1} of {steps.length}
          </span>
          <button type="button" className="tool" onClick={close}>
            Skip
          </button>
          <button
            ref={next}
            type="button"
            className="button"
            onClick={() => (last ? close() : setIndex(index + 1))}
          >
            {last ? "Done" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}

function TourDemo({ demo }: { demo: Demo }) {
  switch (demo) {
    case "privacy":
      return (
        <div className="demo-privacy">
          <Octopus size={72} />
          <span className="demo-lock">
            <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
              <path d="M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4" />
            </svg>
          </span>
        </div>
      );
    case "dock":
      return (
        <div className="demo-dock">
          <span className="demo-dock-pill" />
          <span>Pages</span>
          <span>Sign</span>
          <span>Annotate</span>
          <Cursor />
        </div>
      );
    case "pages":
      return (
        <div className="demo-pages">
          <span className="demo-page-a">Page 1</span>
          <span className="demo-page-b">Page 2</span>
        </div>
      );
    case "search":
      return (
        <div className="demo-search">
          <span className="demo-search-box">
            <span className="demo-search-text">invoice</span>
            <span className="demo-caret" />
          </span>
          <span className="demo-search-hit">1 of 3</span>
        </div>
      );
    case "save":
      return (
        <div className="demo-save">
          <span className="demo-save-button">Save</span>
          <Cursor />
        </div>
      );
  }
}

function Cursor() {
  return (
    <span className="demo-cursor">
      <svg viewBox="0 0 18 20" width="18" height="20" aria-hidden="true">
        <path d="M2 2l13 7-6 1.6L6.5 17z" />
      </svg>
    </span>
  );
}
