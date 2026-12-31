// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The changelog page shows a short version of CHANGELOG.md: each release, and the name of
// each change in it (or the whole change, when it has no bold name). The full text stays on
// GitHub.

import { Marked } from "marked";

export interface Release {
  /** "Unreleased", or the version. */
  name: string;
  date?: string;
  /** Added, Fixed and so on, each with the names of its changes (as HTML). */
  groups: { kind: string; items: string[] }[];
}

const inline = new Marked();
/** Markdown to HTML for one line (code spans, emphasis), with links kept as their text. */
const html = (md: string) =>
  inline.parseInline(md.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1"), { async: false });

/**
 * The releases, newest first. Sections with nothing in them are left out: `[Unreleased]` is
 * empty right after a release. A version is listed from the moment its release pull request is
 * merged, which is a little before it's published (RELEASING.md, "Merge it").
 */
export function summarize(markdown: string): Release[] {
  const releases: Release[] = [];
  let release: Release | undefined;
  let group: Release["groups"][number] | undefined;
  let item: string[] | undefined;
  const flush = () => {
    if (!item || !group) {
      return;
    }
    const text = item.join(" ");
    // The bold name when the item has one, otherwise the whole item.
    const m = /^\*\*(.+?):?\*\*/.exec(text);
    group.items.push(html(m ? (m[1] ?? "") : text));
    item = undefined;
  };
  for (const line of markdown.split("\n")) {
    const rel = /^## \[?([^\]\s]+)\]?(?:\s*-\s*(\S+))?/.exec(line);
    const kind = /^### (.+)/.exec(line);
    if (rel) {
      flush();
      release = { name: rel[1] ?? "", date: rel[2], groups: [] };
      releases.push(release);
      group = undefined;
    } else if (kind && release) {
      flush();
      group = { kind: kind[1] ?? "", items: [] };
      release.groups.push(group);
    } else if (line.startsWith("- ") && group) {
      flush();
      item = [line.slice(2).trim()];
    } else if (item && /^\s+\S/.test(line)) {
      item.push(line.trim());
    } else if (!line.trim()) {
      flush();
    }
  }
  flush();
  return releases
    .map((r) => ({ ...r, groups: r.groups.filter((g) => g.items.length > 0) }))
    .filter((r) => r.groups.length > 0);
}
