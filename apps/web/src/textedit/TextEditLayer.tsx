// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Edit text tool's layer over a page: every line of text outlined (purple if it can be
// edited, grey and dashed if not, with the reason), and a text box over the line being edited.
// Enter applies, Escape cancels. Clicking a line of a paragraph that can be edited as a whole
// opens the whole paragraph, with the cursor where the line was clicked, so text flows from
// line to line as it's typed (Ctrl+Enter applies); "Edit just this line" goes back to the one
// line, and "Edit paragraph" from a line to its paragraph. What's been typed comes along both
// ways (see paragraphText.ts). A line edited on its own doesn't wrap, so typing past its length
// says so. The text being typed is kept by the app (see TextDraft), so it survives the page
// being scrolled away and its layer removed.

import type { PageText, ParagraphInfo, TextLineInfo } from "@pdfoctopus/core";
import { MAX_LINE_TEXT, MAX_PARAGRAPH_TEXT } from "@pdfoctopus/core";
import type { CSSProperties, KeyboardEvent, MouseEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { lineKey, paragraphKey } from "./keys";
import type { LineSpan } from "./paragraphText";
import { caretAt, lineFromParagraph, lineSpans, spliceLine } from "./paragraphText";
import type { LineParagraph } from "./warnings";

/** A line (or the paragraph it's in) being edited, and the text typed so far. */
export interface TextDraft {
  line: TextLineInfo;
  text: string;
  /** Set when the whole paragraph is being edited: `text` is then the paragraph's. */
  paragraph?: ParagraphInfo;
  /** Where to put the cursor in the paragraph's text when its box opens. */
  caret?: number;
}

/** Shown when something would lose text that was typed but not applied. */
export const UNAPPLIED_TEXT =
  "Finish the text you're editing first: press Enter to apply it (Ctrl+Enter for a paragraph) or Escape to cancel.";

/** Whether the text being edited differs from what's on the page. */
export function isChanged(draft: TextDraft): boolean {
  return draft.text !== (draft.paragraph?.text ?? draft.line.text);
}

/** Room around a line's box, in points, so small text is easy to click. */
const PAD = 1.5;

/** Says that a line getting longer won't wrap, and what to do about it. */
function LongLineHint({
  shown,
  canReflow,
  style,
}: {
  shown: boolean;
  /** Its paragraph can be edited as a whole instead. */
  canReflow: boolean;
  style: CSSProperties;
}) {
  return (
    // Here before there's a hint: a screen reader only announces what changes inside it.
    <div role="status">
      {shown && (
        <div className="pdfo-text-hint" style={style}>
          {canReflow
            ? "Only this line changes, so words won't wrap to the next line. Press Edit paragraph to let them flow."
            : "Only this line changes, so words won't wrap to the next line, and this paragraph can't be reflowed (hover over Edit paragraph to see why)."}
        </div>
      )}
    </div>
  );
}

export function TextEditLayer({
  scale,
  busy,
  list,
  editing,
  onEditingChange,
  onEdit,
  onEditParagraph,
  onExplain,
}: {
  /** CSS pixels per point. */
  scale: number;
  busy: boolean;
  /** Reads this page's lines; called once each time the layer appears. */
  list(): Promise<PageText>;
  /** The line being edited on this page, if any, and what's been typed. */
  editing: TextDraft | null;
  /** A line picked, the text changed, or the edit finished or cancelled (null). */
  onEditingChange(draft: TextDraft | null): void;
  /**
   * Apply new text to a line. Resolves true once it's done (or false to keep editing).
   * `paragraph` is the paragraph the line is part of, for the warnings; `flow`, when given,
   * moves what's been typed into the paragraph's box instead, so it can wrap.
   */
  onEdit(
    line: TextLineInfo,
    text: string,
    signed: boolean,
    paragraph: LineParagraph,
    flow: (() => void) | null,
  ): Promise<boolean>;
  /** Apply new text to a paragraph, the same way. */
  onEditParagraph(
    paragraph: ParagraphInfo,
    line: TextLineInfo,
    text: string,
    signed: boolean,
  ): Promise<boolean>;
  /** Say why a line or paragraph can't be edited. */
  onExplain(reason: string | null): void;
}) {
  const [page, setPage] = useState<PageText | null>(null);
  const setEditing = onEditingChange;
  const listRef = useRef(list);
  listRef.current = list;
  const input = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  // While an input method is choosing characters, Enter and Escape are its (see keys.ts).
  const imeActive = useRef(false);
  const ime = {
    onCompositionStart: () => {
      imeActive.current = true;
    },
    onCompositionEnd: () => {
      imeActive.current = false;
    },
  };

  useEffect(() => {
    let live = true;
    listRef
      .current()
      .then((found) => {
        if (live) {
          setPage(found);
        }
      })
      .catch(() => {
        if (live) {
          setPage({ lines: [], paragraphs: [], signed: false });
        }
      });
    return () => {
      live = false;
    };
  }, []);

  // Focus the text box when a line or paragraph is picked or the layer comes back (after
  // scrolling), not on every keystroke. Text not changed yet is selected, so typing replaces it.
  const editingKey = editing
    ? `${editing.line.id}:${editing.paragraph ? `p${editing.paragraph.id}` : ""}`
    : undefined;
  const loaded = page !== null;
  const original = editing ? (editing.paragraph?.text ?? editing.line.text) : "";
  const fresh = editing ? editing.text === original : false;
  const freshRef = useRef(fresh);
  freshRef.current = fresh;
  const caretRef = useRef(editing?.caret);
  caretRef.current = editing?.caret;
  useEffect(() => {
    if (editingKey === undefined || !loaded) {
      return;
    }
    const box = input.current ?? area.current;
    box?.focus();
    if (freshRef.current && input.current) {
      input.current.select();
    }
    const caret = caretRef.current;
    if (area.current && caret !== undefined) {
      area.current.setSelectionRange(caret, caret);
      // Bring the clicked line into view inside the box, not just the paragraph's first one.
      const { scrollHeight, value } = area.current;
      area.current.scrollTop = value.length ? (scrollHeight * caret) / value.length - 20 : 0;
    }
  }, [editingKey, loaded]);

  if (!page) {
    return null;
  }

  const paragraphOf = (line: TextLineInfo) =>
    page.paragraphs.find((p) => p.lines.includes(line.id)) ?? null;
  const paragraph = editing?.paragraph ?? null;
  const hidden = new Set(paragraph ? paragraph.lines : editing ? [editing.line.id] : []);
  const lineParagraph = editing && !paragraph ? paragraphOf(editing.line) : null;

  /** Where a line sits in its paragraph's text, or null when it can't be found. */
  const spanOf = (para: ParagraphInfo, line: TextLineInfo): LineSpan | null => {
    const texts = para.lines.map((id) => page.lines.find((l) => l.id === id)?.text ?? "");
    return lineSpans(para.text, texts)?.[para.lines.indexOf(line.id)] ?? null;
  };

  /** Open a paragraph's box, carrying over what's been typed for one of its lines. */
  const openParagraph = (para: ParagraphInfo, line: TextLineInfo, typed: string, along = 0) => {
    const span = spanOf(para, line);
    const changed = typed !== line.text;
    if (!span) {
      if (changed) {
        onExplain(
          "What you've typed on this line couldn't be matched up with the paragraph's text, so it can't be carried over. Apply it to the line, or press Escape and click the line again to edit the whole paragraph.",
        );
        return;
      }
      setEditing({ line, text: para.text, paragraph: para });
      return;
    }
    const text = changed ? spliceLine(para.text, span, typed) : para.text;
    // After what was typed: where the rest of the paragraph starts again.
    const caret = changed
      ? text.length - (para.text.length - span.end)
      : caretAt(para.text, span, along);
    setEditing({ line, text, paragraph: para, caret });
  };

  /** Go from the paragraph's box back to the one line, if what's been typed fits in it. */
  const openLine = () => {
    if (!editing?.paragraph) {
      return;
    }
    const para = editing.paragraph;
    const span = spanOf(para, editing.line);
    const text = span
      ? lineFromParagraph(para.text, editing.text, span, editing.line.text)
      : editing.text === para.text
        ? editing.line.text
        : null;
    if (text === null) {
      onExplain(
        "Your changes reach past this line (or start a new line), so they can only be made to the whole paragraph. Apply them here, or undo them to edit just this line.",
      );
      return;
    }
    setEditing({ line: editing.line, text });
  };

  /** The paragraph a line being edited on its own is part of, as the warnings need it. */
  const lineContext: LineParagraph =
    editing && lineParagraph
      ? {
          editable: lineParagraph.editable,
          reason: lineParagraph.reason,
          room: roomInParagraph(editing.line, lineParagraph),
          size: editing.line.size,
        }
      : null;
  // Typed past the line's length in a paragraph: say the line won't wrap, before it's applied.
  const longer =
    editing !== null &&
    lineParagraph !== null &&
    editing.text.trim().length > editing.line.text.trim().length;

  const commit = async () => {
    if (!editing || busy) {
      return;
    }
    if (editing.text === original) {
      setEditing(null);
      return;
    }
    const flowInto = lineParagraph?.editable ? lineParagraph : null;
    const flow =
      flowInto && spanOf(flowInto, editing.line)
        ? () => openParagraph(flowInto, editing.line, editing.text)
        : null;
    const done = paragraph
      ? await onEditParagraph(paragraph, editing.line, editing.text, page.signed)
      : await onEdit(editing.line, editing.text, page.signed, lineContext, flow);
    if (done) {
      setEditing(null);
    } else {
      (input.current ?? area.current)?.focus();
    }
  };

  const cancelKey = (e: KeyboardEvent) => {
    // Only the edit is cancelled; the tool stays picked.
    e.preventDefault();
    e.stopPropagation();
    setEditing(null);
  };

  return (
    <div className="pdfo-text-edit-layer">
      {page.lines.map((line) => {
        if (hidden.has(line.id)) {
          return null;
        }
        const [x0, y0, x1, y1] = line.rect;
        const box: CSSProperties = {
          left: (x0 - PAD) * scale,
          top: (y0 - PAD) * scale,
          width: (x1 - x0 + 2 * PAD) * scale,
          height: (y1 - y0 + 2 * PAD) * scale,
        };
        return (
          <button
            key={line.id}
            type="button"
            className={line.editable ? "pdfo-text-line" : "pdfo-text-line locked"}
            style={box}
            disabled={busy}
            title={line.editable ? `Edit “${line.text.trim()}”` : (line.reason ?? undefined)}
            aria-label={
              line.editable
                ? `Edit line “${line.text.trim()}”`
                : `“${line.text.trim()}” can't be edited: ${line.reason ?? ""}`
            }
            onClick={(e) => {
              // Opening another line would drop what's typed in this one.
              if (editing && isChanged(editing)) {
                onExplain(UNAPPLIED_TEXT);
                // Back to the text, so Enter applies it instead of pressing this line again.
                (input.current ?? area.current)?.focus();
                return;
              }
              if (!line.editable) {
                onExplain(line.reason);
                return;
              }
              // A line of a paragraph opens the whole paragraph, so the text can flow.
              const para = paragraphOf(line);
              if (para?.editable && para.lines.length > 1) {
                openParagraph(para, line, line.text, alongLine(e, line));
              } else {
                setEditing({ line, text: line.text });
              }
            }}
          />
        );
      })}
      {editing && !paragraph && (
        <input
          ref={input}
          className="pdfo-text-input"
          style={inputStyle(editing.line, scale)}
          value={editing.text}
          dir={editing.line.direction}
          maxLength={MAX_LINE_TEXT}
          spellCheck={false}
          aria-label="New text for the line. Enter applies, Escape cancels."
          disabled={busy}
          onChange={(e) => setEditing({ line: editing.line, text: e.target.value })}
          {...ime}
          onKeyDown={(e) => {
            const action = lineKey(
              { key: e.key, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode },
              imeActive.current,
            );
            if (action === "apply") {
              e.preventDefault();
              void commit();
            } else if (action === "cancel") {
              cancelKey(e);
            }
          }}
        />
      )}
      {editing && lineParagraph && (
        <button
          type="button"
          className={
            lineParagraph.editable ? "pdfo-text-switch" : "pdfo-text-switch pdfo-text-switch-off"
          }
          style={switchStyle(editing.line, scale)}
          disabled={busy}
          title={
            lineParagraph.editable
              ? "Edit the whole paragraph, so the text flows from line to line"
              : (lineParagraph.reason ?? undefined)
          }
          // Keep the line's text box focused until the switch is made.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (!lineParagraph.editable) {
              onExplain(lineParagraph.reason);
              return;
            }
            openParagraph(lineParagraph, editing.line, editing.text);
          }}
        >
          Edit paragraph
        </button>
      )}
      {editing && !paragraph && (
        <LongLineHint
          shown={longer}
          canReflow={lineParagraph?.editable ?? false}
          style={hintStyle(editing.line, scale)}
        />
      )}
      {editing && paragraph && (
        <button
          type="button"
          className="pdfo-text-switch pdfo-text-switch-quiet"
          style={switchStyle({ ...editing.line, rect: paragraph.rect }, scale)}
          disabled={busy}
          title="Change only the line you clicked; text won't flow to the next line"
          onMouseDown={(e) => e.preventDefault()}
          onClick={openLine}
        >
          Edit just this line
        </button>
      )}
      {editing && paragraph && (
        <div className="pdfo-paragraph-editor" style={areaStyle(paragraph, editing.line, scale)}>
          <textarea
            ref={area}
            className="pdfo-paragraph-input"
            style={areaTextStyle(paragraph, editing.line, scale)}
            value={editing.text}
            dir={paragraph.direction}
            maxLength={MAX_PARAGRAPH_TEXT}
            spellCheck={false}
            aria-label="New text for the paragraph. Ctrl+Enter applies, Escape cancels."
            disabled={busy}
            onChange={(e) => setEditing({ ...editing, text: e.target.value })}
            {...ime}
            onKeyDown={(e) => {
              const action = paragraphKey(
                {
                  key: e.key,
                  ctrlKey: e.ctrlKey,
                  metaKey: e.metaKey,
                  isComposing: e.nativeEvent.isComposing,
                  keyCode: e.keyCode,
                },
                imeActive.current,
              );
              if (action === "apply") {
                e.preventDefault();
                void commit();
              } else if (action === "cancel") {
                cancelKey(e);
              }
            }}
          />
          <div className="pdfo-paragraph-actions">
            <span className="pdfo-paragraph-hint">Ctrl+Enter applies · Esc cancels</span>
            <button
              type="button"
              className="button secondary"
              disabled={busy}
              onClick={() => setEditing(null)}
            >
              Cancel
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => void commit()}>
              Apply
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Where a box starts, as shown: its top-left corner as text in it reads. */
function origin(rect: readonly number[], rotation: number): [number, number] {
  const [x0, y0, x1, y1] = rect as [number, number, number, number];
  return rotation === 90
    ? [x1, y0]
    : rotation === 180
      ? [x1, y1]
      : rotation === 270
        ? [x0, y1]
        : [x0, y0];
}

function fontStyle(line: TextLineInfo, scale: number): CSSProperties {
  const [r, g, b] = line.color.map((c) => Math.round(c * 255));
  return {
    fontSize: Math.max(line.size * scale, 8),
    fontFamily: line.mono ? "monospace" : line.serif ? "serif" : "sans-serif",
    fontWeight: line.bold ? 700 : 400,
    fontStyle: line.italic ? "italic" : "normal",
    color: `rgb(${r} ${g} ${b})`,
  };
}

/** A text box over a line, in its font's style, turned the way the line reads. */
function inputStyle(line: TextLineInfo, scale: number): CSSProperties {
  const [x0, y0, x1, y1] = line.rect;
  const along = line.rotation === 90 || line.rotation === 270 ? y1 - y0 : x1 - x0;
  const across = line.rotation === 90 || line.rotation === 270 ? x1 - x0 : y1 - y0;
  const [left, top] = origin(line.rect, line.rotation);
  // Room to type more than was there; the engine says if it no longer fits.
  const width = Math.max((along + 2 * PAD) * scale + 40, 120);
  // A line read right to left keeps its right edge, so its box grows to the left.
  const rtl = line.direction === "rtl" && line.rotation === 0;
  return {
    ...fontStyle(line, scale),
    left: rtl ? (x1 + PAD) * scale - width : (left - PAD) * scale,
    top: (top - PAD) * scale,
    width,
    height: (across + 2 * PAD) * scale,
    transform: line.rotation ? `rotate(${line.rotation}deg)` : undefined,
    transformOrigin: "0 0",
  };
}

/**
 * Points from where a line starts to its paragraph's far edge, the way the line reads (to the
 * right margin for left-to-right text), or null for a turned line read right to left.
 */
function roomInParagraph(line: TextLineInfo, paragraph: ParagraphInfo): number | null {
  const [lx0, ly0, lx1, ly1] = line.rect;
  const [px0, py0, px1, py1] = paragraph.rect;
  const rtl = line.direction === "rtl";
  if (rtl && line.rotation !== 0) {
    return null;
  }
  switch (line.rotation) {
    case 90:
      return py1 - ly0;
    case 180:
      return lx1 - px0;
    case 270:
      return ly1 - py0;
    default:
      return rtl ? lx1 - px0 : px1 - lx0;
  }
}

/** How far along a line it was clicked, in reading order, from 0 to 1 (0 from the keyboard). */
function alongLine(e: MouseEvent<HTMLElement>, line: TextLineInfo): number {
  if (e.detail === 0) {
    return 0;
  }
  const box = e.currentTarget.getBoundingClientRect();
  const x = box.width ? (e.clientX - box.left) / box.width : 0;
  const y = box.height ? (e.clientY - box.top) / box.height : 0;
  const along =
    line.rotation === 90 ? y : line.rotation === 180 ? 1 - x : line.rotation === 270 ? 1 - y : x;
  return line.direction === "rtl" ? 1 - along : along;
}

/** The note under a line's text box saying it won't wrap. */
function hintStyle(line: TextLineInfo, scale: number): CSSProperties {
  const [x0, y0, x1, y1] = line.rect;
  const across = line.rotation === 90 || line.rotation === 270 ? x1 - x0 : y1 - y0;
  const [left, top] = origin(line.rect, line.rotation);
  return {
    left: (left - PAD) * scale,
    top: (top + across + PAD) * scale + 4,
    transform: line.rotation ? `rotate(${line.rotation}deg)` : undefined,
    transformOrigin: `0 ${-(across + 2 * PAD) * scale - 4}px`,
  };
}

/** The "Edit paragraph" (or "Edit just this line") button, just above the box being edited. */
function switchStyle(line: Pick<TextLineInfo, "rect" | "rotation">, scale: number): CSSProperties {
  const [left, top] = origin(line.rect, line.rotation);
  return {
    left: (left - PAD) * scale,
    top: (top - PAD) * scale - 26,
    transform: line.rotation ? `rotate(${line.rotation}deg)` : undefined,
    transformOrigin: "0 26px",
  };
}

/** The paragraph's box, turned the way it reads, with room under it for its buttons. */
function areaStyle(paragraph: ParagraphInfo, line: TextLineInfo, scale: number): CSSProperties {
  const [x0, y0, x1, y1] = paragraph.rect;
  const turned = line.rotation === 90 || line.rotation === 270;
  const along = turned ? y1 - y0 : x1 - x0;
  const [left, top] = origin(paragraph.rect, line.rotation);
  return {
    left: (left - PAD) * scale,
    top: (top - PAD) * scale,
    width: Math.max((along + 2 * PAD) * scale, 220),
    transform: line.rotation ? `rotate(${line.rotation}deg)` : undefined,
    transformOrigin: "0 0",
  };
}

function areaTextStyle(paragraph: ParagraphInfo, line: TextLineInfo, scale: number): CSSProperties {
  const [x0, y0, x1, y1] = paragraph.rect;
  const turned = line.rotation === 90 || line.rotation === 270;
  const across = turned ? x1 - x0 : y1 - y0;
  const count = Math.max(paragraph.lines.length, 1);
  // The paragraph's own line spacing, so the text wraps about where it will on the page.
  const spacing = count > 1 ? (across - line.size * 1.2) / (count - 1) : line.size * 1.2;
  return {
    ...fontStyle(line, scale),
    height: (across + 2 * PAD) * scale + spacing * scale,
    lineHeight: `${Math.max(spacing, line.size) * scale}px`,
  };
}
