// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the engine takes and gives back.

import type { FieldKind } from "../forms";
import type { ParagraphEditCheck } from "../paragraphEdit";
import type { ParagraphInfo } from "../paragraphs";
import type { SecurityInfo } from "../security";
import type { ByteRange } from "../signature";
import type { TextEditCheck } from "../textEdit";
import type { TextLineInfo } from "../textMatch";

/** A rendered page as raw, non-premultiplied RGBA pixels (ready for `ImageData`). */
export interface RenderedPage {
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
}

/** Size of a page in PDF points (1/72 inch), after the page's own rotation. */
export interface PageSize {
  width: number;
  height: number;
}

export interface DocumentMetadata {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  creator?: string;
  producer?: string;
  creationDate?: string;
  modificationDate?: string;
  /** E.g. "PDF 1.7". */
  format?: string;
  /** E.g. "Standard V5 R6 256-bit AES", or undefined when not encrypted. */
  encryption?: string;
}

export interface DocumentInfo {
  pageCount: number;
  pages: PageSize[];
  /** Page labels as shown in the document (e.g. "i", "ii", "1"), when it defines them. */
  labels: (string | null)[];
  metadata: DocumentMetadata;
  /** Areas marked for redaction and not yet applied, on all pages. */
  redactionMarks: number;
  /** The document's form, if it has one. */
  form: FormInfo;
  /**
   * True once redactions have been applied: from then on every save rewrites the whole file,
   * because appending would keep the removed content in the original bytes.
   */
  redacted: boolean;
  /** Whether the file has a password, what it allows, and what saving will do to that. */
  security: SecurityInfo;
}

/** A search hit: one or more quads (a hit can wrap across lines) on one page. */
export interface SearchHit {
  page: number;
  /** Each quad is [ulx, uly, urx, ury, llx, lly, lrx, lry] in page points, origin top-left. */
  quads: number[][];
}

export type OpenResult = { needsPassword: true } | ({ needsPassword: false } & DocumentInfo);

/** What undo and redo would do next, for the UI's buttons and tooltips. */
export interface HistoryState {
  canUndo: boolean;
  canRedo: boolean;
  /** E.g. "Rotate 2 pages", for "Undo Rotate 2 pages". */
  undoLabel: string | null;
  redoLabel: string | null;
}

/** Result of a page operation, undo or redo: the document as it is now. */
export interface EditResult {
  info: DocumentInfo;
  history: HistoryState;
}

/** What inserting pages from other PDFs did. */
export interface InsertResult extends EditResult {
  /** Digital signatures on those pages, which can't be copied: they'd no longer be valid. */
  signaturesLeftOut: number;
}

/** Another PDF to insert pages from. */
export interface PdfSource {
  bytes: Uint8Array;
  /** Needed if the file is password-protected. */
  password?: string;
  /** 0-based pages to take, in order. All pages when omitted. */
  pages?: number[];
}

/** A clockwise rotation in degrees. */
export type RotationDelta = 90 | 180 | 270 | -90;

/** What an image stamp is, for its undo label and the text that describes it to readers. */
export type StampKind = "signature" | "initials" | "date" | "image";

/** A point on a page, in points from its top-left corner as shown. */
export type PagePoint = [number, number];

/** A colour as red, green and blue from 0 to 1. */
export type RgbColor = [number, number, number];

/**
 * A markup annotation to add. Positions are in points from the page's top-left corner as it
 * is shown (after its own rotation), like ImageStamp.rect.
 */
export type AnnotationSpec =
  | {
      /** Text markup over the text between two points, like selecting it. */
      kind: "highlight" | "underline" | "strikeout";
      page: number;
      from: PagePoint;
      to: PagePoint;
      color: RgbColor;
    }
  | { kind: "ink"; page: number; strokes: PagePoint[][]; color: RgbColor; width: number }
  | {
      kind: "rectangle" | "ellipse";
      page: number;
      rect: [number, number, number, number];
      color: RgbColor;
      width: number;
    }
  | {
      kind: "line" | "arrow";
      page: number;
      from: PagePoint;
      to: PagePoint;
      color: RgbColor;
      width: number;
    }
  | { kind: "note"; page: number; at: PagePoint; text: string; color: RgbColor }
  | {
      kind: "text";
      page: number;
      rect: [number, number, number, number];
      text: string;
      color: RgbColor;
      size: number;
    }
  /** A white box over part of the page. It covers, but doesn't remove (see redaction). */
  | { kind: "whiteout"; page: number; rect: [number, number, number, number] }
  /** An area marked for redaction: nothing is removed until applyRedactions. */
  | { kind: "redact"; page: number; rect: [number, number, number, number] };

export type AnnotationKind = AnnotationSpec["kind"];

/** An annotation already on a page, as `listAnnotations` reports it. */
export interface AnnotationInfo {
  /** Identifies it on its page (its PDF object number). */
  id: number;
  /** What people would call it: "highlight", "signature", "white-out box". */
  label: string;
  /** Its box: [left, top, right, bottom] in points from the page's top-left corner as shown. */
  rect: [number, number, number, number];
  color: RgbColor | null;
  /** The text of a note or text box; null for other annotations. */
  text: string | null;
  /** How opaque it's drawn, from 0 to 1. */
  opacity: number;
  /** A comment on a highlight, drawing or shape (its /Contents); null for others. */
  comment: string | null;
  canResize: boolean;
  canRecolor: boolean;
  canEditText: boolean;
  /** Whether it takes a comment and a new opacity (highlights, drawings and shapes). */
  canComment: boolean;
}

