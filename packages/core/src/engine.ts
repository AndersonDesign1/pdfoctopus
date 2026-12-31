// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Synchronous wrapper around MuPDF (WebAssembly). It runs inside the Web Worker (see worker.ts)
// in the browser, and directly in Node for tests. The class owns the open document and its
// history; what it does with them is in engine/, one module per job, where each is described.

import "./cjkFallback";
import "./pdfNull";
import type { CompressSetting } from "./compress";
import type { PageBox } from "./darkPages";
import { editAnnotation } from "./engine/annotationEdit";
import { addAnnotation, deleteAnnotation, listAnnotations, selectText } from "./engine/annotations";
import { EngineContext } from "./engine/context";
import { extractPages, pagesForConversion, splitPages } from "./engine/extracting";
import { addField, deleteField, listFieldNames, updateField } from "./engine/formEditing";
import { flattenForm, listFields, setFieldValue } from "./engine/formFilling";
import { deletePages, insertBlankPages, insertPdfs, movePages, rotatePages } from "./engine/pages";
import { removePassword, setPassword } from "./engine/passwords";
import { applyRedactions, markForRedaction } from "./engine/redaction";
import {
  exportOpenPage,
  pageImageBoxes,
  printOpenPage,
  renderPage,
  renderPagePng,
} from "./engine/rendering";
import { compressedCopy, save, sizeSource } from "./engine/saving";
import type { FindMatches } from "./engine/searching";
import { findPattern, search } from "./engine/searching";
import {
  finishSignature,
  inspectOpenedSignatures,
  prepareSignature,
  signatureFields,
} from "./engine/signing";
import { addImageStamp, addTextStamp } from "./engine/stamps";
import {
  checkParagraphEdit,
  checkTextEdit,
  editParagraph,
  editTextLine,
  listTextLines,
} from "./engine/textEditing";
import type {
  AnnotationChange,
  AnnotationInfo,
  AnnotationSpec,
  CompressResult,
  DocumentInfo,
  EditResult,
  FormField,
  HistoryState,
  ImageStamp,
  InsertResult,
  OpenResult,
  PagePoint,
  PageSize,
  PageText,
  ParagraphEditResult,
  PdfSource,
  PreparedSignature,
  RedactionResult,
  RenderedPage,
  RotationDelta,
  SearchHit,
  SignatureSpec,
  SignedResult,
  TextEditResult,
  TextStamp,
} from "./engine/types";
import type { ExportOptions } from "./exportFiles";
import type { FieldChanges, NewField } from "./formBuild";
import type { ParagraphEditCheck } from "./paragraphEdit";
import type { PatternKind } from "./patterns";
import type { PrintPage } from "./printRules";
import { READING_TOOLS } from "./scripts";
import type { PasswordSpec } from "./security";
import type { SignatureInspection } from "./signatureCheck";
import type { SignatureFieldInfo } from "./signatureField";
import type { TextEditCheck } from "./textEdit";

export { createBlankPdf } from "./engine/blankPdf";
export { MAX_HISTORY } from "./engine/context";
export { fixUpdatePrev, lastStartxref } from "./engine/saving";
export { MAX_SEARCH_HITS } from "./engine/searching";
export { MAX_STAMP_IMAGE_BYTES, MAX_STAMP_IMAGE_PIXELS } from "./engine/stamps";
export { engineTroubles, onEngineTrouble } from "./engine/troubles";
export type {
  AnnotationChange,
  AnnotationInfo,
  AnnotationKind,
  AnnotationSpec,
  CompressResult,
  DocumentInfo,
  DocumentMetadata,
  EditResult,
  FormField,
  FormInfo,
  HistoryState,
  ImageStamp,
  InsertResult,
  OpenResult,
  PagePoint,
  PageSize,
  PageText,
  ParagraphEditResult,
  PdfSource,
  PreparedSignature,
  RedactionResult,
  RedactionVerification,
  RenderedPage,
  RgbColor,
  RotationDelta,
  SearchHit,
  SignatureSpec,
  SignedResult,
  StampKind,
  TextEditResult,
  TextStamp,
} from "./engine/types";

