// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Small pieces of wording shared by the messages the app shows.

import type { FormInfo } from "@pdfoctopus/core";

export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function countPages(n: number): string {
  return `${n} page${n === 1 ? "" : "s"}`;
}

/** "a rectangle", "an ellipse". */
export function articled(noun: string): string {
  return `${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`;
}

/** What to say about a form when its file is opened, if anything. */
export function formNotice(form: FormInfo): string {
  if (form.xfa === "dynamic") {
    return (
      "This PDF's form is an XFA form, which PDFoctopus can't fill in. " +
      "Its pages may show only a message asking for Adobe Reader."
    );
  }
  if (form.fields === 0) {
    return "";
  }
  return "This PDF has a form: click a field to fill it in.";
}
