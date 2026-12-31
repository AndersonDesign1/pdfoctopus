// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Compress: pick how hard to try, see the size before and after, and save the smaller copy as
// a new file. The document that's open isn't changed.

import type { CompressPreset, CompressSetting, SizeBreakdown } from "@pdfoctopus/core";
import { MAX_ATTEMPTS } from "@pdfoctopus/core";
import { useState } from "react";
import { Modal } from "../ui/Modal";
import { formatSize } from "./formatSize";

export { formatSize };

const PRESETS: { id: CompressPreset; label: string; detail: string }[] = [
  {
    id: "high",
    label: "High quality",
    detail: "Pictures stay exactly as they are; the file is rebuilt and tidied up.",
  },
  {
    id: "balanced",
    label: "Balanced",
    detail: "Large pictures are scaled to 200 dpi. Good for sharing and printing.",
  },
  {
    id: "smallest",
    label: "Smallest",
    detail: "Pictures are scaled to 120 dpi and compressed more. Good for email and screens.",
  },
];

export interface CompressOutcome {
  /** "preset": one of the three presets was run. "target": a size was aimed for. */
  mode: "preset" | "target";
  preset: CompressPreset;
  size: number;
  images: number;
  /** For a target: the size aimed for, whether it was reached, and how it got there. */
  target?: {
    bytes: number;
    reached: boolean;
    over: number;
    attempts: number;
    setting: CompressSetting;
  };
}

/** What to run: a preset, or a size to get under (in bytes). */
export type CompressRequest = { preset: CompressPreset } | { target: number };

/**
 * Whether a copy was made for what's chosen now: the same preset, or the same target size.
 * Otherwise Save would write a copy that isn't the one the dialog describes.
 */
export function outcomeMatches(outcome: CompressOutcome, choice: CompressRequest): boolean {
  if ("target" in choice) {
    return outcome.mode === "target" && outcome.target?.bytes === choice.target;
  }
  return outcome.mode === "preset" && outcome.preset === choice.preset;
}

/** How much smaller the copy is than the file now, in whole percent (rounded down, so never 100). */
export function savingPercent(outcome: CompressOutcome, sizeNow: number): number {
  return Math.floor((1 - outcome.size / sizeNow) * 100);
}

/**
 * Whether the copy is worth saving: it saves at least 1%, or it's under the target size that was
 * asked for (that is what was wanted, however little it saves) and smaller than now.
 */
export function worthSaving(outcome: CompressOutcome, sizeNow: number): boolean {
  if (savingPercent(outcome, sizeNow) >= 1) {
    return true;
  }
  return outcome.target?.reached === true && outcome.size < sizeNow;
}

/** The parts of the breakdown, in the order they're shown. */
const PARTS: { key: keyof SizeBreakdown; label: string }[] = [
  { key: "images", label: "Pictures" },
  { key: "fonts", label: "Fonts" },
  { key: "content", label: "Page content" },
  { key: "forms", label: "Forms and comments" },
  { key: "other", label: "Other" },
  { key: "superseded", label: "Old saved versions" },
  { key: "overhead", label: "File structure" },
];

/** Old saved versions are worth pointing out when they're at least this big. */
const SUPERSEDED_HINT = 100_000;

/** A short description of the picture settings a target-size copy ended up with. */
export function describeSetting(setting: CompressSetting): string {
  if (typeof setting === "object") {
    return `${setting.dpi} dpi, quality ${setting.quality}`;
  }
  return PRESETS.find((p) => p.id === setting)?.label ?? setting;
}

/** Horizontal bars: each part's share of the file, as a width. */
export function BreakdownBars({ breakdown }: { breakdown: SizeBreakdown }) {
  return (
    <div className="pdfo-breakdown">
      <p className="status">What takes up the space ({formatSize(breakdown.total)})</p>
      {PARTS.map(({ key, label }) => {
        const bytes = breakdown[key] as number;
        if (bytes <= 0) {
          return null;
        }
        const percent = (bytes / breakdown.total) * 100;
        return (
          <div className="pdfo-breakdown-row" key={key}>
            <span className="pdfo-breakdown-label">{label}</span>
            <span className="pdfo-breakdown-track" aria-hidden="true">
              <span
                className="pdfo-breakdown-bar"
                style={{ width: `${Math.max(percent, 0.5)}%` }}
              />
            </span>
            <span className="pdfo-breakdown-value">
              {formatSize(bytes)} ({percent < 1 ? "<1" : Math.round(percent)}%)
            </span>
          </div>
        );
      })}
      {breakdown.superseded >= SUPERSEDED_HINT && (
        <p className="status">
          Old saved versions take {formatSize(breakdown.superseded)}; any compression removes them.
        </p>
      )}
    </div>
  );
}

