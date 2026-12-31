// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Details panel: everything about the selected annotation in one place. Its colour, how
// opaque it is, its text or a comment on it, and Delete. Each change is one undoable step;
// the opacity is kept when the slider is let go, not at every step on the way.

import type { AnnotationChange, AnnotationInfo, RgbColor } from "@pdfoctopus/core";
import { useEffect, useId, useRef, useState } from "react";
import { cssColor, PALETTE } from "../annotate/tools";
import { Icon } from "./icons";

function sameColor(a: RgbColor | null, b: RgbColor): boolean {
  return !!a && a.every((v, i) => Math.abs(v - (b[i] as number)) < 0.01);
}

/** "highlight" → "Highlight". */
function title(label: string): string {
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function Details({
  annotation,
  page,
  busy,
  onEdit,
  onDelete,
  onClose,
}: {
  annotation: AnnotationInfo;
  /** 0-based page it's on. */
  page: number;
  busy: boolean;
  onEdit(change: AnnotationChange): void;
  onDelete(): void;
  onClose(): void;
}) {
  const id = useId();
  const ref = useRef<HTMLElement>(null);
  const wordsRef = useRef<HTMLTextAreaElement>(null);
  const percent = Math.round(annotation.opacity * 100);
  const [opacity, setOpacity] = useState(percent);
  const words = annotation.canEditText ? (annotation.text ?? "") : (annotation.comment ?? "");
  const [draft, setDraft] = useState(words);
  // What's been changed here and not yet saved: an undo elsewhere doesn't overwrite it, and a
  // change made while the last one is still being saved goes in as soon as that's done.
  // Refs, not state: a key pressed just as a save finishes must be seen by the code that runs
  // then, which would otherwise have the values from before it and send the older opacity.
  const opacityMoved = useRef(false);
  const opacityNow = useRef(percent);
  const showOpacity = (value: number) => {
    opacityNow.current = value;
    setOpacity(value);
  };
  const [typed, setTyped] = useState(false);
  const [saveWaiting, setSaveWaiting] = useState(false);
  const [closeWaiting, setCloseWaiting] = useState(false);

  // An opacity sent from here that's still being saved: the annotation shows the old one until
  // then, and following it would put the slider back, so the next arrow key started from there.
  const opacitySent = useRef(false);

  // The annotation as it is now (a new selection, or an undo), unless it's being changed here.
  useEffect(() => {
    if (opacityMoved.current || opacitySent.current) {
      return;
    }
    opacityNow.current = percent;
    setOpacity(percent);
  }, [percent]);
  // Text or a comment sent from here that's still being saved, held for the same reason.
  const wordsSent = useRef(false);
  useEffect(() => {
    if (!typed && !wordsSent.current) {
      setDraft(words);
    }
  }, [words, typed]);

  // Opens with the focus on its first control, so the keyboard carries on in the panel.
  useEffect(() => {
    ref.current
      ?.querySelector<HTMLElement>("input, textarea, button:not(.pdfo-details-close)")
      ?.focus();
  }, []);

  // A change sent from here counts as being saved before `busy` says so: the app drops an edit
  // asked for while another is still going in, so a quick second key would otherwise be lost.
  const saving = () => busy || opacitySent.current || wordsSent.current;

  // The controls stay enabled while a change is saved, so they keep the keyboard focus.
  const commitOpacity = () => {
    if (saving() || !opacityMoved.current) {
      return;
    }
    opacityMoved.current = false;
    const value = opacityNow.current;
    if (value === percent) {
      return;
    }
    opacitySent.current = true;
    onEdit({ opacity: value / 100 });
  };
  // Not while what was typed is being saved: the annotation shows the old words until then.
  const changed = !wordsSent.current && draft.trim() !== words.trim();
  /** Sends what was typed, or keeps it waiting for the save in progress (then false). */
  const save = (): boolean => {
    if (draft.trim() === words.trim()) {
      return true;
    }
    if (saving()) {
      setSaveWaiting(true);
      return false;
    }
    setTyped(false);
    setSaveWaiting(false);
    wordsSent.current = true;
    onEdit(annotation.canEditText ? { text: draft } : { comment: draft });
    // The Save button goes once saved: keep the focus in the panel.
    wordsRef.current?.focus();
    return true;
  };
  // A change made while the last one was being saved, once that's done.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a save finishes
  useEffect(() => {
    if (busy) {
      return;
    }
    // Saved, or not: either way the annotation shows what it has now.
    if (opacitySent.current) {
      opacitySent.current = false;
      if (!opacityMoved.current) {
        showOpacity(percent);
      }
    }
    if (wordsSent.current) {
      wordsSent.current = false;
      if (!typed) {
        setDraft(words);
      }
    }
    if (opacityMoved.current) {
      commitOpacity();
    }
    // The opacity just sent makes what was typed wait once more: closing now would drop it,
    // so the panel stays until that's gone in too.
    const stillWaiting = saveWaiting && !save();
    if (closeWaiting && !stillWaiting) {
      onClose();
    }
  }, [busy]);

  /** Close, but not before a change asked for here has gone in. */
  const close = () => {
    if (saving() && (opacityMoved.current || saveWaiting)) {
      setCloseWaiting(true);
      return;
    }
    if (opacityMoved.current) {
      commitOpacity();
    }
    onClose();
  };
  const wordsLabel = annotation.canEditText ? "Text" : "Comment";

  return (
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions: only a shortcut or a pause for the pointer; the keyboard has its own way
    <section
      ref={ref}
      className="pdfo-details"
      aria-labelledby={`${id}-title`}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      <div className="pdfo-details-head">
        <div>
          <h2 id={`${id}-title`} className="pdfo-details-title">
            {title(annotation.label)}
          </h2>
          <p className="pdfo-details-sub">Page {page + 1}</p>
        </div>
        <button
          type="button"
          className="tool icon pdfo-details-close"
          aria-label="Close details"
          title="Close details (Escape)"
          aria-keyshortcuts="Escape"
          onClick={close}
        >
          <Icon name="close" />
        </button>
      </div>

      {annotation.canRecolor && (
        <fieldset className="pdfo-fieldset pdfo-details-colours">
          <legend className="pdfo-details-label">Colour</legend>
          <div className="pdfo-details-swatches">
            {PALETTE.map((c) => (
              <label key={c.label} className="pdfo-colour" title={c.label}>
                <input
                  type="radio"
                  name={`${id}-colour`}
                  checked={sameColor(annotation.color, c.value)}
                  onChange={() => {
                    if (!busy) {
                      onEdit({ color: c.value });
                    }
                  }}
                />
                <span className="pdfo-swatch" style={{ background: cssColor(c.value) }} />
                <span className="visually-hidden">{c.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {annotation.canComment && (
        <label className="pdfo-details-field">
          <span className="pdfo-details-label pdfo-details-row">
            <span>Opacity</span>
            <span aria-hidden="true">{opacity}%</span>
          </span>
          <input
            type="range"
            min={10}
            max={100}
            step={5}
            // The slider starts at 10%; an annotation made fainter by another app shows its own
            // value beside it until the slider is moved.
            value={Math.max(10, opacity)}
            aria-valuetext={`${opacity}%`}
            onChange={(e) => {
              showOpacity(Number(e.target.value));
              opacityMoved.current = true;
            }}
            onPointerUp={commitOpacity}
            onKeyUp={commitOpacity}
            onBlur={commitOpacity}
          />
        </label>
      )}

      {(annotation.canEditText || annotation.canComment) && (
        <div className="pdfo-details-field">
          <label className="pdfo-details-label" htmlFor={`${id}-words`}>
            {wordsLabel}
          </label>
          <textarea
            id={`${id}-words`}
            ref={wordsRef}
            rows={3}
            value={draft}
            placeholder={annotation.canEditText ? "" : "Add a note for whoever reads this"}
            onChange={(e) => {
              setDraft(e.target.value);
              setTyped(true);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                save();
              }
            }}
          />
          {changed && (
            <div className="pdfo-details-row">
              <button
                type="button"
                className="button secondary"
                onClick={() => {
                  setTyped(false);
                  setSaveWaiting(false);
                  setDraft(words);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button"
                disabled={busy || (annotation.canEditText && !draft.trim())}
                onClick={save}
                aria-keyshortcuts="Control+Enter"
              >
                Save {wordsLabel.toLowerCase()}
              </button>
            </div>
          )}
        </div>
      )}

      <button
        type="button"
        className="button danger pdfo-details-delete"
        disabled={busy}
        onClick={onDelete}
      >
        Delete {annotation.label}
      </button>
    </section>
  );
}
