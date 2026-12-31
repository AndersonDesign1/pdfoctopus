// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Which dialog is open over a document. They're modal, so there's one at most: one value, not
// a flag for each. DocumentDialogs.tsx shows them.

import type { FormField, NewFieldKind, SignatureFieldInfo, SizeBreakdown } from "@pdfoctopus/core";
import { useCallback, useState } from "react";
import type { CompressOutcome } from "../compress/CompressDialog";
import type { ExportProgress } from "../export/ExportDialog";
import type { PrintProgress } from "../print/PrintDialog";
import type { InsertPosition } from "../ui/Dialogs";

export type Dialog =
  /** "Find an action" (Ctrl+K). */
  | { kind: "commands" }
  | { kind: "properties" }
  | { kind: "signatures" }
  /** New PDF, with the last error from making one. */
  | { kind: "create"; error?: string }
  | { kind: "split" }
  | {
      kind: "insert";
      title: string;
      defaultPosition: InsertPosition;
      error?: string;
      needsPasswords?: boolean;
    }
  /** Moving pages to a position. */
  | { kind: "move" }
  /** Password and permissions, with the last error from applying it. */
  | { kind: "password"; error?: string }
  /** Compress: where the bytes go, and the last compressed copy made or an error. */
  | {
      kind: "compress";
      breakdown?: SizeBreakdown;
      outcome?: CompressOutcome;
      error?: string;
      /** A target-size search is running (the Stop button is only for that). */
      searching?: boolean;
    }
  /** Export: how far it has got, or the last error. */
  | { kind: "export"; progress?: ExportProgress; error?: string }
  /** Print: how many pages are ready, or the last error. */
  | { kind: "print"; progress?: PrintProgress; error?: string }
  /**
   * Making a signature or initials. `fields`: the empty signature fields a digital ID could
   * sign, or null while they're being looked up.
   */
  | { kind: "sign"; what: "signature" | "initials"; fields: SignatureFieldInfo[] | null }
  /** Choosing a stamp ("APPROVED", …). */
  | { kind: "stamp" }
  /** "Apply redactions?" */
  | { kind: "redact" }
  /** "Flatten form?" */
  | { kind: "flatten" }
  /** The properties of a field being added (its box is drawn)… */
  | {
      kind: "add-field";
      field: NewFieldKind;
      page: number;
      rect: [number, number, number, number];
      suggestedName: string;
      error?: string;
    }
  /** …or of one to change. */
  | { kind: "edit-field"; page: number; field: FormField; error?: string }
  /** What can and can't be edited in text. */
  | { kind: "text-help" }
  /** Warnings before a line of text is changed, waiting for the user's answer. */
  | {
      kind: "text-confirm";
      warnings: string[];
      title?: string;
      applyLabel?: string;
      /** A button for the other way to make the change (the whole paragraph), if there is one. */
      switchLabel?: string;
      answer(apply: boolean | "switch"): void;
    };

export type DialogKind = Dialog["kind"];
export type DialogOf<K extends DialogKind> = Extract<Dialog, { kind: K }>;

export function useDialogs() {
  const [current, setCurrent] = useState<Dialog>();
  const open = useCallback((dialog: Dialog) => setCurrent(dialog), []);
  /** Close this dialog, unless another has taken its place meanwhile. */
  const close = useCallback(
    (kind: DialogKind) => setCurrent((now) => (now?.kind === kind ? undefined : now)),
    [],
  );
  /** Change what a dialog shows, if it's still open. */
  const change = useCallback(
    <K extends DialogKind>(kind: K, what: Partial<DialogOf<K>>) =>
      setCurrent((now) => (now?.kind === kind ? ({ ...now, ...what } as Dialog) : now)),
    [],
  );
  return { current, open, close, change };
}

export type Dialogs = ReturnType<typeof useDialogs>;
