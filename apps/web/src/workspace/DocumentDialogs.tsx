// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The dialog open over a document (dialogs.ts says which). Loaded when the first one opens
// (OpenDialog.tsx), as none is needed to show a page.

import type { ReactNode } from "react";
import { RedactDialog } from "../annotate/RedactDialog";
import { CreateDialog } from "../create/CreateDialog";
import { ExportDialog } from "../export/ExportDialog";
import { FieldDialog } from "../form/FieldDialog";
import { FlattenDialog } from "../form/FlattenDialog";
import type { OpenDocument } from "../session/documentSession";
import { messageOf } from "../session/messages";
import { SignDialog } from "../sign/SignDialog";
import { SignaturesDialog } from "../signatures/SignaturesPanel";
import { TextEditConfirm, TextEditHelp } from "../textedit/TextEditDialogs";
import { InsertPdfDialog, MovePagesDialog, PropertiesDialog, SplitDialog } from "../ui/Dialogs";
import { formatRanges } from "../ui/format";
import { dialogCode, LazyDialog } from "../ui/LazyDialog";
import type { Dialog, DialogKind, DialogOf } from "./dialogs";
import type { Workspace } from "./useWorkspace";
import "../styles/document-dialogs.css";

// Opened rarely, and not small.
const COMPRESS_DIALOG = dialogCode(() =>
  import("../compress/CompressDialog").then((m) => m.CompressDialog),
);
const SECURITY_DIALOG = dialogCode(() =>
  import("../security/SecurityDialog").then((m) => m.SecurityDialog),
);
const PRINT_DIALOG = dialogCode(() => import("../print/PrintDialog").then((m) => m.PrintDialog));
const STAMP_DIALOG = dialogCode(() => import("../sign/StampDialog").then((m) => m.StampDialog));

interface DialogProps<K extends DialogKind> {
  ws: Workspace;
  doc: OpenDocument;
  dialog: DialogOf<K>;
}
type Dialogs = { [K in DialogKind]?: (props: DialogProps<K>) => ReactNode };

/** What closes the dialog, and what to do when its code couldn't be loaded. */
function endings(ws: Workspace, kind: DialogKind, name = "") {
  return {
    close: () => ws.dialogs.close(kind),
    failed: (err: unknown) => {
      ws.dialogs.close(kind);
      ws.session.alert(
        `Could not open ${name}: ${messageOf(err)}. Check your connection and try again. ` +
          "Your document is unchanged.",
      );
    },
  };
}

