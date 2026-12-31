// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Yes-or-no questions. Never call window.confirm elsewhere: in the desktop app, Tauri's dialog
// plugin replaces it with one that returns a promise, and a promise always counts as "yes".

import { isTauri } from "@tauri-apps/api/core";

/**
 * Ask the user to agree to something. A question that couldn't be shown counts as no;
 * `onFailed` is then called, for when the user should be told why nothing happened.
 */
export async function askUser(question: string, onFailed?: () => void): Promise<boolean> {
  if (!isTauri()) {
    // biome-ignore lint/suspicious/noAlert: the browser's own question, only used on the web
    return window.confirm(question);
  }
  try {
    const { ask } = await import("@tauri-apps/plugin-dialog");
    return await ask(question, { title: "PDFoctopus", kind: "warning" });
  } catch (err) {
    console.error("Couldn't show a question", err);
    onFailed?.();
    return false;
  }
}