/** Changes to an annotation. A new rect the same size as the old one moves it. */
export interface AnnotationChange {
  rect?: [number, number, number, number];
  color?: RgbColor;
  text?: string;
  /** From 0.1 to 1. */
  opacity?: number;
  /** A comment on a highlight, drawing or shape; an empty one removes it. */
  comment?: string;
}

/** An image to put on a page, such as a signature. */
export interface ImageStamp {
  /** 0-based page. */
  page: number;
  /**
   * Where to put it: [left, top, right, bottom] in points, measured from the top-left corner
   * of the page as it is shown (after the page's own rotation).
   */
  rect: [number, number, number, number];
  /** PNG or JPEG bytes. Transparency in a PNG is kept. */
  image: Uint8Array;
  kind: StampKind;
  /** Text describing the stamp (e.g. the date written in it), stored as its description. */
  text?: string;
}

/** A document's form. */
export interface FormInfo {
  /** Form field boxes (widgets) on all pages. */
  fields: number;
  /**
   * "none": an ordinary form, or no form. "hybrid": an ordinary form with an XFA copy (common in
   * government forms); it can be filled in, and the XFA copy is removed when it is, so every app
   * shows what was typed. "dynamic": only XFA, which PDFoctopus can't show or fill in.
   */
  xfa: "none" | "hybrid" | "dynamic";
}

/** A form field box on a page, as listFields reports it. */
export interface FormField {
  /** Identifies the box on its page (its PDF object number). */
  id: number;
  /** The field's full name. Several boxes can share one field (radio buttons). */
  name: string;
  /** What the form calls it for people (its tooltip), or its short name. */
  label: string;
  kind: FieldKind;
  /** [left, top, right, bottom] in points from the page's top-left corner as shown. */
  rect: [number, number, number, number];
  /** Text, or the chosen option's value. For a checkbox or radio button, its "on" name. */
  value: string;
  /** For a checkbox or radio button: whether this box is on. */
  checked: boolean;
  /** For a dropdown or list: the options, as shown and as stored. */
  options: { label: string; value: string }[];
  readOnly: boolean;
  required: boolean;
  multiline: boolean;
  /** For a dropdown: whether it also takes an answer that isn't one of its options. */
  editable: boolean;
  /** Most characters a text field takes, if it has a limit. */
  maxLength: number | null;
  /** The field's own name (the last part of its full name), which renaming changes. */
  partialName: string;
  /** What the field starts with and resets to (its /DV), as text. */
  defaultValue: string;
  /** A text field formatted as a date (by Acrobat's date scripts). */
  date: boolean;
}

/** A compressed copy of the document. */
export interface CompressResult {
  bytes: Uint8Array;
  /** How many pictures were made smaller. */
  images: number;
}

/** What applyRedactions did, with the document as it is now. */
export interface RedactionResult extends EditResult {
  /** How many pages had marks. */
  pages: number;
  /** How many annotations under the marks (comments, highlights, links) were deleted. */
  annotationsRemoved: number;
  /** What was looked at afterwards to prove the content under the marks is gone. */
  verification: RedactionVerification;
}

/**
 * The check applyRedactions makes on its own result. It always passes when it's returned: a
 * failed check undoes the redaction and throws instead of leaving a half-redacted file.
 */
export interface RedactionVerification {
  /** Redacted areas checked. */
  areas: number;
  /** Letters looked at, in the text left on the redacted pages, to see none was under an area. */
  charactersChecked: number;
  /** Pictures that touch an area, whose pixels under it were checked. */
  imagesChecked: number;
}

/** A text stamp to put on a page, such as "APPROVED", with an optional second line. */
export interface TextStamp {
  /** 0-based page. */
  page: number;
  /** Where to put it: [left, top, right, bottom] in points from the page's top-left corner as shown. */
  rect: [number, number, number, number];
  /** What it says, in large bold letters (up to 40 characters). */
  text: string;
  /** A smaller second line, such as a date or a name (up to 60 characters). */
  detail?: string;
  color: RgbColor;
}

/** A certificate signature to prepare: where it goes and what its box says. */
export interface SignatureSpec {
  /** 0-based page. */
  page: number;
  /** An empty signature field on that page to sign, by its full name… */
  field?: string;
  /** …or where to put a new one: [left, top, right, bottom] in points as shown. */
  rect?: [number, number, number, number];
  /** The signer's name (from their certificate), shown in the box. */
  signer: string;
  /** The date and time shown in the box. */
  dateText: string;
  /** When it's signed, in milliseconds since 1970 (for the signature dictionary's /M). */
  signingTime: number;
  reason?: string;
  location?: string;
  /** Bytes to set aside for the signature (CMS); DEFAULT_SIGNATURE_SIZE if not given. */
  signatureSize?: number;
}

/** A file with a signature dictionary waiting for its signature, and what to sign. */
export interface PreparedSignature {
  /** The whole file, with the real /ByteRange and zeros where the signature goes. */
  bytes: Uint8Array;
  /** The stretches of `bytes` to hash and sign. */
  byteRange: ByteRange;
  /** The new (or signed) field's name. */
  field: string;
}

/** The signed file, now the open document. */
export interface SignedResult {
  bytes: Uint8Array;
  info: DocumentInfo;
}

/** The lines of text on a page, for the Edit text tool. */
export interface PageText {
  lines: TextLineInfo[];
  /** Paragraphs: two or more of the lines that flow as one block of text. */
  paragraphs: ParagraphInfo[];
  /** The file has signatures: editing text will show as a change made after signing. */
  signed: boolean;
}

/** A line edited: the document as it is now, and what the edit did (a fallback font, say). */
export interface TextEditResult extends EditResult {
  check: TextEditCheck;
}

/** A paragraph edited: the document as it is now, and what the edit did. */
export interface ParagraphEditResult extends EditResult {
  check: ParagraphEditCheck;
}
