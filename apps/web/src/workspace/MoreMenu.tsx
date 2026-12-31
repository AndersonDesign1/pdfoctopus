// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The More menu: what's done with the file, and on narrow screens what the bar has no room for.

import type { ReactNode } from "react";
import { Icon } from "../ui/icons";
import { useTabName } from "../ui/tabScope";
import { useMenu } from "../ui/useMenu";
import { THEME_LABEL } from "./ThemeButton";
import type { Workspace } from "./useWorkspace";

export function MoreMenu({ ws }: { ws: Workspace }) {
  const tabName = useTabName();
  const { app, view, dialogs } = ws;
  const { busy, locked } = view;
  const { history } = view.state;
  const menu = useMenu();
  const item = (
    label: ReactNode,
    action: () => void,
    more: {
      disabled?: boolean;
      title?: string;
      keys?: string;
      pressed?: boolean;
    } = {},
  ) => (
    <button
      type="button"
      className="tool"
      disabled={more.disabled}
      onClick={() => menu.run(action)}
      title={more.title}
      aria-keyshortcuts={more.keys}
      aria-pressed={more.pressed}
    >
      {label}
    </button>
  );
  return (
    <div className="menu" ref={menu.ref}>
      <button
        type="button"
        className="tool icon menu-button"
        aria-label="More"
        title="Open, New, Save as, Export, Print and Properties"
        aria-expanded={menu.open}
        aria-controls={menu.open ? tabName("pdfo-file-menu") : undefined}
        onClick={menu.toggle}
      >
        <Icon name="more" />
      </button>
      {menu.open && (
        <div id={tabName("pdfo-file-menu")} className="menu-list">
          <p className="menu-head">File</p>
          {item("Open", () => app.chooseFile(), { keys: "Control+O" })}
          {item("New", () => dialogs.open({ kind: "create" }), {
            disabled: busy,
            title: "Make a new PDF: blank pages, pictures, or text",
          })}
          {item("Save as", () => ws.save(true), {
            disabled: locked,
            title: "Save a copy under a new name",
            keys: "Control+Shift+S",
          })}
          {item("Export", () => dialogs.open({ kind: "export" }), {
            disabled: locked,
            title: "Save pages as pictures, SVG drawings, text, a web page or a Word document",
          })}
          {item("Print", () => dialogs.open({ kind: "print" }), {
            disabled: locked,
            title: "Print the document as it is now, unsaved changes too",
            keys: "Control+P Meta+P",
          })}
          {item("Save by itself", ws.toggleAutosave, {
            title:
              "Save changes a few seconds after you make them, to a file you've saved before. " +
              "Signed files, and changes that rewrite the whole file, still wait for you",
            pressed: ws.autosave,
          })}
          {item("Properties", () => dialogs.open({ kind: "properties" }))}
          {item("Close", () => void app.tabs.close(ws.session), {
            title: "Close this document. It asks first if there are unsaved changes",
          })}
          <div className="narrow-only">
            <p className="menu-head">Edit and view</p>
            {item("Redo", () => ws.undoOrRedo("redo"), {
              disabled: locked || !history.canRedo,
              title: history.redoLabel ? `Redo ${history.redoLabel}` : "Nothing to redo",
              keys: "Control+Y",
            })}
            {item("Find in document", ws.find.openBox, { keys: "Control+F" })}
            {item("Dark pages", ws.toggleDarkPages, {
              title: "Light text on dark paper. Only changes how pages look here",
              keys: "Control+Shift+L Meta+Shift+L",
              pressed: app.darkPages,
            })}
            {item(<>Theme: {THEME_LABEL[app.theme]}</>, app.cycleTheme, {
              title: "Switch between light, dark and your system's setting",
            })}
            <p className="menu-head">Help</p>
            {item("Show the tour", () => ws.setTouring(true))}
          </div>
        </div>
      )}
    </div>
  );
}
