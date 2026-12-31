// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What's drawn over a page: the stamp being placed, or the layer of the tool in use. The layers
// that hold something half done are keyed by the edit version, so after every edit they start
// afresh and nothing carries over to whatever page now has this index.

import { AnnotateLayer } from "../annotate/AnnotateLayer";
import { SelectLayer } from "../annotate/SelectLayer";
import type { ToolId } from "../annotate/tools";
import { toolById } from "../annotate/tools";
import { FieldDrawLayer, FieldEditLayer } from "../form/BuildLayers";
import { FormLayer } from "../form/FormLayer";
import { Placement } from "../sign/Placement";
import { TextEditLayer } from "../textedit/TextEditLayer";
import type { PendingStamp } from "./useDocumentView";
import { STAMP_NOUN } from "./useStamping";
import type { Workspace } from "./useWorkspace";

interface OverlayProps {
  ws: Workspace;
  /** The page's index. */
  index: number;
  /** CSS pixels per point. */
  scale: number;
  /** The page's size, in points. */
  size: { width: number; height: number };
}

function PlacementOverlay({
  ws,
  index,
  scale,
  size,
  stamp,
}: OverlayProps & { stamp: PendingStamp }) {
  if (stamp.page !== index) {
    return null;
  }
  return (
    <Placement
      rect={stamp.rect}
      page={size}
      scale={scale}
      imageUrl={stamp.image.dataUrl}
      noun={STAMP_NOUN[stamp.kind]}
      busy={ws.view.busy}
      onChange={(rect) => ws.view.setPending((p) => (p ? { ...p, rect } : p))}
      onApply={ws.stamps.apply}
      onCancel={ws.stamps.cancel}
    />
  );
}

function TextOverlay({ ws, index, scale }: OverlayProps) {
  const { session, view, text } = ws;
  const { textDraft, setTextDraft } = view;
  return (
    <TextEditLayer
      scale={scale}
      busy={view.busy}
      list={() => session.engine().listTextLines(index)}
      editing={textDraft?.page === index ? textDraft : null}
      onEditingChange={(draft) => setTextDraft(draft ? { ...draft, page: index } : null)}
      onEdit={(...edit) => text.editLine(index, ...edit)}
      onEditParagraph={(...edit) => text.editParagraph(index, ...edit)}
      onExplain={(reason) => session.say(reason ?? "This text can't be edited.")}
    />
  );
}

function SelectOverlay({ ws, index, scale, size }: OverlayProps) {
  const { session, view, annotations } = ws;
  const { selectedAnnot, setSelectedAnnot } = view;
  return (
    <SelectLayer
      pageIndex={index}
      page={size}
      scale={scale}
      busy={view.busy}
      blocked={view.drafting && view.draftPage !== index}
      selectedId={selectedAnnot?.page === index ? selectedAnnot.annotation.id : null}
      list={() => session.engine().listAnnotations(index)}
      onSelect={(annotation) => annotations.select(index, annotation)}
      onRefresh={(annotation) => setSelectedAnnot({ page: index, annotation })}
      onEdit={(annotation, change) => annotations.edit(index, annotation, change)}
      onDelete={(annotation) => annotations.remove(index, annotation)}
      onDetails={(annotation) => {
        setSelectedAnnot({ page: index, annotation });
        ws.setDetails(true);
      }}
      onDraftChange={view.setDraftPage}
    />
  );
}

function DrawOverlay({ ws, index, scale, size, tool }: OverlayProps & { tool: ToolId }) {
  const { app, session, view } = ws;
  const picked = toolById(tool);
  return (
    <AnnotateLayer
      pageIndex={index}
      page={size}
      scale={scale}
      tool={picked}
      color={app.toolColors[tool] ?? picked.defaultColor}
      width={app.lineWidth}
      busy={view.busy}
      selectText={(from, to) => session.engine().selectText(index, from, to)}
      onCommit={ws.annotations.add}
      onDraftChange={view.setDraftPage}
      blocked={view.drafting && view.draftPage !== index}
      centre={() => {
        const at = view.viewer.current?.visibleCentre(index);
        return at ? [at.x, at.y] : null;
      }}
    />
  );
}

/** No tool: the page's form fields, to fill in. */
function FillOverlay({ ws, index, scale }: OverlayProps) {
  const { session, view, forms } = ws;
  return (
    <FormLayer
      pageIndex={index}
      scale={scale}
      busy={view.busy || view.drafting}
      list={() => session.engine().listFields(index)}
      onSet={(field, value) => forms.setValue(index, field, value)}
      onDraft={(field, value) => forms.setDraft(index, field, value)}
      focusId={forms.focusedField}
      onFocusField={forms.setFocusedField}
    />
  );
}

export function PageOverlay(props: OverlayProps) {
  const { ws, index, scale, size } = props;
  const { session, view, forms } = ws;
  const { mode, pending, busy, doc } = view;
  const fresh = `${view.state.editVersion}:${index}`;
  if (pending) {
    return <PlacementOverlay {...props} stamp={pending} />;
  }
  switch (mode.kind) {
    case "text":
      return <TextOverlay key={fresh} {...props} />;
    case "select":
      return <SelectOverlay key={fresh} {...props} />;
    case "draw":
      return <DrawOverlay key={fresh} {...props} tool={mode.tool} />;
    case "form": {
      const { tool } = mode;
      if (tool === "edit") {
        return (
          <FieldEditLayer
            key={fresh}
            scale={scale}
            busy={busy}
            list={() => session.engine().listFields(index)}
            onPick={(field) => ws.dialogs.open({ kind: "edit-field", page: index, field })}
          />
        );
      }
      return (
        <FieldDrawLayer
          kind={tool}
          pageIndex={index}
          centre={() => view.viewer.current?.visibleCentre(index) ?? null}
          page={size}
          scale={scale}
          busy={busy}
          onDraw={(rect) => forms.openAdd(tool, index, rect)}
        />
      );
    }
    default:
      return doc?.info.form.fields ? <FillOverlay key={fresh} {...props} /> : null;
  }
}
