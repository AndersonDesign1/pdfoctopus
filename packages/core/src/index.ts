// SPDX-License-Identifier: AGPL-3.0-or-later

export { PdfWorkerClient, type PdfWorkerClientOptions } from "./client";
export type { CompressPreset, CompressSetting, CustomCompress } from "./compress";
export {
  CompressCancelled,
  MAX_ATTEMPTS,
  type TargetOptions,
  type TargetResult,
} from "./compressTarget";
export type { CreateSpec, PaperSize, PictureLayout, PictureSpec, TextKind } from "./create";
export {
  DARK_PAGE_BG,
  DARK_PAGE_FG,
  darkenPixels,
  type PageBox,
  photoBoxes,
  SCAN_COVERAGE,
} from "./darkPages";
export type {
  AnnotationChange,
  AnnotationInfo,
  AnnotationKind,
  AnnotationSpec,
  DocumentInfo,
  DocumentMetadata,
  EditResult,
  FormField,
  FormInfo,
  HistoryState,
  ImageStamp,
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
} from "./engine";
export {
  EngineCrashedError,
  EngineLoadError,
  IncrementalSaveError,
  isFatalEngineError,
  PasswordRequiredError,
  type PdfErrorCode,
} from "./errors";
export {
  assembleExport,
  DEFAULT_EXPORT_DPI,
  DEFAULT_JPEG_QUALITY,
  EXPORT_TYPES,
  type ExportedPage,
  type ExportFile,
  type ExportFormat,
  type ExportOptions,
  exportFileName,
  exportStem,
  filePerPage,
  MAX_EXPORT_DPI,
  MIN_EXPORT_DPI,
  ZIP_TYPE,
} from "./exportFiles";
export type { FieldChanges, NewField, NewFieldKind } from "./formBuild";
export type { FieldKind } from "./forms";
export { describePages, parsePageRanges, splitEvery, splitSingle } from "./pageRanges";
export type { ParagraphEditCheck } from "./paragraphEdit";
export type { ParagraphInfo } from "./paragraphs";
export { findPatternMatches, PATTERNS, type PatternKind, type PatternMatch } from "./patterns";
export {
  LOW_PRINT_DPI,
  MAX_PRINT_DPI,
  MAX_PRINT_PIXELS,
  MIN_PRINT_DPI,
  type PrintPage,
  printScale,
} from "./printRules";
export type {
  LoadProgress,
  WorkerEvent,
  WorkerMessage,
  WorkerRequest,
  WorkerResponse,
  WorkerResults,
} from "./protocol";
export type { PasswordSpec, Permissions, Printing, SecurityInfo } from "./security";
export {
  type ByteRange,
  DEFAULT_SIGNATURE_SIZE,
  MAX_SIGNATURE_SIZE,
} from "./signature";
export type { ChangeLevel } from "./signatureChanges";
export type { SignatureInspection, SignatureReport } from "./signatureCheck";
export type { SignatureFieldInfo } from "./signatureField";
export type { SizeBreakdown } from "./sizeBreakdown";
export {
  BORDER as STAMP_BORDER,
  cleanStampText,
  layoutStamp,
  MAX_STAMP_DETAIL,
  MAX_STAMP_TEXT,
  RADIUS as STAMP_RADIUS,
  type StampLayout,
  stampName,
} from "./stampRules";
export type { TextEditCheck } from "./textEdit";
export { EDIT_REFUSED_PREFIX, MAX_LINE_TEXT, MAX_PARAGRAPH_TEXT } from "./textLimits";
export type { TextLineInfo } from "./textMatch";
export type { WordErrorCode, WordFormat } from "./word";
export { crc32 } from "./zip";
