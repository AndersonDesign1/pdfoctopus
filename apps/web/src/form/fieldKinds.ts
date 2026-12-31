// SPDX-License-Identifier: AGPL-3.0-or-later

import type { FieldKind, NewFieldKind } from "@pdfoctopus/core";

/** What PDFoctopus calls each kind of field, for people. */
export const FIELD_KIND_NAMES: Record<NewFieldKind | FieldKind, string> = {
  text: "Text field",
  checkbox: "Checkbox",
  radio: "Radio button",
  combobox: "Dropdown",
  listbox: "List",
  date: "Date",
  signature: "Signature field",
  button: "Button",
};
