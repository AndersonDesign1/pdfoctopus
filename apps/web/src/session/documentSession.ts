// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One document's life, apart from any component: its PDF engine, the file, its undo history,
// whether it has unsaved changes, and the one thing being done to it at a time. Opening and
// saving are in opening.ts and saving.ts, the recovery copies in snapshots.ts.

import type {
  DocumentInfo,
  EditResult,
  FormField,
  HistoryState,
  LoadProgress,
} from "@pdfoctopus/core";
import {
  EDIT_REFUSED_PREFIX,
  EngineCrashedError,
  EngineLoadError,
  PdfWorkerClient,
} from "@pdfoctopus/core";
import type { ConsentRequest } from "../convertServer/ConsentDialog";
import type { Job } from "../jobs";
import type { OfficeApp, OfficeConversion } from "../office/convert";
import { engineLoadMessage, loadSigning } from "../offline";
import type { SaveTarget } from "../saveFile";
import { registerServiceWorker } from "../serviceWorker";
import type { SignaturesState } from "../signatures/SignaturesPanel";
import type { ToastMessage } from "../ui/toastTime";
import { PageRenderer } from "../viewer/renderer";
import { Autosave, AutosaveSetting } from "./autosave";
import { messageOf } from "./messages";
import { Observable } from "./observable";
import type { RecoveryOffers } from "./recoveryOffers";
import { Snapshots } from "./snapshots";

/** A file as it was when it was opened, to tell whether it's the same one opened again. */
export type FileStamp = Pick<File, "name" | "size" | "lastModified">;

export interface OpenDocument {
  /** Changes for every opened file. */
  id: number;
  /** The file it was opened from, until it's saved. A PDF made here has none. */
  openedFrom?: FileStamp;
  fileName: string;
  fileSize: number;
  info: DocumentInfo;
  renderer: PageRenderer;
  /** Where the file was last saved, so "Save" can write there again without asking. */
  saveTarget?: SaveTarget;
  /** When it was last saved here (milliseconds since 1970). */
  savedAt?: number;
  /**
   * `saveTarget` is the file that was opened (desktop app), not saved from here yet. Adding
   * changes to its end is what Save is for; replacing all of it takes a "Save as".
   */
  originalUntouched?: boolean;
  /** Names this document's crash-recovery snapshot (see recovery/recoveryStore.ts). */
  recoveryKey?: string;
}

export const NO_HISTORY: HistoryState = {
  canUndo: false,
  canRedo: false,
  undoLabel: null,
  redoLabel: null,
};

export type EngineState =
  | { status: "loading"; progress: LoadProgress | null }
  | { status: "ready" }
  | { status: "failed"; message: string };

export interface PasswordPrompt {
  fileName: string;
  /** The unlocked document, null if the user cancelled, or "failed" if unlocking errored. */
  resolve(info: DocumentInfo | null | "failed"): void;
}

/** What's on the page but not in the document yet. */
export interface Drafts {
  /** Text typed in a form field. Saving puts it in. */
  form: boolean;
  /** A line of text changed but not applied. */
  text: boolean;
  /** A note or text box being typed, a line being edited, a stamp being placed. */
  adding: boolean;
}
const NO_DRAFTS: Drafts = { form: false, text: false, adding: false };

/** Text typed in a form field that isn't in the document yet. */
export interface FormDraft {
  page: number;
  field: FormField;
  value: string;
}

export interface SessionState {
  engine: EngineState;
  doc: OpenDocument | undefined;
  /** Goes up when a document is let go, so what was shown of it starts afresh. */
  generation: number;
  history: HistoryState;
  /** True when there are edits that haven't been saved. */
  dirty: boolean;
  /** True while a file is opened or saved, or a change is made: one thing at a time. */
  busy: boolean;
  /** Goes up on every edit, so the layers drawn over the pages start afresh. */
  editVersion: number;
  drafts: Drafts;
  /** What just happened, or an error (ui/Toast.tsx). */
  message: ToastMessage;
  /** The job picked in the dock: only its tools show. */
  job: Job;
  /** The file's signatures, once looked for; undefined when it has none. */
  signatures: SignaturesState | undefined;
  passwordPrompt: PasswordPrompt | undefined;
  /** The name of the file this tab was made for, while it's still being opened. */
  opening: string | undefined;
  /** Web app: asking whether a file may be sent to the conversion server. */
  consent: { request: ConsentRequest; resolve(yes: boolean): void } | undefined;
  /** The Office file being converted, while Office (or the conversion server) works on it. */
  converting: { fileName: string; app: OfficeApp; server: boolean } | undefined;
}

/** What a session needs to know of, or tell, the app around it. */
export interface SessionHost {
  autosave: AutosaveSetting;
  /** Whether a recovery copy's key belongs to another document that's open. */
  keyInUse(key: string, session: DocumentSession): boolean;
  /** The document was saved to this place. */
  savedTo(place: SaveTarget, file: { name: string; size: number }): void;
}

