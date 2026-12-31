// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Updates for the desktop app, with Tauri's updater plugin. What it may do on the network:
// - Nothing until the user has said yes. The first time the app starts it asks "Look for
//   updates when PDFoctopus starts?"; until that's answered, and whenever the answer is no,
//   it doesn't look (the footer's "Check for updates" still looks once, when clicked).
// - Looking downloads one small file from GitHub (latest.json in the newest release), which
//   says the newest version. Nothing about the user or their files is sent; GitHub sees the
//   request, as with any download.
// - An update is downloaded and installed only when the user clicks "Download and install",
//   and only once nothing would be lost (the same rules as reloading the web app). The
//   updater checks its signature against the public key in tauri.conf.json before installing.
// - A build whose tauri.conf.json still has the placeholder key (until the project's key is
//   made, RELEASING.md) never offers updates: none could be verified.
//
// Why ask rather than look by default: PDFoctopus promises that files stay on the device, and
// whether to have any telemetry is still open (PHASES.md, Launch). A check sends no file, but
// it does tell GitHub that this computer runs PDFoctopus, and the download count of
// latest.json would work as a rough usage counter. So, as with trusted timestamps (off until
// switched on), the user decides.

import { invoke, isTauri } from "@tauri-apps/api/core";

/** Whether to look for updates at start: not asked yet, yes, or no. */
export type UpdateChecks = "ask" | "on" | "off";

const KEY = "pdfoctopus.updateChecks";

type Store = Pick<Storage, "getItem" | "setItem">;

