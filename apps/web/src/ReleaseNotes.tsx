// SPDX-License-Identifier: AGPL-3.0-or-later

import { type NoteBlock, releaseNoteBlocks } from "./desktopUpdate";

/**
 * An update's release notes (Markdown from CHANGELOG.md) as headings, lists and paragraphs.
 * Only text goes into the elements; nothing from the notes is used as HTML.
 */
export function ReleaseNotes({ markdown }: { markdown: string }) {
  // Consecutive list items make one list.
  const groups: (NoteBlock | NoteBlock[])[] = [];
  for (const block of releaseNoteBlocks(markdown)) {
    const last = groups[groups.length - 1];
    if (block.kind === "item" && Array.isArray(last)) last.push(block);
    else groups.push(block.kind === "item" ? [block] : block);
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
          // biome-ignore lint/suspicious/noArrayIndexKey: as above
          <p key={i} className="release-notes-heading">
            {group.text}
          </p>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: as above
          <p key={i}>{group.text}</p>
        ),
      )}
    </div>
  );
}
