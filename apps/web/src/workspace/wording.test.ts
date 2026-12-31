// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the workspace's tools say and suggest.

import type { AnnotationChange, EditResult, SearchHit } from "@pdfoctopus/core";
import { describe, expect, it } from "vitest";
import { formatProgress } from "./Notices";
import { changedMessage, shownChange } from "./useAnnotations";
import { firstHit } from "./useFind";
import { suggestName } from "./useForms";
import { signingBlocker } from "./useStamping";
import { lineMessage, paragraphMessage } from "./useTextEditing";

describe("after a change to an annotation", () => {
  const said = (change: AnnotationChange, undoLabel = "") =>
    changedMessage("the note", change, { history: { undoLabel } } as EditResult);

  it("says what changed", () => {
    expect(said({ text: "Hi" })).toBe("Updated the note.");
    expect(said({ comment: "Hi" })).toBe("Saved the comment on the note.");
    expect(said({ comment: "  " })).toBe("Removed the comment from the note.");
    expect(said({ opacity: 0.504 })).toBe("Set the note to 50% opacity.");
    expect(said({ color: [1, 0, 0] })).toBe("Changed the colour of the note.");
  });

  it("tells moving from resizing by what the engine did", () => {
    expect(said({ rect: [0, 0, 1, 1] }, "Move note")).toBe("Moved the note.");
    expect(said({ rect: [0, 0, 1, 1] }, "Resize note")).toBe("Resized the note.");
  });

  it("shows text as the engine saves it, trimmed, and only what changed", () => {
    expect(shownChange({ text: " Hi " })).toEqual({ text: "Hi" });
    expect(shownChange({ opacity: 0.5 })).toEqual({ opacity: 0.5 });
  });
});

describe("after a text edit", () => {
  it("names a stand-in font, and whether it was used for all of the line", () => {
    expect(lineMessage({ fallback: null, font: "Arial" })).toBe(
      "Changed the line. Undo with Ctrl+Z.",
    );
    expect(lineMessage({ fallback: "Noto Sans", font: "Noto Sans" })).toContain(
      "It's in Noto Sans.",
    );
    expect(lineMessage({ fallback: "Noto Sans", font: "Arial" })).toContain(
      "Some of it is in Noto Sans.",
    );
  });

  it("says when a paragraph takes more or fewer lines", () => {
    const said = (lines: number, oldLines: number, overflow = false) =>
      paragraphMessage({ lines, oldLines, overflow, fallback: null });
    expect(said(3, 3)).toBe("Changed the paragraph. Undo with Ctrl+Z.");
    expect(said(1, 2)).toContain("It takes 1 line now, not 2.");
    expect(said(4, 3)).toContain("It takes 4 lines now, not 3.");
    expect(said(4, 3, true)).toContain("not 3, and overlaps what's below.");
  });
});

describe("a new field's name", () => {
  it("is the first number not taken", () => {
    expect(suggestName("text", new Set(), null)).toBe("Text field 1");
    expect(suggestName("text", new Set(["Text field 1"]), null)).toBe("Text field 2");
  });

  it("is the last group for a radio button, while that group is still there", () => {
    expect(suggestName("radio", new Set(["Size"]), "Size")).toBe("Size");
    expect(suggestName("radio", new Set(["Colour"]), "Size")).toBe("Group 1");
  });
});

describe("where a search starts", () => {
  const hits = [1, 4, 4, 9].map((page) => ({ page }) as SearchHit);

  it("goes on from the page being read, and wraps round", () => {
    expect(firstHit(hits, 2, 1)).toBe(1);
    expect(firstHit(hits, 10, 1)).toBe(0);
    expect(firstHit(hits, 5, -1)).toBe(2);
    expect(firstHit(hits, 0, -1)).toBe(3);
  });
});

describe("signing with a digital ID", () => {
  type Info = Parameters<typeof signingBlocker>[0];
  const info = (change: Partial<Info>) =>
    ({ redacted: false, security: { pending: "none", encrypted: false }, ...change }) as Info;

  it("waits for a save that has to rewrite the file", () => {
    expect(signingBlocker(info({}))).toBeNull();
    expect(signingBlocker(info({ redacted: true }))).toMatch(/Redactions were applied/);
    const security = (change: object) => ({ ...info({}).security, ...change });
    expect(signingBlocker(info({ security: security({ pending: "protect" }) }))).toMatch(
      /password change/,
    );
    expect(signingBlocker(info({ security: security({ encrypted: true }) }))).toMatch(
      /isn't supported yet/,
    );
  });
});

describe("the engine's download", () => {
  it("shows how far it is, with the size when it's known", () => {
    expect(formatProgress(null)).toBe("Loading the PDF engine…");
    expect(formatProgress({ loaded: 1_572_864, total: null })).toMatch(/1\.5 MB$/);
    expect(formatProgress({ loaded: 1_572_864, total: 3_145_728 })).toMatch(/1\.5 of 3\.0 MB$/);
  });
});
