// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Promise-based client for the PDF worker. Use this from the UI thread.

import type { CompressSetting } from "./compress";
import type { TargetOptions, TargetResult } from "./compressTarget";
import { compressToTarget } from "./compressTarget";
import type { CreateSpec } from "./create";
import type {
  AnnotationChange,
  AnnotationSpec,
  ImageStamp,
  PagePoint,
  PageSize,
  PdfSource,
  RotationDelta,
  SignatureSpec,
  TextStamp,
} from "./engine";
import { EngineCrashedError, errorFromCode, isFatalEngineError } from "./errors";
import type { ExportOptions } from "./exportFiles";
import type { FieldChanges, NewField } from "./formBuild";
import type { PatternKind } from "./patterns";
import type {
  LoadProgress,
  RequestType,
  WordResult,
  WorkerMessage,
  WorkerRequest,
  WorkerResults,
} from "./protocol";
import type { PasswordSpec } from "./security";
import type { SizeBreakdown } from "./sizeBreakdown";
import type { WordFormat } from "./word";

interface Pending {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
}
type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

export interface PdfWorkerClientOptions {
  /** Called while MuPDF's WebAssembly downloads (only on the first load). */
  onLoadProgress?: (progress: LoadProgress) => void;
  /**
   * Called once if the engine crashes or fails to load, including while no call is in
   * flight. Any open document is gone at that point. Not called for `terminate()`.
   */
  onFatalError?: (error: Error) => void;
  /**
   * How long the worker may go without answering while requests are waiting, in ms, before
   * it counts as stuck (a loop in MuPDF on a damaged file, say): it's then discarded like a
   * crashed one, so the app can start a fresh engine. 0 turns this off. Default 5 minutes:
   * far longer than any single request should take, even on a slow device.
   */
  stallTimeoutMs?: number;
}

/** Default for PdfWorkerClientOptions.stallTimeoutMs. */
export const DEFAULT_STALL_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Engine memory above which a worker counts as `bloated`. MuPDF starts with about 22 MB, and
 * ordinary files keep it well under this; a 100 MB file (MuPDF keeps a copy of the file) or
 * scrolling through many large pictures takes it over. Starting a fresh worker costs a
 * fraction of a second, as the browser keeps MuPDF's compiled code.
 */
export const FRESH_WORKER_ABOVE_BYTES = 128 * 1024 * 1024;

/** Each buffer once: transferring the same buffer twice makes postMessage throw. */
function uniqueBuffers(arrays: Uint8Array[]): ArrayBuffer[] {
  return [...new Set(arrays.map((a) => a.buffer as ArrayBuffer))];
}

export class PdfWorkerClient {
  private readonly worker: Worker;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  /** Set once the worker has crashed or been terminated; later calls fail fast. */
  private fatal: Error | null = null;
  /** See `troubled`. */
  private isTroubled = false;
  /** See `memoryBytes`. */
  private engineMemory = 0;