export class PdfEngine {
  /** For the Word export: see READING_TOOLS. */
  readonly readingTools = READING_TOOLS;
  private readonly ctx = new EngineContext();

  /** Tests only: called after a text edit is on the page, to simulate an edit gone wrong. */
  set textEditTamper(tamper: EngineContext["textEditTamper"]) {
    this.ctx.textEditTamper = tamper;
  }

  // The open document and its history (engine/context.ts).

  open(bytes: Uint8Array): OpenResult {
    return this.ctx.open(bytes);
  }

  authenticate(password: string): DocumentInfo | null {
    return this.ctx.authenticate(password);
  }

  unlockPermissions(password: string): DocumentInfo | null {
    return this.ctx.unlockPermissions(password);
  }

  close(): void {
    this.ctx.close();
  }

  info(): DocumentInfo {
    return this.ctx.info();
  }

  get pageCount(): number {
    return this.ctx.requireDoc().countPages();
  }

  /** Changes each time a document is opened or closed (see `compressedCopy`). */
  get documentGeneration(): number {
    return this.ctx.generation;
  }

  undo(): EditResult | null {
    return this.ctx.undo();
  }

  redo(): EditResult | null {
    return this.ctx.redo();
  }

  history(): HistoryState {
    return this.ctx.history();
  }

  // Saving, smaller copies and passwords (engine/saving.ts, engine/passwords.ts).

  save(options: { incremental?: boolean } = {}): Uint8Array {
    return save(this.ctx, options);
  }

  sizeSource(): { bytes: Uint8Array; password: string } {
    return sizeSource(this.ctx);
  }

  compressedCopy(preset: CompressSetting, generation?: number): CompressResult {
    return compressedCopy(this.ctx, preset, generation);
  }

  setPassword(spec: PasswordSpec): EditResult {
    return setPassword(this.ctx, spec);
  }

  removePassword(): EditResult {
    return removePassword(this.ctx);
  }

  // Drawing and searching (engine/rendering.ts, engine/searching.ts).

  renderPage(index: number, scale = 1.5, dark = false): RenderedPage {
    return renderPage(this.ctx, index, scale, dark);
  }

  renderPagePng(index: number, scale = 1.5): Uint8Array {
    return renderPagePng(this.ctx, index, scale);
  }

  pageImageBoxes(index: number): PageBox[] {
    return pageImageBoxes(this.ctx, index);
  }

  exportPage(index: number, options: ExportOptions): Uint8Array {
    return exportOpenPage(this.ctx, index, options);
  }

  printPage(index: number, dpi: number): PrintPage {
    return printOpenPage(this.ctx, index, dpi);
  }

  search(query: string): { hits: SearchHit[]; truncated: boolean } {
    return search(this.ctx, query);
  }

  findPattern(
    kind: PatternKind,
    findMatches: FindMatches,
  ): {
    hits: SearchHit[];
    truncated: boolean;
    skippedPages: number[];
  } {
    return findPattern(this.ctx, kind, findMatches);
  }

  // Pages (engine/pages.ts, engine/extracting.ts).

  rotatePages(pages: readonly number[], degrees: RotationDelta): EditResult {
    return rotatePages(this.ctx, pages, degrees);
  }

  deletePages(pages: readonly number[]): EditResult {
    return deletePages(this.ctx, pages);
  }

  movePages(pages: readonly number[], to: number): EditResult {
    return movePages(this.ctx, pages, to);
  }

  insertBlankPages(at: number, count = 1, size?: PageSize): EditResult {
    return insertBlankPages(this.ctx, at, count, size);
  }

  insertPdfs(at: number, sources: readonly PdfSource[]): InsertResult {
    return insertPdfs(this.ctx, at, sources);
  }

  extractPages(pages: readonly number[]): Uint8Array {
    return extractPages(this.ctx, pages);
  }

