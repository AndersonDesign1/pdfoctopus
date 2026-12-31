// SPDX-License-Identifier: AGPL-3.0-or-later

import type { NoteBlock } from "./desktopUpdate";
import { releaseNoteBlocks } from "./desktopUpdate";

/**
 * An update's release notes (Markdown from CHANGELOG.md) as headings, lists and paragraphs.
 * Only text goes into the elements; nothing from the notes is used as HTML.
 */
export function ReleaseNotes({ markdown }: { markdown: string }) {
  // Consecutive list items make one list.
  const groups: (NoteBlock | NoteBlock[])[] = [];
  for (const block of releaseNoteBlocks(markdown)) {
    const last = groups.at(-1);
    if (block.kind === "item" && Array.isArray(last)) {
      last.push(block);
    } else {
      groups.push(block.kind === "item" ? [block] : block);
    }
  }
  return (
    <div className="release-notes">
      {groups.map((group, i) =>
        Array.isArray(group) ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the list never changes once shown
          <ul key={i}>
            {group.map((item, j) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: as above
              <li key={j}>{item.text}</li>
            ))}
          </ul>
        ) : group.kind === "heading" ? (
          // A real heading, so screen readers can move through the notes by heading. h2: the
          // page's only other headings are its h1 and the start screen's h2.
          // biome-ignore lint/suspicious/noArrayIndexKey: as above
          <h2 key={i} className="release-notes-heading">
            {group.text}
          </h2>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: as above
          <p key={i}>{group.text}</p>
        ),
      )}
    </div>
  );
}
