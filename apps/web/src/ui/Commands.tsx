// SPDX-License-Identifier: AGPL-3.0-or-later
//
// "Find an action" (Ctrl+K, or ⌘K on a Mac): type what you want to do, and run it with Enter.
// Every tool and command in the app is here, so nothing needs hunting for in the dock or the
// File menu. A combobox over a list of options, as the ARIA authoring practices describe.

import { useEffect, useId, useMemo, useRef, useState } from "react";

export interface Command {
  /** Unique, stable: the option's id in the page. */
  id: string;
  /** What it does, as people would say it: "Rotate pages right". */
  name: string;
  /** Where it lives in the app: "Pages", "File". */
  group: string;
  /** Other words people might type for it: "turn", "combine". */
  keywords?: string;
  disabled?: boolean;
  run(): void;
}

/** How well a command matches what was typed: 0 for no match, higher is better. */
export function score(command: Command, query: string): number {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) {
    return 1;
  }
  const name = command.name.toLowerCase();
  const rest = `${command.group} ${command.keywords ?? ""}`.toLowerCase();
  let total = 0;
  for (const word of words) {
    if (name.startsWith(word)) {
      total += 4;
    } else if (name.split(/\s+/).some((w) => w.startsWith(word))) {
      total += 3;
    } else if (name.includes(word)) {
      total += 2;
    } else if (rest.split(/\s+/).some((w) => w.startsWith(word))) {
      total += 1;
    } else {
      return 0;
    }
  }
  return total;
}

/** The commands that match, best first; ties keep their order in the list. */
export function matching(commands: Command[], query: string): Command[] {
  return commands
    .map((command, index) => ({ command, index, score: score(command, query) }))
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((m) => m.command);
}

export function Commands({ commands, onClose }: { commands: Command[]; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const found = useMemo(() => matching(commands, query), [commands, query]);
  const current = found[Math.min(active, found.length - 1)];

  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
    input.current?.focus();
    return () => {
      // Back to what had the focus, unless the command moved it on (to a dialog, say).
      const focus = document.activeElement;
      if (focus && focus !== document.body && !dialog?.contains(focus)) {
        return;
      }
      if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected) {
        requestAnimationFrame(() => {
          const now = document.activeElement;
          if (!now || now === document.body) {
            opener.focus();
          }
        });
      }
    };
  }, []);

  // Keep the highlighted option in view as the arrow keys move it.
  useEffect(() => {
    if (!current) {
      return;
    }
    document.getElementById(`${listId}-${current.id}`)?.scrollIntoView({ block: "nearest" });
  }, [current, listId]);

  const run = (command: Command | undefined) => {
    if (!command || command.disabled) {
      return;
    }
    onClose();
    // After the palette has gone, so a dialog the command opens gets the focus.
    requestAnimationFrame(() => command.run());
  };

  return (
    <dialog
      ref={ref}
      className="pdfo-commands"
      aria-label="Find an action"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        // A click on the backdrop (the dialog itself, outside its box) closes it.
        if (e.target === ref.current) {
          onClose();
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className="pdfo-commands-box">
        <input
          ref={input}
          className="pdfo-commands-input"
          role="combobox"
          aria-label="Find an action"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={current ? `${listId}-${current.id}` : undefined}
          placeholder="Type an action, like sign or compress"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            const last = found.length - 1;
            if (e.key === "ArrowDown") {
              setActive((i) => (i >= last ? 0 : i + 1));
            } else if (e.key === "ArrowUp") {
              setActive((i) => (i <= 0 ? last : i - 1));
            } else if (e.key === "Home" && e.ctrlKey) {
              setActive(0);
            } else if (e.key === "End" && e.ctrlKey) {
              setActive(last);
            } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              run(current);
            } else {
              return;
            }
            e.preventDefault();
          }}
        />
        <div id={listId} className="pdfo-commands-list" role="listbox" aria-label="Actions">
          {found.map((command) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the combobox's arrow keys and Enter pick options
            <div
              key={command.id}
              id={`${listId}-${command.id}`}
              role="option"
              aria-selected={command === current}
              aria-disabled={command.disabled || undefined}
              // Reached with the arrow keys from the box above, not with Tab.
              tabIndex={-1}
              className="pdfo-command"
              onPointerMove={() => setActive(found.indexOf(command))}
              onClick={() => run(command)}
            >
              <span className="pdfo-command-name">{command.name}</span>
              <span className="pdfo-command-group">{command.group}</span>
            </div>
          ))}
        </div>
        {!found.length && <p className="pdfo-commands-empty">No action matches that.</p>}
      </div>
    </dialog>
  );
}
