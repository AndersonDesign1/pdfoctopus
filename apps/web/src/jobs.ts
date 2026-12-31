// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The jobs in the dock ("Sign", "Pages"…): their names, their tools and what they're for.

import type { NewFieldKind } from "@pdfoctopus/core";
import type { ToolId } from "./annotate/tools";
import type { IconName } from "./ui/icons";

/** Each job shows its own tools. */
export type Job = "annotate" | "sign" | "fill" | "edit" | "pages" | "protect";

export const JOBS: readonly (readonly [Job, string, string])[] = [
  ["annotate", "Annotate", "Annotate tools"],
  ["sign", "Sign", "Sign tools"],
  ["fill", "Fill", "Form tools"],
  ["edit", "Edit", "Edit tools"],
  ["pages", "Pages", "Page tools"],
  ["protect", "Protect", "Protect tools"],
];

/** Which annotation tools each job's tray holds. */
export const JOB_TOOLS: Partial<Record<Job, readonly ToolId[]>> = {
  annotate: [
    "highlight",
    "underline",
    "strikeout",
    "ink",
    "rectangle",
    "ellipse",
    "line",
    "arrow",
    "note",
  ],
  edit: ["text", "whiteout"],
  protect: ["redact"],
};

/** The kinds of field the Fill job adds, in order. */
export const FORM_TOOLS: readonly NewFieldKind[] = [
  "text",
  "checkbox",
  "radio",
  "combobox",
  "date",
  "signature",
];

/** The start screen's jobs: the chip's name, the icon, and what the job is for (its hover tip). */
export const START_JOBS: readonly (readonly [Job, IconName, string, string])[] = [
  ["sign", "sign", "Sign", "Draw or type your signature and place it."],
  ["fill", "form", "Fill", "Type into fields, tick boxes, pick dates."],
  ["annotate", "highlight", "Mark up", "Highlight, draw and leave notes."],
  ["edit", "editText", "Edit text", "Change words already on the page."],
  ["pages", "pages", "Pages", "Combine, reorder, rotate or split."],
  ["protect", "lock", "Protect", "Black out text for good, or add a password."],
];

/** What each dock job is for, shown in its hover tip. */
export const JOB_TIPS: Record<Job, string> = Object.fromEntries(
  START_JOBS.map(([id, , , line]) => [id, line]),
) as Record<Job, string>;