  pagesForConversion(pages: readonly number[]): Uint8Array {
    return pagesForConversion(this.ctx, pages);
  }

  splitPages(groups: readonly (readonly number[])[]): Uint8Array[] {
    return splitPages(this.ctx, groups);
  }

  // Stamps and annotations (engine/stamps.ts, engine/annotations.ts, engine/annotationEdit.ts).

  addImageStamp(stamp: ImageStamp): EditResult {
    return addImageStamp(this.ctx, stamp);
  }

  addTextStamp(stamp: TextStamp): EditResult {
    return addTextStamp(this.ctx, stamp);
  }

  selectText(pageIndex: number, from: PagePoint, to: PagePoint): number[][] {
    return selectText(this.ctx, pageIndex, from, to);
  }

  addAnnotation(spec: AnnotationSpec): EditResult {
    return addAnnotation(this.ctx, spec);
  }

  listAnnotations(pageIndex: number): AnnotationInfo[] {
    return listAnnotations(this.ctx, pageIndex);
  }

  deleteAnnotation(pageIndex: number, id: number): EditResult {
    return deleteAnnotation(this.ctx, pageIndex, id);
  }

  editAnnotation(pageIndex: number, id: number, change: AnnotationChange): EditResult {
    return editAnnotation(this.ctx, pageIndex, id, change);
  }

  // Forms (engine/formFilling.ts, engine/formEditing.ts).

  listFields(pageIndex: number): FormField[] {
    return listFields(this.ctx, pageIndex);
  }

  setFieldValue(pageIndex: number, id: number, value: string | boolean): EditResult {
    return setFieldValue(this.ctx, pageIndex, id, value);
  }

  flattenForm(): EditResult {
    return flattenForm(this.ctx);
  }

  addField(spec: NewField): EditResult {
    return addField(this.ctx, spec);
  }

  updateField(pageIndex: number, id: number, changes: FieldChanges): EditResult {
    return updateField(this.ctx, pageIndex, id, changes);
  }

  deleteField(pageIndex: number, id: number): EditResult {
    return deleteField(this.ctx, pageIndex, id);
  }

  listFieldNames(): string[] {
    return listFieldNames(this.ctx);
  }

  // Redaction (engine/redaction.ts).

  markForRedaction(
    marks: readonly { page: number; quads: readonly (readonly number[])[] }[],
  ): EditResult {
    return markForRedaction(this.ctx, marks);
  }

  applyRedactions(): RedactionResult {
    return applyRedactions(this.ctx);
  }

  // Editing text (engine/textEditing.ts).

  listTextLines(pageIndex: number): PageText {
    return listTextLines(this.ctx, pageIndex);
  }

  checkTextEdit(pageIndex: number, id: number, expected: string, text: string): TextEditCheck {
    return checkTextEdit(this.ctx, pageIndex, id, expected, text);
  }

  editTextLine(pageIndex: number, id: number, expected: string, text: string): TextEditResult {
    return editTextLine(this.ctx, pageIndex, id, expected, text);
  }

  checkParagraphEdit(
    pageIndex: number,
    id: number,
    expected: string,
    text: string,
  ): ParagraphEditCheck {
    return checkParagraphEdit(this.ctx, pageIndex, id, expected, text);
  }

  editParagraph(
    pageIndex: number,
    id: number,
    expected: string,
    text: string,
  ): ParagraphEditResult {
    return editParagraph(this.ctx, pageIndex, id, expected, text);
  }

  // Certificate signatures (engine/signing.ts).

  signatureFields(): SignatureFieldInfo[] {
    return signatureFields(this.ctx);
  }

  inspectSignatures(): SignatureInspection {
    return inspectOpenedSignatures(this.ctx);
  }

  prepareSignature(spec: SignatureSpec): PreparedSignature {
    return prepareSignature(this.ctx, spec);
  }

  finishSignature(signature: Uint8Array): SignedResult {
    return finishSignature(this.ctx, signature);
  }
}
