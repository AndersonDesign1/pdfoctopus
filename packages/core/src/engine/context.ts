// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The open document and its history: the state every engine module works on. A module takes the
// context, checks what it's asked, and records what it did with `run`.

import * as mupdf from "mupdf";
import { drawingProblem } from "../drawingDepth";
import { PasswordRequiredError } from "../errors";
import { nestingProblem } from "../nesting";
import type { PasswordSpec } from "../security";
import type { SignaturePlaceholders } from "../signature";
import { signedFields } from "../signatureFields";
import type { PageAnalysis } from "../textAnalysis";
import { documentInfo } from "./info";
import { lastStartxref } from "./saving";
import type { DocumentInfo, EditResult, HistoryState, OpenResult } from "./types";

/** One undoable step. Each step knows how to reverse itself, so no copies are kept. */
export interface Step {
  label: string;
  undo(): void;
  redo(): void;
}

/** Upper bound on undo steps kept. Old steps are dropped first. */
export const MAX_HISTORY = 200;

export class EngineContext {
  doc: mupdf.Document | null = null;
  /** MuPDF's needsPassword() stays true after a successful unlock, so track it here. */
  locked = false;
  /** Whether the file was unlocked with its permissions (owner) password. */
  ownerUnlocked = false;
  /** A password to add, or the file's to remove, when it's next saved (null: keep as is). */
  securityChange: { kind: "protect"; spec: PasswordSpec } | { kind: "remove" } | null = null;
  /**
   * The opened file's size and where its last cross-reference section starts. Every
   * incremental save is these bytes plus one update, whose trailer must point back here.
   */
  base: { length: number; startxref: number | null } | null = null;
  undoStack: Step[] = [];
  /** Set once redactions are applied; never cleared (see DocumentInfo.redacted). */
  redacted = false;
  redoStack: Step[] = [];
  /**
   * How many changes the document has had since it was opened: up one for each step done or
   * redone, down one for each undone. Zero means it's as it was opened.
   */
  changes = 0;
  /** After signing: the signed file, which saving gives back as it is until something changes. */
  signedFile: Uint8Array | null = null;
  /** A file prepared for signing, waiting for its signature (see prepareSignature). */
  prepared: { bytes: Uint8Array; at: SignaturePlaceholders; field: string } | null = null;
  /**
   * The file as opened, kept only when it has signatures, so they can be checked against the
   * bytes they cover (see inspectSignatures).
   */
  signedBytes: Uint8Array | null = null;
  /** The password the file was opened with, to open its signed versions the same way. */
  password: string | null = null;
  /**
   * Text layout of recently used pages, for selecting text; dropped whenever the document
   * changes. Only a few pages are kept, least recently used dropped first.
   */
  readonly textCache = new Map<number, mupdf.StructuredText>();
  /** Text lines of recently listed pages, for editing them; dropped whenever the document changes. */
  readonly lineCache = new Map<number, PageAnalysis>();
  /** Tests only: called after a text edit is on the page, to simulate an edit gone wrong. */
  textEditTamper?: (pdf: mupdf.PDFDocument, index: number) => void;
  /**
   * Pages checked for drawings nested too deeply for MuPDF to draw safely (drawingDepth.ts):
   * page index → why it can't be drawn, or null. Dropped whenever the document changes.
   */
  readonly drawable = new Map<number, string | null>();
  /** Whether the page tree was checked (pageTree.ts) since the file was opened. */
  pageTreeChecked = false;
  /** See `documentGeneration`. */
  generation = 0;

  /**
   * Open a PDF. If it needs a password, nothing else can be read until `authenticate`
   * succeeds.
   */
  open(bytes: Uint8Array): OpenResult {
    this.close();
    // Checked before MuPDF reads anything: deep nesting corrupts its memory (nesting.ts).
    const tooDeep = nestingProblem(bytes);
    if (tooDeep) {
      throw new Error(tooDeep);
    }
    this.doc = mupdf.Document.openDocument(bytes, "application/pdf");
    this.base = { length: bytes.byteLength, startxref: lastStartxref(bytes) };
    this.locked = this.doc.needsPassword();
    this.signedBytes = bytes;
    if (this.locked) {
      return { needsPassword: true };
    }
    this.keepBytesIfSigned();
    return { needsPassword: false, ...this.info() };
  }

  /** Keep the opened file's bytes only if it has signatures (they can be large). */
  private keepBytesIfSigned(): void {
    const pdf = this.doc?.asPDF();
    try {
      if (!pdf || signedFields(pdf).length === 0) {
        this.signedBytes = null;
      }
    } catch {
      this.signedBytes = null;
    }
  }

