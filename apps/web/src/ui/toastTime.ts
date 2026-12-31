// SPDX-License-Identifier: AGPL-3.0-or-later
//
// How long a message (ui/Toast.tsx) stays on screen.

export interface ToastMessage {
  text: string;
  /** An error: announced straight away. */
  alert: boolean;
}

/** Something still going on ("Saving…"): it stays until the message that says how it went. */
export function isOngoing(text: string): boolean {
  return text.endsWith("…");
}

/** Milliseconds to show a message, or null to keep it until it's closed or replaced. */
export function toastTime({ text, alert }: ToastMessage): number | null {
  if (alert || isOngoing(text)) {
    return null;
  }
  // Time to notice it, then to read it slowly.
  return Math.min(20_000, 4000 + text.length * 80);
}
