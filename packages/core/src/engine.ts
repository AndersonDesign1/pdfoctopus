// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The whole engine at once, for the command line and tests. The Web Worker loads engine/engine.ts
// and gets signing when it's needed, to keep the first download small.

import { Engine } from "./engine/engine";
import {
  finishSignature,
  inspectOpenedSignatures,
  prepareSignature,
  signatureFields,
} from "./engine/signing";
import type { PreparedSignature, SignatureSpec, SignedResult } from "./engine/types";
import type { SignatureInspection } from "./signatureCheck";
import type { SignatureFieldInfo } from "./signatureField";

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

export class PdfEngine extends Engine {
  // Certificate signatures (engine/signing.ts).

  signatureFields(): SignatureFieldInfo[] {
    return this.use(signatureFields);
  }

  inspectSignatures(): SignatureInspection {
    return this.use(inspectOpenedSignatures);
  }

  prepareSignature(spec: SignatureSpec): PreparedSignature {
    return this.use(prepareSignature, spec);
  }

  finishSignature(signature: Uint8Array): SignedResult {
    return this.use(finishSignature, signature);
  }
}