const ALONE: SessionHost = {
  autosave: new AutosaveSetting(null),
  keyInUse: () => false,
  savedTo: () => {},
};

let nextSessionId = 1;

export class DocumentSession extends Observable<SessionState> {
  /** Unlike any other session's, ever. */
  readonly id = nextSessionId++;
  private client: PdfWorkerClient | null = null;
  private disposed = false;
  /** The task running now (see `run`), for saving to wait for. */
  private currentTask: Promise<void> = Promise.resolve();
  /** Goes up when the document is replaced, so a late signature check is ignored. */
  private signaturesGeneration = 0;
  /** The recovery copies of this document's unsaved work. */
  readonly snapshots: Snapshots;
  readonly autosave: Autosave;
  /** The latest look for signatures (`checkSignatures`), for what must know whether there are any. */
  signaturesLooked: Promise<void> = Promise.resolve();
  /** Kept out of the state, as it changes with every key typed. */
  formDraft: FormDraft | null = null;
  /** Puts `formDraft` in the document; the form's code sets it. */
  commitFormDraft: ((pdf: PdfWorkerClient) => Promise<void>) | null = null;
  conversion: OfficeConversion | null = null;

  constructor(
    readonly recovery: RecoveryOffers,
    /** Which tab this is, from 1: free to use again once the tab is closed. */
    readonly tabNumber = 1,
    readonly host: SessionHost = ALONE,
  ) {
    super({
      engine: { status: "loading", progress: null },
      doc: undefined,
      generation: 0,
      history: NO_HISTORY,
      dirty: false,
      busy: false,
      editVersion: 0,
      drafts: NO_DRAFTS,
      message: { text: "", alert: false },
      job: "annotate",
      signatures: undefined,
      passwordPrompt: undefined,
      opening: undefined,
      consent: undefined,
      converting: undefined,
    });
    this.snapshots = new Snapshots(this);
    this.autosave = new Autosave(this);
  }

  get doc(): OpenDocument | undefined {
    return this.state.doc;
  }

  /** Closing now would lose something: unsaved edits, or text still being typed. */
  get unsaved(): boolean {
    const { dirty, drafts } = this.state;
    return dirty || drafts.form || drafts.text;
  }

  // Open to opening.ts and saving.ts, which are the rest of this class.
  update(change: Partial<SessionState>): void {
    this.set(change);
  }

  /** Say what just happened. */
  say(text: string): void {
    this.set({ message: { text, alert: false } });
  }

  /** Say that something went wrong. */
  alert(text: string): void {
    this.set({ message: { text, alert: true } });
  }

  pickJob(job: Job): void {
    this.set({ job });
  }

  setDrafts(change: Partial<Drafts>): void {
    const { drafts } = this.state;
    const next = { ...drafts, ...change };
    if (next.form !== drafts.form || next.text !== drafts.text || next.adding !== drafts.adding) {
      this.set({ drafts: next });
    }
  }

  // ---- The engine ----

  /** Start a fresh worker and begin loading MuPDF in the background. */
  startEngine(): PdfWorkerClient {
    this.client?.terminate();
    const pdf = new PdfWorkerClient({
      onLoadProgress: (progress) => {
        if (this.client === pdf) {
          this.set({ engine: { status: "loading", progress } });
        }
      },
      // The document lived in this worker. If it crashes, even between actions, stop
      // showing the document so nothing runs against an engine that no longer has it.
      // (A crash during an action is then also reported by that action, more specifically.)
      onFatalError: (err) => {
        if (this.client !== pdf) {
          return;
        }
        const key = this.state.dirty ? this.doc?.recoveryKey : undefined;
        void this.snapshots.cancel();
        this.dropDocument();
        // What was kept before the engine stopped is offered.
        void this.recovery.offerLost(key);
        if (err instanceof EngineCrashedError) {
          this.alert("The PDF engine stopped unexpectedly. Please open the file again.");
        }
      },
    });
    this.client = pdf;
    this.set({ engine: { status: "loading", progress: null } });
    pdf.init().then(
      () => {
        if (this.client === pdf) {
          this.set({ engine: { status: "ready" } });
        }
        // Only once an engine has loaded, so caching the app doesn't compete with its
        // download. Not on a failure: a replacement engine may be about to download.
        registerServiceWorker();
      },
      (err) => {
        if (this.client === pdf) {
          this.set({ engine: { status: "failed", message: messageOf(err) } });
        }
      },
    );
    return pdf;
  }

  /** Start the engine unless there is one already. */
  start(): void {
    if (!this.client) {
      this.startEngine();
    }
  }

  /** The engine as it is, without starting another in place of a crashed one. */
  get currentEngine(): PdfWorkerClient | null {
    return this.client?.crashed ? null : this.client;
  }

  /** The engine, replaced first if an earlier file crashed it. */
  engine(): PdfWorkerClient {
    return this.currentEngine ?? this.startEngine();
  }