  private readonly onFatalError?: (error: Error) => void;
  private readonly stallTimeoutMs: number;
  /** Fires when the worker has said nothing for stallTimeoutMs while requests wait. */
  private stallTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: PdfWorkerClientOptions = {}) {
    this.onFatalError = options.onFatalError;
    this.stallTimeoutMs = options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;
    this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      const msg = event.data;
      // Any message shows the worker is alive: the stall clock starts again.
      this.restartStallTimer();
      if ("event" in msg) {
        if (msg.event === "troubled") {
          this.isTroubled = true;
        } else if (msg.event === "memory") {
          this.engineMemory = msg.bytes;
        } else {
          options.onLoadProgress?.(msg.progress);
        }
        return;
      }
      const p = this.pending.get(msg.id);
      if (!p) {
        return;
      }
      this.pending.delete(msg.id);
      if (this.pending.size === 0) {
        this.stopStallTimer();
      }
      if (msg.ok) {
        p.resolve(msg.result);
        return;
      }
      const error = errorFromCode(msg.code, msg.error);
      if (isFatalEngineError(error)) {
        // The engine's memory may be corrupt (or it never loaded): discard this worker so
        // the next attempt starts clean. Other calls in flight fail with the same error.
        // Settle this request first, so nothing the owner's callback does can leave it hanging.
        p.reject(error);
        this.fail(error);
        return;
      }
      p.reject(error);
    };
    this.worker.onerror = (event) => {
      // An uncaught error or a worker that failed to start. Either way it can't be
      // trusted again: release it now. Callers should check `crashed` and create a new client.
      event.preventDefault();
      this.fail(new EngineCrashedError(event.message || "The PDF engine crashed"));
    };
    this.worker.onmessageerror = () => {
      this.fail(new EngineCrashedError("The PDF engine sent an unreadable message"));
    };
  }

  /** True once the worker has crashed or been terminated. Create a new client then. */
  get crashed(): boolean {
    return this.fatal !== null;
  }

  /**
   * True once MuPDF has reported trouble with a file in this worker (it was damaged, say).
   * Its memory isn't trusted for another file then: create a new client before opening one.
   */
  get troubled(): boolean {
    return this.isTroubled;
  }

  /**
   * How much memory MuPDF's WebAssembly has taken, in bytes (0 until it has loaded). It grows
   * with the largest file this worker has held and never shrinks.
   */
  get memoryBytes(): number {
    return this.engineMemory;
  }

  /**
   * True when this worker has taken so much memory (FRESH_WORKER_ABOVE_BYTES) that it's best
   * replaced before the next file, so the memory a large file took is given back: create a
   * new client then. Like `troubled`, but only about memory.
   */
  get bloated(): boolean {
    return this.engineMemory > FRESH_WORKER_ABOVE_BYTES;
  }

  /** Discard the worker after a crash or failed load, and tell the owner once. */
  private fail(error: Error) {
    const first = this.fatal === null;
    this.terminateWith(error);
    if (!first) {
      return;
    }
    try {
      this.onFatalError?.(error);
    } catch (callbackError) {
      // A bug in the owner's callback must not break the client's own error handling.
      console.error("onFatalError callback threw", callbackError);
    }
  }

  /** (Re)start the stall clock while requests are waiting; stop it when none are. */
  private restartStallTimer() {
    this.stopStallTimer();
    if (this.fatal || this.pending.size === 0 || this.stallTimeoutMs <= 0) {
      return;
    }
    this.stallTimer = setTimeout(() => {
      this.stallTimer = null;
      this.fail(new EngineCrashedError("The PDF engine stopped responding"));
    }, this.stallTimeoutMs);
  }

  private stopStallTimer() {
    if (this.stallTimer !== null) {
      clearTimeout(this.stallTimer);
    }
    this.stallTimer = null;
  }

  private terminateWith(error: Error) {
    this.stopStallTimer();
    this.worker.terminate();
    this.fatal ??= error;
    for (const p of this.pending.values()) {
      p.reject(error);
    }
    this.pending.clear();
  }

  private call<T extends RequestType>(
    req: DistributiveOmit<Extract<WorkerRequest, { type: T }>, "id">,
    transfer: Transferable[] = [],
  ): Promise<WorkerResults[T]> {
    if (this.fatal) {
      return Promise.reject(this.fatal);
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      try {
        // Responses always arrive asynchronously, so posting before registering is safe,
        // and nothing is left pending if postMessage throws (e.g. a non-transferable buffer).
        this.worker.postMessage({ ...req, id }, transfer);
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      // Requests are answered in order, so the clock only starts when the first one waits.
      if (this.stallTimer === null) {
        this.restartStallTimer();
      }
    });
  }

  /**
   * Download and start MuPDF now instead of on the first real request. Safe to call more
   * than once; progress is reported through `onLoadProgress`.
   */
  init() {
    return this.call<"init">({ type: "init" });
  }

  /**
   * Open a PDF. The bytes are transferred to the worker, not copied, so `bytes` is
   * unusable (detached) afterwards. Pass a copy if you still need it.
   */
  open(bytes: Uint8Array) {
    return this.call<"open">({ type: "open", bytes }, [bytes.buffer as ArrayBuffer]);
  }

  /** Unlock a password-protected document. Resolves to null if the password is wrong. */
  authenticate(password: string) {
    return this.call<"authenticate">({ type: "authenticate", password });
  }

  /** Render a page to RGBA pixels. `scale` 1 = 72 dpi. `dark` is the display-only dark look. */
  renderPage(index: number, scale?: number, dark?: boolean) {
    return this.call<"render">({ type: "render", index, scale, dark });
  }

  /** Find text (ignoring case and accents) on every page. */
  search(query: string) {
    return this.call<"search">({ type: "search", query });
  }

  /**
   * Save the open document. Incremental by default; rejects with `IncrementalSaveError`
   * if the file needs a full rewrite, which the caller must confirm with the user first.
   */
  save(incremental = true) {
    return this.call<"save">({ type: "save", incremental });
  }

  // Page edits (rotate, delete, move, insert) are each one undoable step and resolve to the
  // updated document info and undo/redo state. Extract and split return new PDFs and leave
  // the document unchanged. Pages are 0-based.

  /** Rotate pages clockwise, on top of any rotation they already have. */
  rotatePages(pages: number[], degrees: RotationDelta) {
    return this.call<"rotatePages">({ type: "rotatePages", pages, degrees });
  }

  /** Delete pages. At least one page must be left. */
  deletePages(pages: number[]) {
    return this.call<"deletePages">({ type: "deletePages", pages });
  }

  /**
   * Move pages, keeping their order, so the first lands at index `to` of the result. `to`
   * counts positions after the moved pages are taken out (0 to pageCount - pages.length).
   */
  movePages(pages: number[], to: number) {
    return this.call<"movePages">({ type: "movePages", pages, to });
  }

  /** Insert blank pages before `at` (pageCount appends), sized like the neighbouring page. */
  insertBlankPages(at: number, count?: number, size?: PageSize) {
    return this.call<"insertBlankPages">({ type: "insertBlankPages", at, count, size });
  }

  /**
   * Insert pages from other PDFs before `at`; pageCount appends, which is a merge. The
   * sources' bytes are transferred to the worker, so they're unusable afterwards.
   */
  insertPdfs(at: number, sources: PdfSource[]) {
    const transfer = uniqueBuffers(sources.map((s) => s.bytes));
    return this.call<"insertPdfs">({ type: "insertPdfs", at, sources }, transfer);
  }

  /** Copy pages, in the order given, into a new PDF. The open document is unchanged. */
  extractPages(pages: number[]) {
    return this.call<"extractPages">({ type: "extractPages", pages });
  }

  /**
   * Pages copied into a new PDF for converting their content (Word). Refused, like exportPage,
   * when the file doesn't allow copying its content.
   */
  pagesForConversion(pages: number[]) {
    return this.call<"pagesForConversion">({ type: "pagesForConversion", pages });
  }

  /**
   * The pages, in the order given, as a Word (.docx) or OpenDocument (.odt) file, made here
   * with MuPDF's writer (word.ts), a page at a time. `onPage` is told after each page;
   * `shouldStop` is asked before each, and when it says so the conversion is dropped and this
   * resolves to undefined. Refused, like pagesForConversion, when the file doesn't allow
   * copying its content.
   */
  async toWord(
    pages: number[],
    format: WordFormat,
    {
      onPage,
      shouldStop,
    }: { onPage?: (done: number, total: number) => void; shouldStop?: () => boolean } = {},
  ): Promise<WordResult | undefined> {
    const total = await this.call<"wordStart">({ type: "wordStart", pages, format });
    let finished = false;
    try {
      for (let done = 0; done < total; ) {
        if (shouldStop?.()) {
          return undefined;
        }
        done = await this.call<"wordPage">({ type: "wordPage" });
        onPage?.(done, total);
      }
      if (shouldStop?.()) {
        return undefined;
      }
      finished = true;
      return await this.call<"wordFinish">({ type: "wordFinish" });
    } finally {
      // Dropped when stopped or failed (wordFinish drops it itself). Not if the worker is gone.
      if (!finished && !this.crashed) {
        await this.call<"wordStop">({ type: "wordStop" }).catch(() => {});
      }
    }
  }

  /** Split into one new PDF per group of pages. The open document is unchanged. */
  splitPages(groups: number[][]) {
    return this.call<"splitPages">({ type: "splitPages", groups });
  }

  /**
   * Put an image (a signature, initials, a date) on a page, as one undoable step. The image
   * bytes are transferred to the worker, so `stamp.image` is unusable afterwards (unless it
   * was a view on part of a larger buffer, in which case a copy is sent).
   */
  addImageStamp(stamp: ImageStamp) {
    // Transferring detaches the whole underlying buffer. If `image` is only part of it,
    // send a copy, so other views on that buffer keep working.
    const { image } = stamp;
    const whole = image.byteOffset === 0 && image.byteLength === image.buffer.byteLength;
    const bytes = whole ? image : image.slice();
    return this.call<"addImageStamp">(
      { type: "addImageStamp", stamp: { ...stamp, image: bytes } },
      [bytes.buffer as ArrayBuffer],
    );
  }

  /** Add a text stamp ("APPROVED", …) as one undoable step. */
  addTextStamp(stamp: TextStamp) {
    return this.call<"addTextStamp">({ type: "addTextStamp", stamp });
  }

  /** The lines of text on a page, each with whether it can be edited (and why not). */
  listTextLines(page: number) {
    return this.call<"listTextLines">({ type: "listTextLines", page });
  }

  /** What replacing a line's text would do (font, fit), without doing it. */
  checkTextEdit(page: number, line: number, expected: string, text: string) {
    return this.call<"checkTextEdit">({ type: "checkTextEdit", page, line, expected, text });
  }

  /** Replace a line of text in place, as one undoable step. */
  editTextLine(page: number, line: number, expected: string, text: string) {
    return this.call<"editTextLine">({ type: "editTextLine", page, line, expected, text });
  }

  /** What replacing a paragraph's text would do (lines, fit, font), without doing it. */
  checkParagraphEdit(page: number, paragraph: number, expected: string, text: string) {
    return this.call<"checkParagraphEdit">({
      type: "checkParagraphEdit",
      page,
      paragraph,
      expected,
      text,
    });
  }

  /** Replace a paragraph's text, flowing it over its lines, as one undoable step. */
  editParagraph(page: number, paragraph: number, expected: string, text: string) {
    return this.call<"editParagraph">({ type: "editParagraph", page, paragraph, expected, text });
  }

  /** Add a highlight, drawing, shape, note, text box or white-out, as one undoable step. */
  addAnnotation(spec: AnnotationSpec) {
    return this.call<"addAnnotation">({ type: "addAnnotation", spec });
  }

  /** The text a highlight from `from` to `to` would cover, as quads in page points. */
  selectText(page: number, from: PagePoint, to: PagePoint) {
    return this.call<"selectText">({ type: "selectText", page, from, to });
  }

  /** Mark text (such as every search result) for redaction, as one undoable step. */
  markForRedaction(marks: { page: number; quads: number[][] }[]) {
    return this.call<"markForRedaction">({ type: "markForRedaction", marks });
  }

  /** Find every email, phone number, IBAN, card number, date or web address in the text. */
  findPattern(kind: PatternKind) {
    return this.call<"findPattern">({ type: "findPattern", kind });
  }

  /**
   * Apply every redaction mark: what's under them is removed for good, and every later save
   * rewrites the whole file. One undoable step until saved.
   */
  applyRedactions() {
    return this.call<"applyRedactions">({ type: "applyRedactions" });
  }

  /** The form field boxes on a page. */
  listFields(page: number) {
    return this.call<"listFields">({ type: "listFields", page });
  }

  /** Fill in a form field (by its id from listFields), as one undoable step. */
  setFieldValue(page: number, field: number, value: string | boolean) {
    return this.call<"setFieldValue">({ type: "setFieldValue", page, field, value });
  }

  /** Turn the form into ordinary page content, as one undoable step. */
  flattenForm() {
    return this.call<"flattenForm">({ type: "flattenForm" });
  }

  /** Add a form field (a box on a page), as one undoable step. */
  addField(spec: NewField) {
    return this.call<"addField">({ type: "addField", spec });
  }

  /** Change a field's name, whether it's required, its default value or its options. */
  updateField(page: number, field: number, changes: FieldChanges) {
    return this.call<"updateField">({ type: "updateField", page, field, changes });
  }

  /** Protect the file with a password when it's next saved, as one undoable step. */
  setPassword(spec: PasswordSpec) {
    return this.call<"setPassword">({ type: "setPassword", spec });
  }

  /** Save the file without its password, as one undoable step. */
  removePassword() {
    return this.call<"removePassword">({ type: "removePassword" });
  }

  /** A new PDF (blank pages, pictures, or text laid out on pages), as bytes. */
  createPdf(spec: CreateSpec) {
    return this.call<"createPdf">({ type: "createPdf", spec });
  }

  /** One page (0-based) as a picture, SVG, text or HTML (UTF-8), with unsaved changes. */
  exportPage(page: number, options: ExportOptions) {
    return this.call<"exportPage">({ type: "exportPage", page, options });
  }

  /**
   * One page (0-based) as a picture for a printer, with unsaved changes. Refused when the file
   * doesn't allow printing, and at a lower resolution when it only allows low quality.
   */
  printPage(page: number, dpi: number) {
    return this.call<"printPage">({ type: "printPage", page, dpi });
  }

  /** A smaller copy of the document; the open document isn't changed. */
  compressedCopy(preset: CompressSetting, generation?: number) {
    return this.call<"compressedCopy">({ type: "compressedCopy", preset, generation });
  }

  /**
   * Where the bytes of the file go, as it would be saved now. This worker, which holds the
   * unsaved edits, only produces the bytes (as a save does); they're measured in a second
   * worker that is thrown away afterwards. If measuring traps or hangs, only that worker is
   * lost, and this rejects with an ordinary error: the open document is untouched.
   */
  async sizeBreakdown(): Promise<SizeBreakdown> {
    const { bytes, password } = await this.call<"sizeSource">({ type: "sizeSource" });
    const scratch = new PdfWorkerClient({ stallTimeoutMs: this.stallTimeoutMs });
    try {
      return await scratch.call<"sizeBreakdown">({ type: "sizeBreakdown", bytes, password }, [
        bytes.buffer as ArrayBuffer,
      ]);
    } catch (err) {
      // Not passed on as it is: a crash in the throwaway worker isn't a crash of this one.
      throw new Error(
        `Couldn't work out where the space goes: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      scratch.terminate();
    }
  }

  /**
   * The best-looking copy under `target` bytes, or the smallest copy when none fits (see
   * compressToTarget). Each try runs in the worker on its own, so the page stays responsive,
   * and aborting `options.signal` stops it before the next try. The open document isn't changed.
   */
  async compressToTarget(target: number, options?: TargetOptions): Promise<TargetResult> {
    // Each try is a request of its own. They're tied to the document open now: if another is
    // opened meanwhile, the next try is refused instead of compressing that one.
    const generation = await this.call<"documentGeneration">({ type: "documentGeneration" });
    return compressToTarget((setting) => this.compressedCopy(setting, generation), target, options);
  }

  /** Unlock the file's permissions with its permissions password (null if it's wrong). */
  unlockPermissions(password: string) {
    return this.call<"unlockPermissions">({ type: "unlockPermissions", password });
  }

  /** Every signature field in the document, signed or not. */
  signatureFields() {
    return this.call<"signatureFields">({ type: "signatureFields" });
  }

  /**
   * The signatures in the file as opened (or as last signed), what was changed after each,
   * and the file's bytes for checking them (see @pdfoctopus/sign's checkSignatures).
   */
  inspectSignatures() {
    return this.call<"inspectSignatures">({ type: "inspectSignatures" });
  }

  /**
   * Save the document with a signature field and room for a certificate signature. The open
   * document isn't changed; pass the signature over the returned byte range to
   * finishSignature.
   */
  prepareSignature(spec: SignatureSpec) {
    return this.call<"prepareSignature">({ type: "prepareSignature", spec });
  }

  /** Write the signature (DER CMS) in; the signed file becomes the open document. */
  finishSignature(signature: Uint8Array) {
    return this.call<"finishSignature">({ type: "finishSignature", signature }, [
      signature.buffer as ArrayBuffer,
    ]);
  }

  /** The full names of every field in the form. */
  listFieldNames() {
    return this.call<"listFieldNames">({ type: "listFieldNames" });
  }

  /** Delete a form field's box, as one undoable step. */
  deleteField(page: number, field: number) {
    return this.call<"deleteField">({ type: "deleteField", page, field });
  }

  /** The annotations on a page that can be selected, bottom first. */
  listAnnotations(page: number) {
    return this.call<"listAnnotations">({ type: "listAnnotations", page });
  }

  /** Delete an annotation (by its `id` from listAnnotations) as one undoable step. */
  deleteAnnotation(page: number, annotation: number) {
    return this.call<"deleteAnnotation">({ type: "deleteAnnotation", page, annotation });
  }

  /** Move, resize, recolour or change the text of an annotation, as one undoable step. */
  editAnnotation(page: number, annotation: number, change: AnnotationChange) {
    return this.call<"editAnnotation">({ type: "editAnnotation", page, annotation, change });
  }

  /** Undo the last page operation. Resolves to null when there was nothing to undo. */
  undo() {
    return this.call<"undo">({ type: "undo" });
  }

  /** Redo the last undone page operation. Resolves to null when there was nothing to redo. */
  redo() {
    return this.call<"redo">({ type: "redo" });
  }

  close() {
    return this.call<"close">({ type: "close" });
  }

  /** Stop the worker. Any calls still in flight are rejected. */
  terminate() {
    this.terminateWith(new Error("PDF worker was terminated"));
  }
}
