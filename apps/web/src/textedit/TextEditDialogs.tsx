// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Dialogs for the Edit text tool: the warnings before a change is made, and what can and
// can't be edited.

import { Modal } from "../ui/Dialogs";

export function TextEditConfirm({
  warnings,
  title = "Change this line?",
  applyLabel = "Change it",
  switchLabel,
  onApply,
  onSwitch,
  onCancel,
}: {
  warnings: string[];
  title?: string;
  applyLabel?: string;
  /** Another way to make the change (editing the whole paragraph): then it's the main button. */
  switchLabel?: string;
  onApply(): void;
  onSwitch?(): void;
  onCancel(): void;
}) {
  const switching = Boolean(switchLabel && onSwitch);
  return (
    <Modal title={title} onClose={onCancel}>
      {warnings.map((w) => (
        <p key={w}>{w}</p>
      ))}
      <p className="status">You can undo the change with Ctrl+Z.</p>
      <div className="pdfo-dialog-actions">
        <button type="button" className="button secondary" onClick={onCancel}>
          Keep editing
        </button>
        <button
          type="button"
          className={switching ? "button secondary" : "button"}
          onClick={onApply}
        >
          {applyLabel}
        </button>
        {switching && (
          <button type="button" className="button" onClick={onSwitch}>
            {switchLabel}
          </button>
        )}
      </div>
    </Modal>
  );
}

export function TextEditHelp({ onClose }: { onClose(): void }) {
  return (
    <Modal title="Editing text" onClose={onClose}>
      <p>
        Click a line of text to change it, then press <kbd>Enter</kbd> to apply or <kbd>Esc</kbd> to
        cancel. The new text starts where the line did, in the same font, size and colour.
      </p>
      <p>
        <strong>Paragraphs:</strong> clicking a line of a paragraph opens the whole paragraph, so
        the text flows from line to line as you add or remove words, lined up as it was;{" "}
        <kbd>Ctrl</kbd>+<kbd>Enter</kbd> applies. If it no longer fits, you're asked first, as the
        extra lines would overlap what's below. Nothing else on the page moves.
      </p>
      <p>
        <strong>Just one line:</strong> press <strong>Edit just this line</strong> above the
        paragraph. A line edited on its own doesn't wrap: words that don't fit run past its end.
        Whatever you typed comes along when you switch between the two.
      </p>
      <p>
        <strong>Other writing:</strong> Hebrew and Arabic are typed in reading order and keep the
        line's right edge. Arabic can be edited only where the file says which joined form each
        letter is. Chinese, Japanese and Korean can be edited, and a paragraph may break between any
        two characters, but only with characters the file's font already has (there's no standard
        font to stand in). In columns, a paragraph flows within its own column.
      </p>
      <p>
        <strong>Lines with a purple box</strong> can be edited. Lines with a grey dashed box can't;
        hover over one, or click it, to see why.
      </p>
      <p>What can't be edited yet:</p>
      <ul className="pdfo-help-list">
        <li>
          A paragraph in more than one font or size (a bold word, say) as a whole: edit it a line at
          a time. Text flowing from one column or page to the next, and tables.
        </li>
        <li>
          Vertical text, Hebrew or Arabic with vowel marks, Arabic whose joined letter forms the
          file doesn't name, and lines mixing directions in a way that isn't clear.
        </li>
        <li>Slanted or mirrored text, and text that's partly hidden.</li>
        <li>
          Text inside a graphic placed on the page (a form XObject), or in a drawn (Type 3) font.
        </li>
        <li>The invisible text of a scan, which only makes it searchable.</li>
        <li>Files whose permissions don't allow changes, until they're unlocked (Password).</li>
      </ul>
      <p className="status">
        If the font in the file doesn't have a character you type (fonts are often embedded with
        only the letters used), a standard font (Helvetica, Times or Courier) is used instead, and
        you're told first. Comments, form fields and stamps are edited with their own tools.
      </p>
      <div className="pdfo-dialog-actions">
        <button type="button" className="button" onClick={onClose}>
          OK
        </button>
      </div>
    </Modal>
  );
}