function storage(): Store | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** The user's answer, or "ask" if they haven't given one (or it can't be read). */
export function savedUpdateChecks(store: Store | null = storage()): UpdateChecks {
  try {
    const value = store?.getItem(KEY);
    return value === "on" || value === "off" ? value : "ask";
  } catch {
    return "ask";
  }
}

export function saveUpdateChecks(choice: "on" | "off", store: Store | null = storage()): void {
  try {
    store?.setItem(KEY, choice);
  } catch {
    // Not remembered: the question comes back at the next start, and nothing is looked for
    // without an answer.
  }
}

/** An update the server offers. Holds a resource on the native side until used or dropped. */
export interface AvailableUpdate {
  version: string;
  currentVersion: string;
  /** The release notes, if the release has any. */
  notes?: string;
  /** Download it (reporting bytes so far, and the total if known), without installing. */
  download(onProgress: (done: number, total?: number) => void): Promise<void>;
  /** Install what was downloaded (and checked). On Windows the installer closes the app. */
  install(): Promise<void>;
  /** Not now: free what the native side holds for it. */
  close(): Promise<void>;
}

/** What the app needs from the updater; Tauri's in the app, a stand-in in tests. */
export interface UpdaterBackend {
  /** Whether this build has a real updater key (and is the desktop app at all). */
  configured(): Promise<boolean>;
  /** Look for an update: null when this is the newest version. */
  check(): Promise<AvailableUpdate | null>;
}

export type UpdateState =
  /** Nothing to show. */
  | { kind: "idle" }
  /** First start: should the app look for updates when it starts? */
  | { kind: "ask" }
  | { kind: "checking"; manual: boolean }
  /** A check the user asked for found nothing newer. */
  | { kind: "latest" }
  | { kind: "available"; update: AvailableUpdate }
  | { kind: "downloading"; version: string; done: number; total?: number }
  /**
   * Downloaded, but something that would be lost was started during the download: it waits
   * for "Install now" (`reason` says what to finish first).
   */
  | { kind: "downloaded"; update: AvailableUpdate; reason: string }
  /** Downloaded and verified; the installer is starting (and closes the app). */
  | { kind: "installing"; version: string }
  | { kind: "failed"; message: string };

/** What's being worked on that restarting the app (or reloading the page) would lose. */
export interface WorkInProgress {
  /** Unsaved changes, or a form answer being typed. */
  unsaved: boolean;
  /** A note or text box being typed, a line of text being edited, a stamp being placed. */
  adding: boolean;
  /** A task still running. */
  busy: boolean;
}

/**
 * Why the app can't reload (web) or restart to install an update (desktop) right now, or null
 * if nothing would be lost. Both can't wait for a "Leave the page?" question the user could
 * answer with Cancel: a new web version may take over at once, and the Windows installer
 * closes the app.
 */
export function whyNotNow(work: WorkInProgress, action: "reload" | "install"): string | null {
  const now = action === "reload" ? "reloading now" : "installing the update now";
  if (work.unsaved) {
    return `Save your changes first: ${now} would lose them.`;
  }
  if (work.adding) {
    return `Finish or cancel what you're adding first: ${now} would lose it.`;
  }
  if (work.busy) {
    return action === "reload"
      ? "Wait for the current task to finish, then reload."
      : "Wait for the current task to finish, then install the update.";
  }
  return null;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** The notice for each state ("" when there's nothing to say). */
export function updateMessage(state: UpdateState): string {
  switch (state.kind) {
    case "idle":
      return "";
    case "ask":
      return (
        "Look for updates when PDFoctopus starts? It asks GitHub for the newest version number. " +
        "No files or personal details are sent, and nothing is downloaded without asking you."
      );
    case "checking":
      return state.manual ? "Looking for updates…" : "";
    case "latest":
      return "PDFoctopus is up to date.";
    case "available":
      return `PDFoctopus ${state.update.version} is available (you have ${state.update.currentVersion}).`;
    case "downloading": {
      const soFar =
        state.total && state.total > 0
          ? ` ${Math.min(100, Math.floor((state.done / state.total) * 100))}%`
          : state.done > 0
            ? ` ${megabytes(state.done)}`
            : "";
      return `Downloading PDFoctopus ${state.version}…${soFar}`;
    }
    case "downloaded":
      return `PDFoctopus ${state.update.version} has been downloaded. ${state.reason}`;
    case "installing":
      return `Installing PDFoctopus ${state.version}. PDFoctopus will close and start again.`;
    case "failed":
      return state.message;
  }
}

/**
 * What the notice's live region says: the same as `updateMessage`, but without the download's
 * progress, so a screen reader announces the download once rather than at every chunk. The
 * progress is shown by a progress bar beside it.
 */
export function updateAnnouncement(state: UpdateState): string {
  return state.kind === "downloading"
    ? `Downloading PDFoctopus ${state.version}…`
    : updateMessage(state);
}

/** A block of release notes, as the app shows them. */
export interface NoteBlock {
  kind: "heading" | "item" | "paragraph";
  text: string;
}

/** Markdown's inline marks, taken off: links keep their text, code and emphasis their words. */
function plainText(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[\s(])\*(\S(?:.*?\S)?)\*(?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/\\([\\`*_[\]()#+\-.!])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The release notes (a CHANGELOG.md section, in Markdown) as headings, list items and
 * paragraphs of plain text, for the app to show as ordinary elements: nothing in them is ever
 * used as HTML. A list item's indented continuation lines join it.
 */
export function releaseNoteBlocks(markdown: string): NoteBlock[] {
  const blocks: NoteBlock[] = [];
  let open: NoteBlock | null = null;
  const finish = () => {
    if (open) {
      open.text = plainText(open.text);
      if (open.text) {
        blocks.push(open);
      }
    }
    open = null;
  };
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const heading = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    const item = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (line.trim() === "") {
      finish();
    } else if (heading) {
      finish();
      open = { kind: "heading", text: heading[1] ?? "" };
      finish();
    } else if (item) {
      finish();
      open = { kind: "item", text: item[1] ?? "" };
    } else if (open) {
      open.text += ` ${line}`;
    } else {
      open = { kind: "paragraph", text: line };
    }
  }
  finish();
  return blocks;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The update flow, without React: the app shows `state` and calls these methods from its
 * buttons. `onChange` is called after every change of state.
 */
export class UpdateController {
  state: UpdateState = { kind: "idle" };
  /** Whether this build can update at all (known after `start`). */
  available = false;
  private running = false;

  constructor(
    private readonly backend: UpdaterBackend,
    private readonly onChange: (state: UpdateState) => void,
    private readonly store: Store | null = storage(),
  ) {}

  private set(state: UpdateState): void {
    this.state = state;
    this.onChange(state);
  }

  /** At start: ask, look for an update, or do nothing, as the user chose. */
  async start(): Promise<void> {
    this.available = await this.backend.configured().catch(() => false);
    if (!this.available) {
      return;
    }
    // Tell the app now, so it shows its update settings without waiting for the check below.
    this.onChange(this.state);
    const choice = savedUpdateChecks(this.store);
    if (choice === "ask") {
      this.set({ kind: "ask" });
    } else if (choice === "on") {
      await this.check(false);
    }
  }

  /** The answer to "Look for updates when PDFoctopus starts?" (or the footer's checkbox). */
  async choose(on: boolean): Promise<void> {
    saveUpdateChecks(on ? "on" : "off", this.store);
    if (this.state.kind === "ask") {
      this.set({ kind: "idle" });
      if (on) {
        await this.check(false);
      }
    }
  }

  /** "Check for updates": look now, whatever the start-up choice. */
  async checkNow(): Promise<void> {
    if (!this.available) {
      return;
    }
    await this.check(true);
  }

  private async check(manual: boolean): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    const previous = this.state;
    this.set({ kind: "checking", manual });
    // An update found (or downloaded) earlier is replaced by this check's answer, whatever it
    // is, so free it now: after a failed check nothing could free it any more.
    await closeHeld(previous);
    try {
      const update = await this.backend.check();
      if (update) {
        this.set({ kind: "available", update });
      } else {
        this.set(manual ? { kind: "latest" } : { kind: "idle" });
      }
    } catch (err) {
      // A check at start that fails (offline, GitHub down) says nothing: the next start tries
      // again. One the user asked for says why.
      this.set(
        manual
          ? { kind: "failed", message: `Couldn't look for updates: ${messageOf(err)}` }
          : { kind: "idle" },
      );
    } finally {
      this.running = false;
    }
  }

  /**
   * "Download and install" (or "Install now" once downloaded). `work` says what's being worked
   * on at the moment it's called: it's asked before downloading and again just before the
   * installer starts, as the app can be used while the update downloads. Returns why it can't
   * happen yet (for the status line), or null. On Windows the installer closes the app.
   */
  async install(work: () => WorkInProgress): Promise<string | null> {
    if (this.running) {
      return null;
    }
    const state = this.state;
    if (state.kind !== "available" && state.kind !== "downloaded") {
      return null;
    }
    const { update } = state;
    const version = update.version;
    const before = whyNotNow(work(), "install");
    if (before) {
      if (state.kind === "downloaded") {
        this.set({ ...state, reason: before });
      }
      return before;
    }
    this.running = true;
    try {
      if (state.kind === "available") {
        this.set({ kind: "downloading", version, done: 0 });
        await update.download((done, total) =>
          this.set({ kind: "downloading", version, done, total }),
        );
        // Edits made while it downloaded would be lost: wait for "Install now".
        const now = whyNotNow(work(), "install");
        if (now) {
          this.set({ kind: "downloaded", update, reason: now });
          return now;
        }
      }
      this.set({ kind: "installing", version });
      await update.install();
    } catch (err) {
      await update.close().catch(() => {});
      this.set({
        kind: "failed",
        message: `The update couldn't be installed: ${messageOf(err)}. Nothing was changed.`,
      });
    } finally {
      this.running = false;
    }
    return null;
  }

  /** "Not now", or closing a message. */
  async dismiss(): Promise<void> {
    if (this.running) {
      return;
    }
    const previous = this.state;
    this.set({ kind: "idle" });
    await closeHeld(previous);
  }
}

/** Free the update a state holds, if any. */
async function closeHeld(state: UpdateState): Promise<void> {
  if (state.kind === "available" || state.kind === "downloaded") {
    await state.update.close().catch(() => {});
  }
}

/** The desktop app's updater (Tauri's plugin, loaded only when used). */
export const tauriUpdater: UpdaterBackend = {
  async configured() {
    if (!isTauri()) {
      return false;
    }
    return (await invoke<boolean>("updates_configured")) === true;
  },
  async check() {
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check({ timeout: 30_000 });
    if (!update) {
      return null;
    }
    return {
      version: update.version,
      currentVersion: update.currentVersion,
      notes: update.body?.trim() || undefined,
      async download(onProgress) {
        let done = 0;
        let total: number | undefined;
        await update.download((event) => {
          if (event.event === "Started") {
            total = event.data.contentLength;
          } else if (event.event === "Progress") {
            done += event.data.chunkLength;
          } else {
            done = total ?? done;
          }
          onProgress(done, total);
        });
      },
      // Checks the signature against the key in tauri.conf.json, then starts the installer.
      install: () => update.install(),
      close: () => update.close(),
    };
  },
};