/** The dialogs about an open document. */
const DOCUMENT_DIALOGS: Dialogs = {
  compress: ({ ws, doc, dialog }) => (
    <LazyDialog
      code={COMPRESS_DIALOG}
      onFailed={endings(ws, "compress", "Compress").failed}
      props={{
        sizeNow: doc.fileSize,
        edited: ws.view.state.dirty,
        breakdown: dialog.breakdown,
        outcome: dialog.outcome,
        error: dialog.error,
        busy: ws.view.busy,
        searching: dialog.searching ?? false,
        onCompress: ws.compress.run,
        onStop: ws.compress.stop,
        onSave: ws.compress.save,
        onClose: ws.compress.close,
      }}
    />
  ),
  export: ({ ws, doc, dialog }) => (
    <ExportDialog
      fileName={doc.fileName}
      pageCount={doc.info.pageCount}
      current={ws.view.page}
      selected={ws.view.selection.pages}
      progress={dialog.progress}
      error={dialog.error}
      onExport={ws.exports.exportPages}
      onExportWord={ws.exports.exportWord}
      onStop={ws.exports.stop}
      onClose={endings(ws, "export").close}
    />
  ),
  print: ({ ws, doc, dialog }) => (
    <LazyDialog
      code={PRINT_DIALOG}
      onFailed={endings(ws, "print", "Print").failed}
      props={{
        pageCount: doc.info.pageCount,
        current: ws.view.page,
        selected: ws.view.selection.pages,
        printing: doc.info.security.printing,
        progress: dialog.progress,
        error: dialog.error,
        onPrint: ws.printing.print,
        onStop: ws.printing.stop,
        onUnlock: () => ws.dialogs.open({ kind: "password" }),
        onClose: endings(ws, "print").close,
      }}
    />
  ),
  password: ({ ws, doc, dialog }) => (
    <LazyDialog
      code={SECURITY_DIALOG}
      onFailed={endings(ws, "password", "Password").failed}
      props={{
        security: doc.info.security,
        error: dialog.error,
        busy: ws.view.busy,
        onProtect: ws.protect.setPassword,
        onRemove: ws.protect.removePassword,
        onUnlock: ws.protect.unlock,
        onCancel: endings(ws, "password").close,
      }}
    />
  ),
  signatures: ({ ws }) => {
    const { signatures, history } = ws.view.state;
    return (
      signatures && (
        <SignaturesDialog
          state={signatures}
          // Changes since the file was opened or signed (signing starts a new history).
          edited={history.canUndo}
          onClose={endings(ws, "signatures").close}
        />
      )
    );
  },
  properties: ({ ws, doc }) => (
    <PropertiesDialog
      fileName={doc.fileName}
      fileSize={doc.fileSize}
      info={doc.info}
      onClose={endings(ws, "properties").close}
    />
  ),
  split: ({ ws }) => {
    const { pages } = ws.view.selection;
    return (
      <SplitDialog
        pageCount={ws.view.pageCount}
        initialRanges={pages.length ? formatRanges(pages) : ""}
        onSplit={ws.pages.split}
        onCancel={endings(ws, "split").close}
      />
    );
  },
  insert: ({ ws, dialog }) => (
    <InsertPdfDialog
      title={dialog.title}
      defaultPosition={dialog.defaultPosition}
      error={dialog.error}
      needsPasswords={dialog.needsPasswords}
      busy={ws.view.busy}
      onInsert={(files, position) => void ws.pages.insertPdfs(files, position)}
      onCancel={endings(ws, "insert").close}
    />
  ),
  move: ({ ws }) => {
    const { close } = endings(ws, "move");
    const { pageCount, targets } = ws.view;
    return (
      <MovePagesDialog
        pageCount={pageCount}
        pages={targets}
        onMove={(to) => {
          close();
          ws.pages.moveTo([...targets], to);
        }}
        onCancel={close}
      />
    );
  },
  redact: ({ ws, doc }) => (
    <RedactDialog
      marks={doc.info.redactionMarks}
      onApply={ws.protect.applyRedactions}
      onCancel={endings(ws, "redact").close}
    />
  ),
  flatten: ({ ws }) => (
    <FlattenDialog onFlatten={ws.forms.flatten} onCancel={endings(ws, "flatten").close} />
  ),
  stamp: ({ ws }) => (
    <LazyDialog
      code={STAMP_DIALOG}
      onFailed={endings(ws, "stamp", "Stamp").failed}
      props={{ onPlace: ws.stamps.placeTextStamp, onCancel: endings(ws, "stamp").close }}
    />
  ),
  sign: ({ ws, dialog }) => (
    <SignDialog
      // A fresh dialog for each kind, so a drawn signature isn't offered as initials.
      key={dialog.what}
      kind={dialog.what}
      onUse={(image) => ws.stamps.placeSignature(dialog.what, image)}
      onCancel={endings(ws, "sign").close}
      signatureFields={dialog.fields}
      onCertificate={ws.stamps.chooseCertificate}
    />
  ),
  "add-field": ({ ws, doc, dialog }) => (
    <FieldDialog
      // A fresh dialog for each box drawn.
      key={`add:${dialog.page}:${dialog.rect.join(",")}`}
      mode="add"
      kind={dialog.field}
      suggestedName={dialog.suggestedName}
      suggestedValue={`Choice${(doc.info.form.fields ?? 0) + 1}`}
      error={dialog.error}
      busy={ws.view.busy}
      onSubmit={ws.forms.addField}
      onCancel={endings(ws, "add-field").close}
    />
  ),
  "edit-field": ({ ws, dialog }) => (
    <FieldDialog
      key={`edit:${dialog.field.id}`}
      mode="edit"
      field={dialog.field}
      error={dialog.error}
      busy={ws.view.busy}
      onSubmit={ws.forms.changeField}
      onDelete={ws.forms.deleteField}
      onCancel={endings(ws, "edit-field").close}
    />
  ),
  "text-help": ({ ws }) => <TextEditHelp onClose={endings(ws, "text-help").close} />,
  "text-confirm": ({ dialog }) => (
    <TextEditConfirm
      warnings={dialog.warnings}
      title={dialog.title}
      applyLabel={dialog.applyLabel}
      switchLabel={dialog.switchLabel}
      onApply={() => dialog.answer(true)}
      onSwitch={() => dialog.answer("switch")}
      onCancel={() => dialog.answer(false)}
    />
  ),
};

export function DocumentDialogs({ ws, dialog }: { ws: Workspace; dialog: Dialog }) {
  const { doc, busy } = ws.view;
  if (dialog.kind === "create") {
    return (
      <CreateDialog
        busy={busy}
        error={dialog.error}
        onCreate={(spec, name) => void ws.create(spec, name)}
        onCancel={endings(ws, "create").close}
      />
    );
  }
  if (!doc) {
    return null;
  }
  // The table pairs each kind with the component for it, which TypeScript can't follow here.
  const Shown = DOCUMENT_DIALOGS[dialog.kind] as
    | ((props: { ws: Workspace; doc: OpenDocument; dialog: Dialog }) => ReactNode)
    | undefined;
  return Shown ? <Shown ws={ws} doc={doc} dialog={dialog} /> : null;
}