  /** Try a password. Returns the document's info on success, or null if it was wrong. */
  authenticate(password: string): DocumentInfo | null {
    const doc = this.requireDoc(false);
    if (!this.locked) {
      return this.info();
    }
    const result = doc.authenticatePassword(password);
    if (result === 0) {
      return null;
    }
    this.locked = false;
    this.ownerUnlocked = (result & 4) !== 0;
    this.password = password;
    this.keepBytesIfSigned();
    return this.info();
  }

  /**
   * Unlock a file's permissions with its permissions (owner) password, so its password and
   * permissions can be changed. Returns the document's info, or null if the password is wrong.
   */
  unlockPermissions(password: string): DocumentInfo | null {
    const doc = this.requireDoc();
    if ((doc.authenticatePassword(password) & 4) === 0) {
      return null;
    }
    this.ownerUnlocked = true;
    return this.info();
  }

  close(): void {
    this.generation++;
    this.clearTextCache();
    this.doc?.destroy();
    this.doc = null;
    this.base = null;
    this.locked = false;
    this.ownerUnlocked = false;
    this.securityChange = null;
    this.undoStack = [];
    this.redoStack = [];
    this.redacted = false;
    this.changes = 0;
    this.signedFile = null;
    this.prepared = null;
    this.signedBytes = null;
    this.password = null;
    this.pageTreeChecked = false;
    // MuPDF keeps decoded pictures and fonts for reuse: let the next file have that memory. (WebAssembly memory never shrinks, so it's reused rather than given back.)
    mupdf.emptyStore();
  }

  info(): DocumentInfo {
    return documentInfo(this);
  }

  /** Undo the last page operation. Returns null when there is nothing to undo. */
  undo(): EditResult | null {
    this.requirePdf();
    const step = this.undoStack.pop();
    if (!step) {
      return null;
    }
    step.undo();
    this.changes--;
    this.redoStack.push(step);
    return this.editResult();
  }

  /** Redo the last undone page operation. Returns null when there is nothing to redo. */
  redo(): EditResult | null {
    this.requirePdf();
    const step = this.redoStack.pop();
    if (!step) {
      return null;
    }
    step.redo();
    this.changes++;
    this.undoStack.push(step);
    return this.editResult();
  }

  history(): HistoryState {
    const top = this.undoStack.at(-1);
    const next = this.redoStack.at(-1);
    return {
      canUndo: top !== undefined,
      canRedo: next !== undefined,
      undoLabel: top?.label ?? null,
      redoLabel: next?.label ?? null,
    };
  }

  /** Do a step for the first time and record it, unless it changes nothing. */
  run(step: Step, noOp = false): EditResult {
    if (noOp) {
      return this.editResult();
    }
    step.redo();
    this.changes++;
    this.undoStack.push(step);
    if (this.undoStack.length > MAX_HISTORY) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    return this.editResult();
  }

  editResult(): EditResult {
    this.clearTextCache(); // Pages may have moved, gone or changed.
    return { info: this.info(), history: this.history() };
  }

  clearTextCache(): void {
    for (const text of this.textCache.values()) {
      text.destroy();
    }
    this.textCache.clear();
    this.lineCache.clear();
    this.drawable.clear();
  }

  /**
   * Why page `index` can't be drawn safely (drawings nested too deeply for MuPDF, or one that
   * contains itself; see drawingDepth.ts), or null. Checked once per page until the next change.
   */
  drawingBlocker(index: number): string | null {
    const pdf = this.doc?.asPDF();
    if (!pdf || !Number.isInteger(index) || index < 0 || index >= pdf.countPages()) {
      return null;
    }
    let problem = this.drawable.get(index);
    if (problem === undefined) {
      problem = drawingProblem(pdf.findPage(index));
      this.drawable.set(index, problem);
    }
    return problem;
  }

  /** Refuse to draw a page MuPDF can't draw safely (see drawingBlocker). */
  checkDrawable(index: number): void {
    const problem = this.drawingBlocker(index);
    if (problem) {
      throw new Error(problem);
    }
  }

  /** Validate page indices; returns them sorted and without duplicates. */
  checkPages(pages: readonly number[]): number[] {
    const count = this.requirePdf().countPages();
    if (pages.length === 0) {
      throw new Error("Select at least one page");
    }
    for (const p of pages) {
      if (!Number.isInteger(p) || p < 0 || p >= count) {
        throw new Error(`Page ${p + 1} doesn't exist`);
      }
    }
    return [...new Set(pages)].sort((a, b) => a - b);
  }

  requirePdf(): mupdf.PDFDocument {
    const pdf = this.requireDoc().asPDF();
    if (!pdf) {
      throw new Error("Not a PDF document");
    }
    return pdf;
  }

  /** The open document; by default it must also be unlocked. */
  requireDoc(unlocked = true): mupdf.Document {
    if (!this.doc) {
      throw new Error("No document is open");
    }
    if (unlocked && this.locked) {
      throw new PasswordRequiredError();
    }
    return this.doc;
  }
}
