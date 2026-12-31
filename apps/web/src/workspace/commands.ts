// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Everything "Find an action" (ui/Commands.tsx) can run, in the order it lists them.

import type { ToolId } from "../annotate/tools";
import { toolById } from "../annotate/tools";
import { FIELD_KIND_NAMES } from "../form/fieldKinds";
import type { Job } from "../jobs";
import { FORM_TOOLS, JOB_TOOLS } from "../jobs";
import { articled } from "../session/messages";
import type { Command } from "../ui/Commands";
import type { Workspace } from "./useWorkspace";

type Entry = [
  id: string,
  name: string,
  run: () => void,
  more?: { keywords?: string; disabled?: boolean },
];

/** Entries of one group, as commands. */
function group(name: string, entries: Entry[]): Command[] {
  return entries.map(([id, label, run, more]) => ({ id, name: label, group: name, run, ...more }));
}

/** Go to a job first, then do something there; nothing if it can't go now. */
function inJob(ws: Workspace, job: Job, run: () => void): () => void {
  return () => {
    if (ws.pickJob(job)) {
      run();
    }
  };
}

/** The tools in a job's tray, each picked unless it already is. */
function toolEntries(ws: Workspace, job: Job, keywords?: string): Entry[] {
  const { mode, locked } = ws.view;
  const picked = (tool: ToolId) => mode.kind === "draw" && mode.tool === tool;
  return (JOB_TOOLS[job] ?? []).map((tool) => [
    `tool-${tool}`,
    toolById(tool).label,
    inJob(ws, job, () => {
      if (!picked(tool)) {
        ws.annotations.pickTool(tool);
      }
    }),
    { keywords, disabled: locked },
  ]);
}

function openCommands({ app, view, dialogs }: Workspace): Command[] {
  const disabled = view.busy;
  return group("File", [
    ["open", "Open a PDF", () => app.chooseFile(), { keywords: "file load", disabled }],
    [
      "new",
      "Make a new PDF",
      () => dialogs.open({ kind: "create" }),
      { keywords: "create blank pictures images", disabled },
    ],
  ]);
}

function fileCommands({ view, dialogs, save, autosave, toggleAutosave }: Workspace): Command[] {
  const disabled = view.locked;
  return group("File", [
    ["save", "Save", () => save(), { keywords: "download", disabled }],
    ["save-as", "Save as", () => save(true), { keywords: "copy download rename", disabled }],
    [
      "export",
      "Export",
      () => dialogs.open({ kind: "export" }),
      { keywords: "image png jpg jpeg svg text html picture", disabled },
    ],
    ["print", "Print", () => dialogs.open({ kind: "print" }), { keywords: "paper", disabled }],
    [
      "autosave",
      autosave ? "Stop saving by itself" : "Save by itself",
      toggleAutosave,
      { keywords: "autosave automatic automatically" },
    ],
    [
      "properties",
      "Properties",
      () => dialogs.open({ kind: "properties" }),
      { keywords: "info metadata title author size" },
    ],
  ]);
}

function tabCommands({ app, session }: Workspace): Command[] {
  const { tabs } = app.tabs.state;
  const disabled = tabs.length < 2;
  return group("Tabs", [
    [
      "close",
      "Close this document",
      () => void app.tabs.close(session),
      { keywords: "tab exit done" },
    ],
    ["new-tab", "New tab", () => app.tabs.addEmpty(), { keywords: "another document" }],
    ["next-tab", "Next tab", () => app.tabs.step(1), { keywords: "switch document", disabled }],
    [
      "previous-tab",
      "Previous tab",
      () => app.tabs.step(-1),
      { keywords: "switch document back", disabled },
    ],
  ]);
}

function historyCommands({ view, undoOrRedo }: Workspace): Command[] {
  const { history } = view.state;
  return group("Edit", [
    ["undo", "Undo", () => undoOrRedo("undo"), { disabled: !history.canUndo || view.busy }],
    ["redo", "Redo", () => undoOrRedo("redo"), { disabled: !history.canRedo || view.busy }],
  ]);
}

function annotateCommands(ws: Workspace): Command[] {
  const { view, annotations } = ws;
  const select = inJob(ws, "annotate", () => {
    if (view.mode.kind !== "select") {
      annotations.pickSelect();
    }
  });
  return group("Annotate", [
    [
      "select",
      "Select annotations",
      select,
      { keywords: "move resize pick", disabled: view.locked },
    ],
    ...toolEntries(ws, "annotate", "mark draw annotate"),
  ]);
}

function signCommands(ws: Workspace): Command[] {
  const { stamps, dialogs, choosePicture } = ws;
  const disabled = ws.view.locked;
  const sign = (run: () => void) => inJob(ws, "sign", run);
  return group("Sign", [
    [
      "sign",
      "Sign",
      sign(() => stamps.openSign("signature")),
      { keywords: "signature autograph", disabled },
    ],
    ["initials", "Initials", sign(() => stamps.openSign("initials")), { disabled }],
    ["date", "Add today's date", sign(stamps.placeDate), { keywords: "today", disabled }],
    [
      "stamp",
      "Stamp",
      sign(() => dialogs.open({ kind: "stamp" })),
      { keywords: "approved draft", disabled },
    ],
    ["image", "Add a picture", choosePicture, { keywords: "image logo photo", disabled }],
  ]);
}

