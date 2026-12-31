// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The guide, privacy statement and changelog are Markdown files in the repo, so they're
// written in one place and read the same on GitHub and on the site. This turns one into a
// page: its title comes off (the page has its own), links to the other two point at their
// pages here, and links to anything else in the repo point at GitHub.

import { posix } from "node:path";
import { Marked } from "marked";
import { getHeadingList, gfmHeadingId } from "marked-gfm-heading-id";
import { REPO } from "../data";

/** Repo files that are pages on the site. */
const PAGES: Record<string, string> = {
  "docs/PRIVACY.md": "/privacy/",
  "docs/TERMS.md": "/terms/",
  "docs/CODE-SIGNING.md": "/code-signing/",
  "docs/user-guide.md": "/guide/",
  "CHANGELOG.md": "/changelog/",
};

/** Where a link in the file at `from` (a path from the repo root) should go. */
function rewrite(href: string, from: string): string {
  if (/^(?:[a-z]+:|\/\/|#)/i.test(href)) {
    return href;
  }
  const [path = "", hash = ""] = href.split(/(?=#)/);
  const target = posix.normalize(posix.join(posix.dirname(from), path));
  return `${PAGES[target] ?? `${REPO}/blob/main/${target}`}${hash}`;
}

export interface Doc {
  html: string;
  /** The second-level headings, for the page's contents. */
  headings: { id: string; text: string }[];
  /** What comes before the first heading, then each second-level section on its own. */
  intro: string;
  sections: { id: string; title: string; html: string }[];
}

/** Cut rendered HTML at each second-level heading. */
function split(html: string): Pick<Doc, "intro" | "sections"> {
  const parts = html.split(/(?=<h2 id=")/);
  const intro = parts[0]?.startsWith("<h2") ? "" : (parts.shift() ?? "");
  const sections = parts.map((part) => {
    const m = /^<h2 id="([^"]+)">([\s\S]*?)<\/h2>\s*/.exec(part);
    return { id: m?.[1] ?? "", title: m?.[2] ?? "", html: m ? part.slice(m[0].length) : part };
  });
  return { intro, sections };
}

/**
 * Render a repo Markdown file. `from` is its path from the repo root, so its relative links
 * can be followed. `introless` drops everything before the first section.
 */
export function render(markdown: string, from: string, { introless = false } = {}): Doc {
  let md = markdown
    .replace(/^<!--[\s\S]*?-->\s*/, "") // licence header
    .replace(/^# .*\n+/m, ""); // the title
  if (introless) {
    md = md.slice(Math.max(0, md.search(/^## /m)));
  }
  // Keep a Changelog's "## [1.0.0]" headings read as plain names.
  md = md.replace(/^## \[(.+?)\]/gm, "## $1");
  // A list of nothing but links into the page is its contents; the page draws its own.
  md = md.replace(/^(?:- \[[^\]]+\]\(#[\w-]+\)\n)+\n?/m, "");
  const marked = new Marked(gfmHeadingId(), {
    gfm: true,
    walkTokens(token) {
      if (token.type === "link") {
        token.href = rewrite(token.href, from);
      }
    },
  });
  const html = marked.parse(md, { async: false });
  const headings = getHeadingList()
    .filter((h) => h.level === 2)
    .map((h) => ({ id: h.id, text: h.raw }));
  return { html, headings, ...split(html) };
}