export function CompressDialog({
  sizeNow,
  edited,
  breakdown,
  outcome,
  error,
  busy,
  onCompress,
  onStop,
  searching,
  onSave,
  onClose,
}: {
  /** The file's size as it was opened or last saved. */
  sizeNow: number;
  /** Whether there are unsaved changes (they're in the compressed copy too). */
  edited: boolean;
  /** Where the file's bytes go, once it's been worked out. */
  breakdown?: SizeBreakdown;
  /** The last compressed copy, if one was made. */
  outcome?: CompressOutcome;
  error?: string;
  busy: boolean;
  onCompress(request: CompressRequest): void;
  /** Stop a target-size search after the compression in progress. */
  onStop(): void;
  /** Whether a target-size search is running (busy for another reason, such as saving, isn't). */
  searching: boolean;
  onSave(): void;
  onClose(): void;
}) {
  const [preset, setPreset] = useState<CompressPreset>(outcome?.preset ?? "balanced");
  const [useTarget, setUseTarget] = useState(outcome?.mode === "target");
  const [targetMb, setTargetMb] = useState(
    // Exact, so that reopening the dialog still matches the size the copy was made for.
    outcome?.target ? String(outcome.target.bytes / 1_000_000) : "10",
  );
  const targetBytes = Math.round(Number(targetMb) * 1_000_000);
  const targetOk = Number.isFinite(targetBytes) && targetBytes >= 1000;
  const ready =
    outcome && outcomeMatches(outcome, useTarget ? { target: targetBytes } : { preset });
  const saving = ready ? savingPercent(outcome, sizeNow) : 0;
  const smaller = ready && worthSaving(outcome, sizeNow);

  return (
    <Modal
      title="Compress"
      onClose={() => {
        if (!busy) {
          onClose();
        }
      }}
    >
      <div className="pdfo-field-form">
        {breakdown && <BreakdownBars breakdown={breakdown} />}
        <fieldset className="pdfo-fieldset pdfo-presets">
          <legend>How small?</legend>
          {PRESETS.map((p) => (
            <label key={p.id} className="pdfo-choice pdfo-preset">
              <input
                type="radio"
                name="pdfo-compress-preset"
                checked={!useTarget && preset === p.id}
                disabled={busy}
                onChange={() => {
                  setPreset(p.id);
                  setUseTarget(false);
                }}
              />
              <span>
                <strong>{p.label}</strong>
                <span className="status">{p.detail}</span>
              </span>
            </label>
          ))}
          <label className="pdfo-choice pdfo-preset">
            <input
              type="radio"
              name="pdfo-compress-preset"
              checked={useTarget}
              disabled={busy}
              onChange={() => setUseTarget(true)}
            />
            <span>
              <strong>
                Smaller than{" "}
                <input
                  type="number"
                  className="pdfo-target-input"
                  aria-label="Target size in megabytes"
                  min={0.1}
                  step={0.5}
                  value={targetMb}
                  disabled={busy}
                  onFocus={() => setUseTarget(true)}
                  onChange={(e) => setTargetMb(e.target.value)}
                />{" "}
                MB
              </strong>
              <span className="status">
                Keeps the best quality that fits, trying up to {MAX_ATTEMPTS} times.
              </span>
            </span>
          </label>
        </fieldset>
        <p className="status">
          Now: <strong>{formatSize(sizeNow)}</strong>
          {edited ? " (before your unsaved changes, which the copy includes)" : ""}. The file you
          have open isn't changed: the smaller copy is saved as a new file.
        </p>
        {/* Always here: a screen reader only announces what changes inside it. */}
        <div role="status" className="pdfo-compress-status">
          {ready && outcome.target && !outcome.target.reached && (
            <p className="pdfo-compress-result">
              Couldn't reach {formatSize(outcome.target.bytes)}. The smallest copy is{" "}
              <strong>{formatSize(outcome.size)}</strong>, {formatSize(outcome.target.over)} over
              {saving >= 1 ? `, and ${saving}% smaller than now` : ""}.
            </p>
          )}
          {ready && !(outcome.target && !outcome.target.reached) && (
            <p className="pdfo-compress-result">
              {smaller ? (
                <>
                  Compressed: <strong>{formatSize(outcome.size)}</strong>,{" "}
                  {saving >= 1 ? `${saving}% smaller` : "a little smaller"}
                  {outcome.target ? ` (${describeSetting(outcome.target.setting)})` : ""}
                  {outcome.images > 0
                    ? ` (${outcome.images} ${outcome.images === 1 ? "picture" : "pictures"} made smaller)`
                    : ""}
                  .
                </>
              ) : (
                <>
                  This file can't be made smaller this way (the copy would be{" "}
                  {formatSize(outcome.size)}).
                  {!outcome.target && preset !== "smallest" ? " Try Smallest." : ""}
                </>
              )}
            </p>
          )}
        </div>
        {error && (
          <p className="pdfo-error" role="alert">
            {error}
          </p>
        )}
        <div className="pdfo-dialog-actions">
          {searching ? (
            <button
              type="button"
              className="button secondary"
              onClick={() => {
                onStop();
              }}
            >
              Stop
            </button>
          ) : (
            <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
              {smaller ? "Close" : "Cancel"}
            </button>
          )}
          {smaller ? (
            <button type="button" className="button" disabled={busy} onClick={onSave}>
              Save compressed copy…
            </button>
          ) : (
            <button
              type="button"
              className="button"
              disabled={busy || (useTarget && !targetOk)}
              onClick={() => onCompress(useTarget ? { target: targetBytes } : { preset })}
            >
              {busy ? "Compressing…" : "Compress"}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