function fillCommands(ws: Workspace): Command[] {
  const { view, forms, dialogs } = ws;
  const { mode } = view;
  const disabled = view.locked;
  const fields = FORM_TOOLS.map(
    (kind): Entry => [
      `field-${kind}`,
      `Add ${articled(FIELD_KIND_NAMES[kind].toLowerCase())}`,
      inJob(ws, "fill", () => {
        if (!(mode.kind === "form" && mode.tool === kind)) {
          forms.pickFormTool(kind);
        }
      }),
      { keywords: "form field", disabled },
    ],
  );
  const flatten: Entry = [
    "flatten",
    "Flatten form",
    inJob(ws, "fill", () => dialogs.open({ kind: "flatten" })),
    { keywords: "form fields lock", disabled },
  ];
  return group("Fill", view.doc?.info.form.fields ? [...fields, flatten] : fields);
}

function editCommands(ws: Workspace): Command[] {
  const { view, text } = ws;
  const editText = inJob(ws, "edit", () => {
    if (view.mode.kind !== "text") {
      text.pickEditText();
    }
  });
  return group("Edit", [
    ["edit-text", "Edit text", editText, { keywords: "typo change words", disabled: view.locked }],
    ...toolEntries(ws, "edit"),
  ]);
}

function pageCommands({ view, pages, dialogs, compress }: Workspace): Command[] {
  const disabled = view.locked;
  const all = disabled || view.targets.length >= view.pageCount;
  return group("Pages", [
    [
      "rotate-left",
      "Rotate pages left",
      () => pages.rotate(-90),
      { keywords: "turn anticlockwise counterclockwise", disabled },
    ],
    [
      "rotate-right",
      "Rotate pages right",
      () => pages.rotate(90),
      { keywords: "turn clockwise", disabled },
    ],
    ["delete-pages", "Delete pages", pages.remove, { keywords: "remove", disabled: all }],
    ["extract", "Extract pages", pages.extract, { keywords: "save copy new pdf", disabled }],
    [
      "move",
      "Move pages",
      () => dialogs.open({ kind: "move" }),
      { keywords: "reorder order", disabled: all },
    ],
    ["blank", "Insert a blank page", pages.insertBlank, { keywords: "add empty", disabled }],
    ["insert", "Insert a PDF", pages.openInsert, { keywords: "add pages", disabled }],
    ["merge", "Merge PDFs", pages.openMerge, { keywords: "combine join", disabled }],
    [
      "split",
      "Split",
      () => dialogs.open({ kind: "split" }),
      { keywords: "separate break", disabled },
    ],
    ["compress", "Compress", compress.open, { keywords: "smaller shrink reduce size", disabled }],
  ]);
}

function protectCommands(ws: Workspace): Command[] {
  const { view, dialogs } = ws;
  const disabled = view.locked;
  const entries = toolEntries(ws, "protect", "black out hide private");
  if (view.doc?.info.redactionMarks) {
    entries.push([
      "apply-redactions",
      "Apply redactions",
      () => dialogs.open({ kind: "redact" }),
      { keywords: "black out remove", disabled },
    ]);
  }
  entries.push([
    "password",
    "Password",
    () => dialogs.open({ kind: "password" }),
    { keywords: "lock encrypt protect permissions", disabled },
  ]);
  return group("Protect", entries);
}

function viewCommands({ app, view, find }: Workspace): Command[] {
  return group("View", [
    ["find", "Find in document", find.openBox, { keywords: "search words text" }],
    ["zoom-in", "Zoom in", () => view.zoomBy(1), { keywords: "bigger larger" }],
    ["zoom-out", "Zoom out", () => view.zoomBy(-1), { keywords: "smaller" }],
    [
      "pages-list",
      app.sidebar ? "Hide the page list" : "Show the page list",
      app.toggleSidebar,
      { keywords: "thumbnails sidebar" },
    ],
  ]);
}

function lookCommands({ app, toggleDarkPages }: Workspace): Command[] {
  return group("View", [
    [
      "dark-pages",
      app.darkPages ? "Turn dark pages off" : "Turn dark pages on",
      toggleDarkPages,
      { keywords: "dark night light text paper invert reading" },
    ],
    ["theme", "Change the theme", app.cycleTheme, { keywords: "dark light mode" }],
  ]);
}

export function commandsFor(ws: Workspace): Command[] {
  if (!ws.view.doc) {
    return [...openCommands(ws), ...lookCommands(ws)];
  }
  return [
    ...openCommands(ws),
    ...fileCommands(ws),
    ...historyCommands(ws),
    ...annotateCommands(ws),
    ...signCommands(ws),
    ...fillCommands(ws),
    ...editCommands(ws),
    ...pageCommands(ws),
    ...protectCommands(ws),
    ...viewCommands(ws),
    ...group("Help", [
      ["tour", "Show the tour", () => ws.setTouring(true), { keywords: "tutorial help" }],
      [
        "news",
        "What's new",
        () => ws.app.welcome.showNews(),
        { keywords: "update changes version" },
      ],
    ]),
    ...lookCommands(ws),
    ...tabCommands(ws),
  ];
}
