// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Yes-or-no questions. Never call window.confirm elsewhere: in the desktop app, Tauri's dialog
// plugin replaces it with one that returns a promise, and a promise always counts as "yes".

import { isTauri } from "@tauri-apps/api/core";

/**
 * Ask the user to agree to something. `ifFailed` is the answer when the question couldn't be
 * shown: no, unless saying no would leave the user stuck.
 */
export async function askUser(question: string, ifFailed = false): Promise<boolean> {
  // biome-ignore lint/suspicious/noAlert: the browser's own question, only used on the web
  if (!isTauri()) return window.confirm(question);
  try {
    const { ask } = await import("@tauri-apps/plugin-dialog");
    return await ask(question, { title: "PDFoctopus", kind: "warning" });
  } catch (err) {
    console.error("Couldn't show a question", err);
    return ifFailed;
  }
}
