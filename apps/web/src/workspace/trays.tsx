// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Each job's tools, in the dock's tray.

import type { ReactNode } from "react";
import type { ToolId } from "../annotate/tools";
import { cssColor, hasColor, PALETTE, toolById, WIDTHS } from "../annotate/tools";
import { FIELD_KIND_NAMES } from "../form/fieldKinds";
import type { Job } from "../jobs";
import { FORM_TOOLS, JOB_TOOLS } from "../jobs";
import { articled } from "../session/messages";
import type { IconName } from "../ui/icons";
import { Icon } from "../ui/icons";
import { useTabName } from "../ui/tabScope";
import type { Workspace } from "./useWorkspace";

interface TrayProps {
  ws: Workspace;
}

/** A tool with its name on it, and its icon if it has one. */
function TextTool({
  children,
  icon,
  className = "",
  ...button
}: {
  children: ReactNode;
  icon?: IconName;
  className?: string;
  disabled?: boolean;
  title?: string;
  onClick(): void;
  "aria-pressed"?: boolean;
  "aria-label"?: string;
}) {
  return (
    <button
      type="button"
      className={`tool${icon ? " with-icon" : ""}${className && ` ${className}`}`}
      {...button}
    >
      {icon ? (
        <>
          <Icon name={icon} />
          <span className="tool-label">{children}</span>
        </>
      ) : (
        children
      )}
    </button>
  );
}

/** A tool shown as an icon; its name is its tip and what's read out. */
function IconTool({
  icon,
  label,
  ...button
}: {
  icon: IconName;
  label: string;
  disabled?: boolean;
  onClick(): void;
  "aria-pressed"?: boolean;
}) {
  return (
    <button type="button" className="tool icon" aria-label={label} title={label} {...button}>
      <Icon name={icon} />
    </button>
  );
}

const Divider = () => <span className="divider" />;

/** An annotation tool's button: an icon, or with `labelled` an icon and its name. */
function DrawTool({ ws, id, labelled }: { ws: Workspace; id: ToolId; labelled: boolean }) {
  const { mode, locked } = ws.view;
  const { label } = toolById(id);
  return (
    <button
      type="button"
      className={labelled ? "tool with-icon" : "tool icon"}
      disabled={locked}
      aria-pressed={mode.kind === "draw" && mode.tool === id}
      aria-label={label}
      title={label}
      onClick={() => ws.annotations.pickTool(id)}
    >
      <Icon name={id} />
      {labelled && (
        <span className="tool-label" aria-hidden="true">
          {label}
        </span>
      )}
    </button>
  );
}

function DrawTools({ ws, job, labelled = false }: TrayProps & { job: Job; labelled?: boolean }) {
  return JOB_TOOLS[job]?.map((id) => <DrawTool key={id} ws={ws} id={id} labelled={labelled} />);
}

/** The picked tool's colour and line width, in the tray that holds the tool. */
function ToolOptions({ ws, job }: TrayProps & { job: Job }) {
  const tabName = useTabName();
  const { app } = ws;
  const { mode } = ws.view;
  if (mode.kind !== "draw" || !JOB_TOOLS[job]?.includes(mode.tool)) {
    return null;
  }
  const { tool } = mode;
  const current = app.toolColors[tool] ?? toolById(tool).defaultColor;
  return (
    <>
      {hasColor(tool) && (
        <>
          <Divider />
          <fieldset className="pdfo-fieldset pdfo-colours">
            <legend className="visually-hidden">Colour</legend>
            {PALETTE.map((c) => (
              <label key={c.label} className="pdfo-colour" title={c.label}>
                <input
                  type="radio"
                  name={tabName("annotation-colour")}
                  checked={current.join() === c.value.join()}
                  onChange={() => app.setToolColor(tool, c.value)}
                />
                <span className="pdfo-swatch" style={{ background: cssColor(c.value) }} />
                <span className="visually-hidden">{c.label}</span>
              </label>
            ))}
          </fieldset>
        </>
      )}
      {toolById(tool).hasWidth && (
        <select
          aria-label="Line width"
          value={app.lineWidth}
          onChange={(e) => app.setLineWidth(Number(e.target.value))}
        >
          {WIDTHS.map((w) => (
            <option key={w.value} value={w.value}>
              {w.label}
            </option>
          ))}
        </select>
      )}
    </>
  );
}

function PictureTool({ ws }: TrayProps) {
  return (
    <TextTool
      disabled={ws.view.locked}
      onClick={ws.choosePicture}
      title="Add a picture, such as a logo or a photo (you can also drop one on the page)"
    >
      Image
    </TextTool>
  );
}

function AnnotateTray({ ws }: TrayProps) {
  return (
    <>
      <IconTool
        icon="select"
        label="Select, move or delete annotations"
        disabled={ws.view.locked}
        aria-pressed={ws.view.mode.kind === "select"}
        onClick={ws.annotations.pickSelect}
      />
      <Divider />
      <DrawTools ws={ws} job="annotate" />
      <ToolOptions ws={ws} job="annotate" />
    </>
  );
}

function SignTray({ ws }: TrayProps) {
  const { stamps, dialogs } = ws;
  const disabled = ws.view.locked;
  return (
    <>
      <TextTool
        disabled={disabled}
        onClick={() => stamps.openSign("signature")}
        title="Draw, type or upload your signature, or sign with a digital ID"
      >
        Sign
      </TextTool>
      <TextTool
        disabled={disabled}
        onClick={() => stamps.openSign("initials")}
        title="Add your initials"
      >
        Initials
      </TextTool>
      <TextTool disabled={disabled} onClick={stamps.placeDate} title="Add today's date">
        Date
      </TextTool>
      <TextTool
        disabled={disabled}
        onClick={() => dialogs.open({ kind: "stamp" })}
        title="Add a stamp such as Approved or Draft"
      >
        Stamp
      </TextTool>
      <PictureTool ws={ws} />
    </>
  );
}

