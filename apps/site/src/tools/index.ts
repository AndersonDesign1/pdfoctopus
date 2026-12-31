// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One page per job people search for ("edit PDF text", "merge PDF"), at /<slug>/. Each page's
// words are in a file of their own beside this one; src/pages/[tool].astro draws them, and the
// sitemap and the footer list them.

/** The pictures Mini.astro can draw. */
export type MiniKind = "sign" | "merge" | "redact" | "forms" | "annotate" | "organise" | "protect";

export interface ToolPage {
  /** The page's address, as people search for it: "merge-pdf". */
  slug: string;
  /** Its name in lists of links: "Merge PDFs". */
  name: string;
  /** For search results, with PDFoctopus in it: at most 60 characters. */
  title: string;
  /** For search results: at most 155 characters. */
  description: string;
  h1: string;
  /** Answers the search in two sentences at most, the first one naming PDFoctopus. */
  answer: string;
  /** The small picture beside the title. */
  mini: MiniKind;
  /** What to do, in order. **bold** for the button to press. */
  steps: string[];
  /** What's worth knowing: a heading, then a paragraph or more each. */
  sections: { title: string; text: string[] }[];
  /** What it can't do, plainly. */
  limits: string[];
  faq: { q: string; a: string }[];
  /** The section of the user guide to link to (its id on /guide/). */
  guide: string;
  /** Other tool pages to offer, by slug. */
  related: string[];
}

/** The order the footer lists them in. */
const ORDER = [
  "edit-pdf-text",
  "sign-pdf",
  "fill-pdf-form",
  "merge-pdf",
  "compress-pdf",
  "redact-pdf",
  "password-protect-pdf",
  "pdf-to-word",
];

const files = import.meta.glob<{ default: ToolPage }>(["./*.ts", "!./index.ts"], { eager: true });
const bySlug = new Map(Object.values(files).map((f) => [f.default.slug, f.default]));

export const tools: ToolPage[] = ORDER.flatMap((slug) => bySlug.get(slug) ?? []);
if (tools.length !== bySlug.size) {
  throw new Error("A tool page is missing from ORDER");
}

/** The page for a slug another page names; a wrong one stops the build. */
export function toolPage(slug: string): ToolPage {
  const page = bySlug.get(slug);
  if (!page) {
    throw new Error(`No tool page called ${slug}`);
  }
  return page;
}
