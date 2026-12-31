// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The files opened lately, listed on the start screen. Only where they are is kept, on this
// device, never what's in them. The desktop app keeps the list until it's turned off; the web
// app asks first, and only in browsers that let a page open a file again.

import { isTauri } from "@tauri-apps/api/core";
import type { SaveTarget } from "../saveFile";
import { Observable } from "../session/observable";
import type { OpenRequest } from "../session/opening";

export interface RecentEntry {
  /** Names it to the functions here. */
  id: string;
  name: string;
  size: number;
  /** When it was last opened or saved, in milliseconds since 1970. */
  opened: number;
  /** Pinned files stay, however many others are opened. */
  pinned: boolean;
  /** It wasn't there when last looked for. */
  missing: boolean;
}

/** Where the list is kept: recent/desktopRecent.ts or recent/webRecent.ts. */
export interface RecentBackend {
  read(): Promise<{ enabled: boolean; files: RecentEntry[] }>;
  note(place: SaveTarget, file: { name: string; size: number }): Promise<void>;
  /** Straight from a click: the browser may ask the user. Throws an Error to show. */
  open(id: string): Promise<OpenRequest>;
  pin(id: string, pinned: boolean): Promise<void>;
  remove(id: string): Promise<void>;
  clear(): Promise<void>;
  /** Turning it off empties it too. */
  setEnabled(enabled: boolean): Promise<void>;
}

export interface RecentFilesState {
  /** "unavailable" where files can't be opened again; "unknown" until the list is read. */
  status: "unknown" | "unavailable" | "off" | "on";
  /** Pinned ones first, then the ones opened last. */
  files: readonly RecentEntry[];
}

/** Whether this browser can keep a file's place. Asked by feature: any browser that can, may. */
function browserKeepsPlaces(): boolean {
  return (
    typeof window !== "undefined" && "showOpenFilePicker" in window && "indexedDB" in globalThis
  );
}

/** Loaded on first use, rather than with the app: showing a page doesn't need it. */
function defaultBackend(): Promise<RecentBackend | null> {
  if (isTauri()) {
    return import("./desktopRecent").then((m) => m.desktopRecent);
  }
  return browserKeepsPlaces()
    ? import("./webRecent").then((m) => m.webRecent())
    : Promise.resolve(null);
}

export class RecentFiles extends Observable<RecentFilesState> {
  private opened: Promise<RecentBackend | null> | undefined;

  constructor(private readonly openBackend = defaultBackend) {
    super({ status: "unknown", files: [] });
  }

  private backend(): Promise<RecentBackend | null> {
    this.opened ??= this.openBackend().catch((err) => {
      this.opened = undefined;
      throw err;
    });
    return this.opened;
  }

  /** Read the list again: another window of the app may have changed it. */
  async refresh(): Promise<void> {
    try {
      const backend = await this.backend();
      if (!backend) {
        this.set({ status: "unavailable", files: [] });
        return;
      }
      const { enabled, files } = await backend.read();
      this.set({
        status: enabled ? "on" : "off",
        files: [...files].sort(
          (a, b) => Number(b.pinned) - Number(a.pinned) || b.opened - a.opened,
        ),
      });
    } catch (err) {
      console.error("Couldn't read the recent files", err);
      this.set({ status: "unavailable", files: [] });
    }
  }

  private async change(edit: (backend: RecentBackend) => Promise<void>): Promise<void> {
    const backend = await this.backend();
    if (backend) {
      await edit(backend);
      await this.refresh();
    }
  }

  /** A file was opened from, or saved to, `place`. Never fails: it's only a convenience. */
  async note(place: SaveTarget, file: { name: string; size: number }): Promise<void> {
    try {
      await this.change((backend) => backend.note(place, file));
    } catch (err) {
      console.error("Couldn't add to the recent files", err);
    }
  }

  /** What to open, from a click on it. Throws an Error with a message to show. */
  async open(id: string): Promise<OpenRequest> {
    const backend = await this.backend();
    if (!backend) {
      throw new Error("Recent files aren't available here.");
    }
    try {
      return await backend.open(id);
    } catch (err) {
      await this.refresh(); // It may be marked as missing now.
      throw err;
    }
  }

  pin(id: string, pinned: boolean): Promise<void> {
    return this.change((backend) => backend.pin(id, pinned));
  }

  remove(id: string): Promise<void> {
    return this.change((backend) => backend.remove(id));
  }

  clear(): Promise<void> {
    return this.change((backend) => backend.clear());
  }

  setEnabled(enabled: boolean): Promise<void> {
    return this.change((backend) => backend.setEnabled(enabled));
  }
}
