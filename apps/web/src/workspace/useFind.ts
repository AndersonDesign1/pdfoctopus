// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Find in document, and marking what was found (or every match of a pattern) for redaction.

import type { PatternKind, SearchHit } from "@pdfoctopus/core";
import { PATTERNS } from "@pdfoctopus/core";
import { useRef, useState } from "react";
import { noPatternMatchesMessage, patternMarkedMessage } from "../redactionMessages";
import { findInTab } from "../ui/tabScope";
import type { WorkspaceContext } from "./context";

/** What a search found. Only for the document as it was then: an edit moves the matches. */
interface Results {
  text: string;
  editVersion: number;
  hits: SearchHit[];
  /** There are more: the search stops after its limit. */
  truncated: boolean;
}

// One object, so the pages aren't drawn again for nothing.
const NO_HITS: SearchHit[] = [];

/**
 * Where to start, from the page being read: the first match on or after it for "next", the
 * last on or before it for "previous" (wrapping round if there's none that way).
 */
export function firstHit(hits: readonly SearchHit[], page: number, direction: 1 | -1): number {
  if (direction > 0) {
    return Math.max(
      0,
      hits.findIndex((h) => h.page >= page),
    );
  }
  // The hits are in page order.
  const upTo = hits.filter((h) => h.page <= page).length;
  return (upTo || hits.length) - 1;
}

export function useFind(
  { session, view }: WorkspaceContext,
  /** Go to the Protect job, where Apply redactions is; false when it can't now. */
  goToProtect: () => boolean,
) {
  /** Whether the find box is out (the view pill's search button, or Ctrl+F). */
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Results | null>(null);
  const [currentHit, setCurrentHit] = useState(0);
  /** The edit version of the search running, or null: an edit makes it out of date. */
  const [searchingAt, setSearchingAt] = useState<number | null>(null);
  /** Goes up when a search is cleared or superseded, so late results are ignored. */
  const generation = useRef(0);
  const input = useRef<HTMLInputElement>(null);

  const { editVersion } = view.state;
  const results = found?.editVersion === editVersion ? found : null;
  const searching = searchingAt === editVersion;
  const hits = results?.hits ?? NO_HITS;

  function show(list: SearchHit[], index: number) {
    const hit = list[index];
    if (hit) {
      setCurrentHit(index);
      view.viewer.current?.scrollToHit(hit);
    }
  }

  /** Drop a search still running: its text, or the document, is no longer what's looked for. */
  function supersede() {
    generation.current++;
    setSearchingAt(null);
  }

  function clear() {
    supersede();
    setQuery("");
    setFound(null);
  }

  function type(text: string) {
    if (text === "") {
      clear();
      return;
    }
    setQuery(text);
    if (searching) {
      supersede();
    }
  }

  async function run(direction: 1 | -1 = 1): Promise<void> {
    const text = query.trim();
    if (!session.doc || !text) {
      setFound(null);
      return;
    }
    if (text === results?.text) {
      if (hits.length) {
        show(hits, (currentHit + direction + hits.length) % hits.length);
      }
      return;
    }
    const mine = ++generation.current;
    // The search was cleared, replaced, or the document changed while it ran.
    const outdated = () => mine !== generation.current || session.state.editVersion !== editVersion;
    setSearchingAt(editVersion);
    try {
      const result = await session.engine().search(text);
      if (outdated()) {
        return;
      }
      setFound({ text, editVersion, hits: result.hits, truncated: result.truncated });
      if (result.hits.length) {
        show(result.hits, firstHit(result.hits, view.page, direction));
      }
    } catch (err) {
      if (!outdated()) {
        session.reportError("search this file", err);
      }
    } finally {
      if (mine === generation.current) {
        setSearchingAt(null);
      }
    }
  }

  /** Bring out the find box and put the cursor in it. */
  function openBox() {
    setOpen(true);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
  }

  /** Put the find box away, with its results, and leave the focus on its button. */
  function closeBox() {
    clear();
    setOpen(false);
    requestAnimationFrame(() => findInTab('.view-pill [data-tour="search"]')?.focus());
  }

  /** Mark every match for redaction, to check and then apply. */
  function redactAll() {
    if (!results || query.trim() !== results.text || hits.length === 0) {
      return;
    }
    // Marking only the matches found would leave later ones in place while seeming to have
    // marked them all.
    if (results.truncated) {
      session.say(
        `There are more than ${hits.length} matches, too many to mark at once. ` +
          "Search for something more specific, or mark areas with the Redact tool.",
      );
      return;
    }
    // Marks left unapplied hide nothing.
    if (!goToProtect()) {
      return;
    }
    void session.run("mark the matches for redaction", async (pdf) => {
      const result = await pdf.markForRedaction(
        hits.map((h) => ({ page: h.page, quads: h.quads })),
      );
      view.applyEdit(
        result,
        `Marked ${hits.length === 1 ? "1 match" : `${hits.length} matches`} of "${results.text}" for redaction. ` +
          "Check them, then press Apply redactions.",
      );
    });
  }

  /** Mark every match of a pattern (emails, card numbers…) on every page, to check and apply. */
  function redactPattern(kind: PatternKind) {
    if (!goToProtect()) {
      return;
    }
    const noun = PATTERNS.find((p) => p.kind === kind)?.plural ?? "matches";
    void session.run(`find the ${noun}`, async (pdf) => {
      const { hits: matches, truncated, skippedPages } = await pdf.findPattern(kind);
      if (truncated) {
        session.say(
          `There are more than ${matches.length} ${noun}, too many to mark at once. Mark areas with the Redact tool instead.`,
        );
        return;
      }
      if (matches.length === 0) {
        session.say(noPatternMatchesMessage(noun, skippedPages));
        return;
      }
      const result = await pdf.markForRedaction(
        matches.map((h) => ({ page: h.page, quads: h.quads })),
      );
      view.applyEdit(result, patternMarkedMessage(matches.length, noun, skippedPages));
    });
  }

  return {
    open,
    openBox,
    closeBox,
    input,
    query,
    type,
    clear,
    run,
    searching,
    /** The text the results are for, or null when nothing was searched for. */
    searched: results?.text ?? null,
    hits,
    truncated: results?.truncated ?? false,
    currentHit,
    redactAll,
    redactPattern,
  };
}