function FillTray({ ws }: TrayProps) {
  const { view, forms, dialogs } = ws;
  const { mode, locked } = view;
  const picked = mode.kind === "form" ? mode.tool : null;
  const fields = view.doc?.info.form.fields ?? 0;
  return (
    <>
      {FORM_TOOLS.map((kind) => (
        <TextTool
          key={kind}
          disabled={locked}
          aria-pressed={picked === kind}
          // "Date field", so it isn't taken for the Sign job's Date (today's date).
          aria-label={kind === "date" ? "Date field" : undefined}
          title={`Add ${articled(FIELD_KIND_NAMES[kind].toLowerCase())}`}
          onClick={() => forms.pickFormTool(kind)}
        >
          {FIELD_KIND_NAMES[kind]}
        </TextTool>
      ))}
      <Divider />
      <TextTool
        // Still enabled while picked, so it can be put down after deleting the last field.
        disabled={locked || (fields === 0 && picked !== "edit")}
        aria-pressed={picked === "edit"}
        title="Change or delete a field"
        onClick={() => forms.pickFormTool("edit")}
      >
        Edit fields
      </TextTool>
      {fields > 0 && (
        <TextTool
          disabled={locked}
          onClick={() => dialogs.open({ kind: "flatten" })}
          title="Turn the form's fields into ordinary page content"
        >
          Flatten form
        </TextTool>
      )}
    </>
  );
}

function EditTray({ ws }: TrayProps) {
  const editing = ws.view.mode.kind === "text";
  return (
    <>
      <TextTool
        icon="editText"
        disabled={ws.view.locked}
        aria-pressed={editing}
        title="Change text in the document: a line, or a whole paragraph"
        onClick={ws.text.pickEditText}
      >
        Edit text
      </TextTool>
      {editing && (
        <IconTool
          icon="help"
          label="What can and can't be edited"
          onClick={() => ws.dialogs.open({ kind: "text-help" })}
        />
      )}
      <Divider />
      <DrawTools ws={ws} job="edit" labelled />
      <PictureTool ws={ws} />
      <ToolOptions ws={ws} job="edit" />
    </>
  );
}

function PagesTray({ ws }: TrayProps) {
  const { view, pages, dialogs, compress } = ws;
  const { locked, targets, selection } = view;
  const selected = selection.pages.length;
  const every = targets.length >= view.pageCount;
  return (
    <>
      <span className="page-target">
        {selected > 1 ? `${selected} pages selected` : `Page ${(targets[0] as number) + 1}`}
      </span>
      <IconTool
        icon="rotateLeft"
        label="Rotate left"
        disabled={locked}
        onClick={() => pages.rotate(-90)}
      />
      <IconTool
        icon="rotateRight"
        label="Rotate right"
        disabled={locked}
        onClick={() => pages.rotate(90)}
      />
      <TextTool
        disabled={locked || every}
        onClick={pages.remove}
        title="Delete (Delete key in the page list)"
      >
        Delete
      </TextTool>
      <TextTool disabled={locked} onClick={pages.extract} title="Save these pages as a new PDF">
        Extract
      </TextTool>
      <TextTool
        disabled={locked || every}
        onClick={() => dialogs.open({ kind: "move" })}
        title="Move these pages to another place in the document"
      >
        Move
      </TextTool>
      <Divider />
      <TextTool
        disabled={locked}
        onClick={pages.insertBlank}
        title="Insert a blank page after these pages"
      >
        Blank page
      </TextTool>
      <TextTool disabled={locked} onClick={pages.openInsert}>
        Insert PDF
      </TextTool>
      <TextTool disabled={locked} onClick={pages.openMerge} title="Add other PDFs to this one">
        Merge
      </TextTool>
      <TextTool
        disabled={locked}
        onClick={() => dialogs.open({ kind: "split" })}
        title="Split into separate PDFs"
      >
        Split
      </TextTool>
      <Divider />
      <TextTool disabled={locked} onClick={compress.open} title="Save a smaller copy of the file">
        Compress
      </TextTool>
    </>
  );
}

function ProtectTray({ ws }: TrayProps) {
  const { dialogs } = ws;
  const { doc, locked } = ws.view;
  const marks = doc?.info.redactionMarks ?? 0;
  const security = doc?.info.security;
  return (
    <>
      <DrawTools ws={ws} job="protect" labelled />
      {marks > 0 && (
        <TextTool
          className="redact-apply"
          disabled={locked}
          onClick={() => dialogs.open({ kind: "redact" })}
          title="Remove what's under the redaction marks for good"
        >
          Apply redactions ({marks})
        </TextTool>
      )}
      <Divider />
      <TextTool
        icon="lock"
        disabled={locked}
        onClick={() => dialogs.open({ kind: "password" })}
        title="Protect the file with a password, or limit what people can do with it"
      >
        {security?.encrypted || security?.pending === "protect" ? "Password (on)" : "Password"}
      </TextTool>
      <ToolOptions ws={ws} job="protect" />
    </>
  );
}

export const TRAYS: Record<Job, (props: TrayProps) => ReactNode> = {
  annotate: AnnotateTray,
  sign: SignTray,
  fill: FillTray,
  edit: EditTray,
  pages: PagesTray,
  protect: ProtectTray,
};