  /**
   * The engine for another file: one that had trouble with a damaged file is replaced (its
   * memory may be corrupted without anything having failed yet; see onEngineTrouble), and so is
   * one that has held a large file, to give back its memory (MuPDF's never shrinks).
   */
  engineForNewFile(): PdfWorkerClient {
    const current = this.currentEngine;
    return current && !current.troubled && !current.bloated ? current : this.startEngine();
  }

  /** Turn an error into a message, and let the document go if the engine was lost. */
  reportError(action: string, err: unknown): void {
    if (this.disposed) {
      return; // Closed meanwhile: nobody is waiting, and no engine should start.
    }
    if (err instanceof EngineCrashedError) {
      this.dropDocument();
      this.alert(
        `The PDF engine stopped while trying to ${action}. The file may be damaged. ` +
          "The engine has been restarted, so you can try another file.",
      );
      this.startEngine();
    } else if (err instanceof EngineLoadError) {
      this.alert(engineLoadMessage());
    } else if (messageOf(err).startsWith(EDIT_REFUSED_PREFIX)) {
      // The engine checked the edit and put the page back: its message already says what
      // happened, in full, so it's shown as it is.
      this.alert(messageOf(err));
    } else {
      this.alert(`Could not ${action}: ${messageOf(err)}`);
    }
  }

  // ---- One thing at a time ----

  /**
   * Do something nothing else may run alongside. Resolves to undefined without doing it when
   * something else is running.
   */
  async exclusive<T>(job: () => Promise<T>): Promise<T | undefined> {
    if (this.state.busy) {
      return undefined;
    }
    this.set({ busy: true });
    try {
      return await job();
    } finally {
      this.set({ busy: false });
    }
  }

  /** Run one task on the document's engine, reporting a failure in the message. */
  run(action: string, task: (pdf: PdfWorkerClient) => Promise<void>): Promise<void> {
    if (this.state.busy || !this.doc) {
      return Promise.resolve();
    }
    this.currentTask = this.exclusive(async () => {
      try {
        await task(this.engine());
      } catch (err) {
        this.reportError(action, err);
      }
    });
    return this.currentTask;
  }

  /** Resolves once the task running now has finished. */
  taskDone(): Promise<void> {
    return this.currentTask;
  }

  /** Resolves once no task, save or open is running. */
  async untilIdle(): Promise<void> {
    while (this.state.busy) {
      await this.currentTask;
      if (this.state.busy) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }

  // ---- The document ----

  /** Show a document just opened. */
  showDocument(doc: OpenDocument): void {
    this.set({ doc });
  }

  /** Let the document go, freeing its bitmaps, and everything that was about it. */
  dropDocument(): void {
    this.doc?.renderer.dispose();
    this.signaturesGeneration++;
    this.formDraft = null;
    this.commitFormDraft = null;
    this.set({
      doc: undefined,
      generation: this.state.generation + (this.doc ? 1 : 0),
      history: NO_HISTORY,
      dirty: false,
      drafts: NO_DRAFTS,
      signatures: undefined,
    });
  }

  /**
   * Show the edited document. The renderer is replaced, because its cached bitmaps show the
   * pages as they were. The document keeps its id, so the view and its scroll position stay.
   */
  showEdit(result: EditResult, message: string): void {
    const { doc, editVersion } = this.state;
    if (!doc) {
      return;
    }
    doc.renderer.dispose();
    const next = { ...doc, info: result.info, renderer: new PageRenderer(this.engine()) };
    this.set({
      doc: next,
      history: result.history,
      dirty: true,
      editVersion: editVersion + 1,
      message: { text: message, alert: false },
    });
    this.snapshots.note(next);
  }

  /**
   * Another tab came to the front: give back the memory of the pages drawn. They're drawn again
   * when this one is shown.
   */
  rest(): void {
    this.doc?.renderer.release();
  }

  /** Close for good: the engine goes, and with it the document. */
  dispose(): void {
    this.disposed = true;
    this.autosave.stop();
    void this.snapshots.cancel();
    this.dropDocument();
    this.client?.terminate();
    this.client = null;
  }

  /**
   * Look for signatures in the open file and check them: the worker reads them and works out
   * what was changed after each, and the hashes and signatures are checked here with WebCrypto.
   */
  checkSignatures(): Promise<void> {
    this.signaturesLooked = this.lookForSignatures();
    return this.signaturesLooked;
  }

  private async lookForSignatures(): Promise<void> {
    const generation = ++this.signaturesGeneration;
    const show = (signatures: SignaturesState | undefined) => {
      if (this.signaturesGeneration === generation) {
        this.set({ signatures });
      }
    };
    try {
      const { file, signatures, skipped } = await this.engine().inspectSignatures();
      if (!file || signatures.length === 0) {
        show(undefined);
        return;
      }
      show({ kind: "checking" });
      const sign = await loadSigning();
      show({ kind: "checked", signatures: await sign.checkSignatures(file, signatures), skipped });
    } catch (err) {
      show({
        kind: "failed",
        message: `The signatures couldn't be checked: ${messageOf(err)}`,
      });
    }
  }
}
