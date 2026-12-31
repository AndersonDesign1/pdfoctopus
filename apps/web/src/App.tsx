// SPDX-License-Identifier: AGPL-3.0-or-later

import type {
  AnnotationChange,
  AnnotationInfo,
  AnnotationSpec,
  CreateSpec,
  DocumentInfo,
  EditResult,
  ExportedPage,
  ExportOptions,
  FieldChanges,
  FormField,
  FormInfo,
  HistoryState,
  LoadProgress,
  NewFieldKind,
  ParagraphInfo,
  PasswordSpec,
  PatternKind,
  RgbColor,
  RotationDelta,
  SearchHit,
  SignatureFieldInfo,
  SizeBreakdown,
  StampKind,
  TextLineInfo,
} from "@pdfoctopus/core";
import {
  assembleExport,
  CompressCancelled,
  crc32,
  describePages,
  EDIT_REFUSED_PREFIX,
  EngineCrashedError,
  EngineLoadError,
  EXPORT_TYPES,
  exportFileName,
  filePerPage,
  IncrementalSaveError,
  isFatalEngineError,
  PATTERNS,
  PasswordRequiredError,
  PdfWorkerClient,
  ZIP_TYPE,
} from "@pdfoctopus/core";
import { Footer } from "@pdfoctopus/ui";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { CSSProperties } from "react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { AnnotateLayer } from "./annotate/AnnotateLayer";
import { arrowDelta, moveBox, sameBox } from "./annotate/edit";
import { RedactDialog } from "./annotate/RedactDialog";
import { SelectLayer } from "./annotate/SelectLayer";
import type { ToolId } from "./annotate/tools";
import { cssColor, hasColor, PALETTE, toolById, WIDTHS } from "./annotate/tools";
import { askUser } from "./askUser";
import { warnBeforeClosing } from "./closeWarning";
import type { CompressOutcome, CompressRequest } from "./compress/CompressDialog";
import { formatSize } from "./compress/formatSize";
import type { ConsentRequest } from "./convertServer/ConsentDialog";
import { ConsentDialog } from "./convertServer/ConsentDialog";
import { CreateDialog } from "./create/CreateDialog";
import type { UpdateState } from "./desktopUpdate";
import {
  savedUpdateChecks,
  tauriUpdater,
  UpdateController,
  updateAnnouncement,
  updateMessage,
  whyNotNow,
} from "./desktopUpdate";
import type { ExportProgress } from "./export/ExportDialog";
import { ExportDialog } from "./export/ExportDialog";
import type { WordFormat } from "./export/word";
import { skippedPicturesNote, WORD_KINDS, wordFileName } from "./export/word";
import { FieldDrawLayer, FieldEditLayer } from "./form/BuildLayers";
import type { FieldProperties } from "./form/FieldDialog";
import { FIELD_KIND_NAMES, FieldDialog } from "./form/FieldDialog";
import { FlattenDialog } from "./form/FlattenDialog";
import { FormLayer } from "./form/FormLayer";
import { ConvertingDialog } from "./office/ConvertingDialog";
import type { OfficeApp, OfficeAvailability, OfficeConversion } from "./office/convert";
import {
  acceptList,
  canConvertOffice,
  conversionError,
  converterName,
  convertingMessage,
  describeOfficeFile,
  dropHint,
  NO_OFFICE,
  officeAppFor,
  officeAvailability,
  pdfNameFor,
  routeFile,
  SERVER_OFFICE,
  startOfficeConversion,
} from "./office/convert";
import { engineLoadMessage, isOffline, loadSigning } from "./offline";
import { ReleaseNotes } from "./ReleaseNotes";
import { MAX_SNAPSHOT_BYTES } from "./recovery/limits";
import { RecoveryNotice } from "./recovery/RecoveryNotice";
import type { RecoveryController } from "./recovery/recoveryController";
import { createRecoveryController, snapshotBlocker } from "./recovery/recoveryController";
import type { RecoveryRecord, RecoveryStore } from "./recovery/recoveryStore";
import { holdTabLock, tabId } from "./recovery/recoveryTab";
import {
  noPatternMatchesMessage,
  patternMarkedMessage,
  redactionAppliedMessage,
} from "./redactionMessages";
import type { SaveTarget } from "./saveFile";
import {
  chooseDestination,
  chooseFolder,
  derivedName,
  writeFiles,
  writeToDestination,
} from "./saveFile";
import { onUpdateReady, registerServiceWorker, reloadToUpdate } from "./serviceWorker";
import type { CertificateChoice } from "./sign/CertificatePanel";
import { signatureBoxLines, signingTimeText } from "./sign/certificate";
import type { PageRect } from "./sign/ink";
import { clampRect, formatToday, initialRect, placementKey } from "./sign/ink";
import { Placement } from "./sign/Placement";
import { SignDialog } from "./sign/SignDialog";
import type { StampImage } from "./sign/stampImage";
import { certificateToStamp, dateToStamp, pictureToImage } from "./sign/stampImage";
import { desktopTransport, serverName } from "./sign/timestamp";
import type { SignaturesState } from "./signatures/SignaturesPanel";
import { SignatureBanner, SignaturesDialog } from "./signatures/SignaturesPanel";
import { TextEditConfirm, TextEditHelp } from "./textedit/TextEditDialogs";
import type { TextDraft } from "./textedit/TextEditLayer";
import { isChanged, TextEditLayer, UNAPPLIED_TEXT } from "./textedit/TextEditLayer";
import type { LineParagraph } from "./textedit/warnings";
import { editWarnings, paragraphWarnings, runsPastMargin } from "./textedit/warnings";
import type { Command } from "./ui/Commands";
import { Commands } from "./ui/Commands";
import { Details } from "./ui/Details";
import type { ChosenPdf, InsertPosition } from "./ui/Dialogs";
import {
  InsertPdfDialog,
  MovePagesDialog,
  PasswordDialog,
  PropertiesDialog,
  SplitDialog,
} from "./ui/Dialogs";
import { useDarkPages } from "./ui/darkPages";
import { formatRanges } from "./ui/format";
import type { IconName } from "./ui/icons";
import { Icon, Octopus } from "./ui/icons";
import { LazyBoundary } from "./ui/LazyBoundary";
import { useStuck } from "./ui/stuck";
import { tabKey } from "./ui/Tabs";
import { Tips } from "./ui/Tips";
import { Toast } from "./ui/Toast";
import type { Theme } from "./ui/theme";
import { THEMES, useTheme } from "./ui/theme";
import { tourSeen } from "./ui/tourSeen";
import { percentToScale, scaleToPercent, stepZoom } from "./viewer/layout";
import { PageRenderer } from "./viewer/renderer";
import type { Selection } from "./viewer/selection";
import {
  clampSelection,
  clickSelection,
  EMPTY_SELECTION,
  moveTarget,
  selectAll,
  selectRun,
  targetPages,
} from "./viewer/selection";
import { Thumbnails } from "./viewer/Thumbnails";
import type { ViewerHandle, Zoom } from "./viewer/Viewer";
import { Viewer } from "./viewer/Viewer";

interface OpenDocument {
  /** Changes for every opened file, so per-document state resets. */
  id: number;
  fileName: string;
  fileSize: number;
  info: DocumentInfo;
  renderer: PageRenderer;
  /** Where the file was last saved, so "Save" can write there again without asking. */
  saveTarget?: SaveTarget;
  /** Names this document's crash-recovery snapshot (see recovery/recoveryStore.ts). */
  recoveryKey?: string;
}

/** Open dialogs for the page tools. */
type PageDialog =
  | { kind: "split" }
  | {
      kind: "insert";
      title: string;
      defaultPosition: InsertPosition;
      error?: string;
      needsPasswords?: boolean;
    };

/** A signature, initials or date being positioned on a page, before it's applied. */
interface PendingStamp {
  kind: StampKind | "stamp" | "certificate";
  /** The picture shown while placing it (and, except for text stamps, what's added). */
  image: StampImage;
  page: number;
  rect: PageRect;
  /** What the stamp says, when it's text (the date). */
  text?: string;
  /** For a text stamp: what it says, drawn by the engine as vector graphics. */
  textStamp?: { text: string; detail: string; color: RgbColor };
  /** For a digital signature: the digital ID to sign with, and the reason and location. */
  certificate?: CertificateChoice;
}

/** The first-run tour, with its styles, loaded only when it opens. */
const Tour = lazy(() => import("./ui/Tour").then((m) => ({ default: m.Tour })));
const StuckHelp = lazy(() => import("./ui/StuckHelp").then((m) => ({ default: m.StuckHelp })));
// Compress is opened rarely, and its dialog (size breakdown, target size) isn't small.
const loadCompressDialog = () =>
  import("./compress/CompressDialog").then((m) => ({ default: m.CompressDialog }));
// A lazy component remembers a failed load for good; after one, a fresh one lets Compress retry.
let CompressDialog = lazy(loadCompressDialog);
// Passwords and permissions are set rarely too; their dialog loads when it's first opened.
const loadSecurityDialog = () =>
  import("./security/SecurityDialog").then((m) => ({ default: m.SecurityDialog }));
let SecurityDialog = lazy(loadSecurityDialog);
// So is the choice of stamps.
const loadStampDialog = () =>
  import("./sign/StampDialog").then((m) => ({ default: m.StampDialog }));
let StampDialog = lazy(loadStampDialog);
/** Shortcuts read ⌘K on a Mac and Ctrl K elsewhere. */
const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

const STAMP_NOUN: Record<PendingStamp["kind"], string> = {
  certificate: "digital signature",
  signature: "signature",
  initials: "initials",
  date: "date",
  stamp: "stamp",
  image: "image",
};

const NO_HISTORY: HistoryState = {
  canUndo: false,
  canRedo: false,
  undoLabel: null,
  redoLabel: null,
};

type EngineState =
  | { status: "loading"; progress: LoadProgress | null }
  | { status: "ready" }
  | { status: "failed"; message: string };

interface PasswordPrompt {
  fileName: string;
  fileSize: number;
  /** The unlocked document, null if the user cancelled, or "failed" if unlocking errored. */
  resolve(info: DocumentInfo | null | "failed"): void;
}

const MB = 1024 * 1024;
const ZOOM_PRESETS = [50, 75, 100, 125, 150, 200, 300, 400];
const THEME_ICON: Record<Theme, IconName> = { system: "system", light: "sun", dark: "moon" };
const THEME_LABEL: Record<Theme, string> = {
  system: "Auto theme",
  light: "Light theme",
  dark: "Dark theme",
};

function formatProgress(progress: LoadProgress | null): string {
  if (!progress) {
    return "Loading the PDF engine…";
  }
  const loaded = (progress.loaded / MB).toFixed(1);
  if (progress.total === null) {
    return `Loading the PDF engine… ${loaded} MB`;
  }
  return `Loading the PDF engine… ${loaded} of ${(progress.total / MB).toFixed(1)} MB`;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Whether a file looks like a picture to place: by its type, or by its name when the browser
 * doesn't know the type. pictureToImage checks what's really inside.
 */
function isPictureFile(file: File): boolean {
  return file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name);
}

function isPdfFile(file: File): boolean {
  return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}

/** True when a key press is meant for a text field rather than the app. */
function typingInField(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

/** "a rectangle", "an ellipse". */
function articled(noun: string): string {
  return `${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`;
}

/**
 * A field label worth quoting back: words ("Last Name"), not a name only software reads
 * ("f1_01[0]"), which is all some forms have.
 */
const READABLE_LABEL = /^\p{L}[\p{L}\p{N} '’.,:?()/-]{0,60}$/u;

/** The kinds of field the Form row adds, in order. */
const FORM_TOOLS: readonly NewFieldKind[] = [
  "text",
  "checkbox",
  "radio",
  "combobox",
  "date",
  "signature",
];

/** What to say about a form when its file is opened, if anything. */
/** The jobs in the dock: each shows its own tools. */
type Job = "annotate" | "sign" | "fill" | "edit" | "pages" | "protect";
const JOBS: readonly (readonly [Job, string, string])[] = [
  ["annotate", "Annotate", "Annotate tools"],
  ["sign", "Sign", "Sign tools"],
  ["fill", "Fill", "Form tools"],
  ["edit", "Edit", "Edit tools"],
  ["pages", "Pages", "Page tools"],
  ["protect", "Protect", "Protect tools"],
];
/** Which annotation tools each job's tray holds. */
const JOB_TOOLS: Partial<Record<Job, readonly ToolId[]>> = {
  annotate: [
    "highlight",
    "underline",
    "strikeout",
    "ink",
    "rectangle",
    "ellipse",
    "line",
    "arrow",
    "note",
  ],
  edit: ["text", "whiteout"],
  protect: ["redact"],
};
/** The start screen's jobs: the chip's name, the icon, and what the job is for (its hover tip). */
const START_JOBS: readonly (readonly [Job, IconName, string, string])[] = [
  ["sign", "sign", "Sign", "Draw or type your signature and place it."],
  ["fill", "form", "Fill", "Type into fields, tick boxes, pick dates."],
  ["annotate", "highlight", "Mark up", "Highlight, draw and leave notes."],
  ["edit", "editText", "Edit text", "Change words already on the page."],
  ["pages", "pages", "Pages", "Combine, reorder, rotate or split."],
  ["protect", "lock", "Protect", "Black out text for good, or add a password."],
];
/** What each dock job is for, shown in its hover tip. */
const JOB_TIPS: Record<Job, string> = Object.fromEntries(
  START_JOBS.map(([id, , , line]) => [id, line]),
) as Record<Job, string>;

function formNotice(form: FormInfo): string {
  if (form.xfa === "dynamic") {
    return (
      "This PDF's form is an XFA form, which PDFoctopus can't fill in. " +
      "Its pages may show only a message asking for Adobe Reader."
    );
  }
  if (form.fields === 0) {
    return "";
  }
  return "This PDF has a form: click a field to fill it in.";
}

/** The most an export collects before saving, in bytes. */
const MAX_EXPORT_BYTES = 1_500_000_000;

function countPages(n: number): string {
  return `${n} page${n === 1 ? "" : "s"}`;
}

let nextDocId = 1;

/** What the Details panel shows of an annotation after `change`, until the page is read again. */
function shownChange(change: AnnotationChange): Partial<AnnotationInfo> {
  const shown: Partial<AnnotationInfo> = {};
  if (change.opacity !== undefined) {
    shown.opacity = change.opacity;
  }
  if (change.color) {
    shown.color = change.color;
  }
  // Trimmed, as the engine saves them.
  if (change.text !== undefined) {
    shown.text = change.text.trim();
  }
  if (change.comment !== undefined) {
    shown.comment = change.comment.trim();
  }
  return shown;
}

export function App() {
  const client = useRef<PdfWorkerClient | null>(null);
  const viewer = useRef<ViewerHandle>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  /** The hidden file picker for a picture to put on the page. */
  const imageInput = useRef<HTMLInputElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);

  const [engine, setEngine] = useState<EngineState>({ status: "loading", progress: null });
  // Whether the device is offline, kept up to date: a load that failed for that reason is
  // explained as such, even when the browser notices the connection is gone a moment later.
  const [offline, setOffline] = useState(isOffline);
  useEffect(() => {
    const update = () => setOffline(isOffline());
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  const [doc, setDoc] = useState<OpenDocument>();
  /** The latest document, for code that runs after an await. */
  const docRef = useRef(doc);
  docRef.current = doc;
  const [selection, setSelection] = useState<Selection>(EMPTY_SELECTION);
  const [history, setHistory] = useState<HistoryState>(NO_HISTORY);
  /** True when there are edits that haven't been saved. */
  const [dirty, setDirty] = useState(false);
  // ---- Crash recovery: a local copy of unsaved work (recovery/). ----
  /** The place snapshots are kept, opened on first use; null where there isn't one. */
  const recoveryStore = useRef<Promise<RecoveryStore | null> | null>(null);
  const getRecoveryStore = useCallback(() => {
    // Loaded here, on first use, rather than with the app: it isn't needed to show a page.
    recoveryStore.current ??= import("./recovery/recoveryOpen")
      .then((open) => open.openRecoveryStore())
      .catch(() => null);
    return recoveryStore.current;
  }, []);
  const [recoverable, setRecoverable] = useState<RecoveryRecord[]>([]);
  /** True once the first look for kept snapshots has finished (for the tests to wait on). */
  const [recoveryChecked, setRecoveryChecked] = useState(false);
  /** Re-read the kept snapshots that this tab should offer (those of tabs that are gone). */
  const refreshRecoverable = useCallback(async () => {
    try {
      const store = await getRecoveryStore();
      if (store) {
        setRecoverable(await store.offers());
      }
    } catch {
      // Nothing can be read: nothing to offer.
    }
    setRecoveryChecked(true);
  }, [getRecoveryStore]);

  useEffect(() => {
    holdTabLock();
    void refreshRecoverable();
  }, [refreshRecoverable]);

  /** The edits made to the open document since it was opened (for the snapshot's note). */
  const editCount = useRef(0);
  const tooLargeTold = useRef(new Set<string>());
  const recovery = useRef<RecoveryController | null>(null);
  /** Resolves once no task, save or open is running. */
  async function untilIdle() {
    while (workingRef.current) {
      await currentTask.current;
      if (workingRef.current) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }
  recovery.current ??= createRecoveryController({
    store: getRecoveryStore,
    owner: tabId,
    // A save while another task runs (applying redactions) would rewrite the file.
    whenIdle: () => untilIdle(),
    onTooLarge: (tracked) => {
      if (tooLargeTold.current.has(tracked.key)) {
        return;
      }
      tooLargeTold.current.add(tracked.key);
      setStatus(
        `${tracked.fileName} is too big to keep a recovery copy of (over ${MAX_SNAPSHOT_BYTES / 1024 / 1024} MiB), so unsaved changes would be lost if the app closes. Save often.`,
      );
    },
  });
  /** The latest `dirty`, for callbacks from older renders (a drop, the desktop startup file). */
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const [pageDialog, setPageDialog] = useState<PageDialog>();
  /** Which dialog for making a signature is open, if any. */
  const [signDialog, setSignDialog] = useState<"signature" | "initials">();
  /** The empty signature fields that can be signed (not read-only), looked up when Sign opens. */
  const [emptySignatureFields, setEmptySignatureFields] = useState<SignatureFieldInfo[] | null>(
    null,
  );
  /** True while the dialog for choosing a stamp ("APPROVED", …) is open. */
  const [stampDialog, setStampDialog] = useState(false);
  /** True while the "Apply redactions?" confirmation is open. */
  const [redactDialog, setRedactDialog] = useState(false);
  /** True while the "Flatten form?" confirmation is open. */
  const [flattenDialog, setFlattenDialog] = useState(false);
  /** The form field that has the focus, so it gets it back after a change redraws the page. */
  const [focusedField, setFocusedField] = useState<number | null>(null);
  /**
   * Text typed in a form field that isn't in the document yet: saving puts it in first, and its
   * page stays loaded (scrolling it away would otherwise lose the text).
   */
  const formDraft = useRef<{ page: number; field: FormField; value: string } | null>(null);
  const [formDraftPage, setFormDraftPage] = useState<number | null>(null);
  /** The task running now (see runTask), for saving to wait for. */
  const currentTask = useRef<Promise<void>>(Promise.resolve());
  /** A stamp being positioned. Page tools wait until it's applied or cancelled. */
  const [pending, setPending] = useState<PendingStamp>();
  /** The annotation tool picked, if any: dragging on a page then draws with it. */
  const [tool, setTool] = useState<ToolId>();
  /**
   * The form-building tool picked, if any: a kind of field (drag on a page to add one), or
   * "edit" (click a field to change it).
   */
  const [formTool, setFormTool] = useState<NewFieldKind | "edit">();
  /** The dialog for a field's properties: one being added (its box drawn), or one to change. */
  const [fieldDialog, setFieldDialog] = useState<
    | {
        mode: "add";
        kind: NewFieldKind;
        page: number;
        rect: [number, number, number, number];
        suggestedName: string;
        error?: string;
      }
    | { mode: "edit"; page: number; field: FormField; error?: string }
  >();
  /** The last radio group a button was added to, offered for the next one. */
  const lastRadioGroup = useRef<string | null>(null);
  /** The colour chosen for each tool (until then, the tool's own default). */
  const [toolColors, setToolColors] = useState<Partial<Record<ToolId, RgbColor>>>({});
  const [lineWidth, setLineWidth] = useState(2);
  /** True while the Select tool is picked: clicking an annotation then selects it. */
  const [selecting, setSelecting] = useState(false);
  /** True while the Edit text tool is picked: clicking a line of text then edits it. */
  const [editingText, setEditingText] = useState(false);
  /**
   * The line being edited and the text typed so far, with its page, which stays loaded until
   * the edit is applied or cancelled (scrolling it away would otherwise lose the text).
   */
  const [textDraft, setTextDraft] = useState<(TextDraft & { page: number }) | null>(null);
  /** Text on the page was changed but not applied yet, so it isn't in the document. */
  const textUnapplied = textDraft !== null && isChanged(textDraft);
  const textUnappliedRef = useRef(textUnapplied);
  textUnappliedRef.current = textUnapplied;
  /** True while "Editing text" (what can and can't be edited) is open. */
  const [textHelp, setTextHelp] = useState(false);
  /** Warnings before a line of text is changed, waiting for the user's answer. */
  const [textConfirm, setTextConfirm] = useState<{
    warnings: string[];
    title?: string;
    applyLabel?: string;
    /** A button for the other way to make the change (the whole paragraph), if there is one. */
    switchLabel?: string;
    answer(apply: boolean | "switch"): void;
  } | null>(null);
  /** Whether the user has been told, for this file, that editing text shows on its signatures. */
  const signedWarned = useRef(false);
  /** The selected annotation and its page, if any. */
  const [selectedAnnot, setSelectedAnnot] = useState<{
    page: number;
    annotation: AnnotationInfo;
  } | null>(null);
  /**
   * The page where a note or text box is being typed, if any. Other edits (and drawing on other
   * pages, and saving) wait for it, and its page stays loaded even when scrolled away.
   */
  const [draftPage, setDraftPage] = useState<number | null>(null);
  const drafting = draftPage !== null;
  /** Bumped on every edit, so the drawing layers start afresh on the edited pages. */
  const [editVersion, setEditVersion] = useState(0);
  /** A page to scroll to once the viewer has the edited document. */
  const pendingScroll = useRef<number | null>(null);
  const [busy, setBusy] = useState(false);
  /** True while a file is being opened or saved; one operation at a time. */
  const workingRef = useRef(false);
  /** The message at the side (ui/Toast.tsx): what just happened, or an error. */
  const [statusMessage, setStatusMessage] = useState({ text: "", alert: false });
  const setStatus = useCallback((text: string) => setStatusMessage({ text, alert: false }), []);
  const setAlert = useCallback((text: string) => setStatusMessage({ text, alert: true }), []);
  /** Said to screen readers only: the page shown, or how many pages are selected. */
  const [announcement, setAnnouncement] = useState("");
  /** The dialog for moving pages to a position, if open. */
  const [moveDialog, setMoveDialog] = useState(false);
  const [passwordPrompt, setPasswordPrompt] = useState<PasswordPrompt>();
  const [showProperties, setShowProperties] = useState(false);
  /** The open file's signatures, once looked for; undefined when it has none. */
  const [signatures, setSignatures] = useState<SignaturesState>();
  const [showSignatures, setShowSignatures] = useState(false);
  /** Bumped when the document is replaced, so a late signature check is ignored. */
  const signaturesGeneration = useRef(0);
  /** The password and permissions dialog, if open, with the last error from applying it. */
  const [passwordDialog, setPasswordDialog] = useState<{ error?: string }>();
  /** The compress dialog, if open: the last compressed copy made, or an error. */
  const [compressDialog, setCompressDialog] = useState<{
    breakdown?: SizeBreakdown;
    outcome?: CompressOutcome;
    error?: string;
  }>();
  /** The New PDF dialog, if open, with the last error from making one. */
  const [createDialog, setCreateDialog] = useState<{ error?: string }>();
  /** The last compressed copy's bytes, kept out of state (they can be large). */
  const compressedBytes = useRef<Uint8Array | null>(null);
  /** Stops a search for a target size after the compression in progress. */
  const compressAbort = useRef<AbortController | null>(null);
  /** Whether a target-size search is running (the Stop button is only for that). */
  const [compressSearching, setCompressSearching] = useState(false);
  /** The export dialog, if open: how far an export has got, or the last error. */
  const [exportDialog, setExportDialog] = useState<{
    progress?: ExportProgress;
    error?: string;
  }>();
  /** Set by Stop: the export in progress (Word included) stops before its next page. */
  const exportStop = useRef(false);
  const [sidebar, setSidebar] = useState(true);
  /** The job picked in the dock: only its tools show. */
  const [job, setJob] = useState<Job>("annotate");
  /** The job a start screen card asked for, used once its file opens. */
  const startJob = useRef<Job | undefined>(undefined);
  /** Open the file picker; a start card passes the job the file should open in. */
  const chooseFile = (job?: Job) => {
    startJob.current = job;
    fileInput.current?.click();
  };
  // Closing the file picker without a file forgets the start card's job.
  useEffect(() => {
    const input = fileInput.current;
    const forget = () => {
      startJob.current = undefined;
    };
    input?.addEventListener("cancel", forget);
    return () => input?.removeEventListener("cancel", forget);
  }, []);
  /** Leave room under the last page for the dock, however many rows it wraps to. */
  const dockRef = useCallback((el: HTMLDivElement | null) => {
    if (!el || typeof ResizeObserver === "undefined") {
      return;
    }
    const main = el.parentElement;
    const observer = new ResizeObserver(() =>
      main?.style.setProperty("--dock-room", `${Math.ceil(el.offsetHeight) + 32}px`),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const [fileMenu, setFileMenu] = useState(false);
  /** Whether the find box is out (the view pill's search button, or Ctrl+F). */
  const [findOpen, setFindOpen] = useState(false);
  const fileMenuRef = useRef<HTMLDivElement>(null);
  /** The "Redact by pattern" menu next to the search box. */
  const [patternMenu, setPatternMenu] = useState(false);
  const patternMenuRef = useRef<HTMLDivElement>(null);
  const [touring, setTouring] = useState(false);
  /** The Details panel, for the selected annotation. */
  const [details, setDetails] = useState(false);
  /** "Find an action" (Ctrl+K). */
  const [commandsOpen, setCommandsOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  // Desktop app: which Office apps can convert Word, Excel and PowerPoint files on this PC.
  const [officeApps, setOfficeApps] = useState<OfficeAvailability>(NO_OFFICE);
  useEffect(() => {
    let current = true;
    void officeAvailability().then((apps) => current && setOfficeApps(apps));
    return () => {
      current = false;
    };
  }, []);
  // The browser converts every Office type on the conversion server, after asking.
  const openable = isTauri() ? officeApps : SERVER_OFFICE;
  /** The Office file being converted, while Office (or the conversion server) works on it. */
  const [converting, setConverting] = useState<{
    fileName: string;
    app: OfficeApp;
    server: boolean;
  }>();
  /** Web app: asking whether a file may be sent to the conversion server. */
  const [consent, setConsent] = useState<{
    request: ConsentRequest;
    resolve(yes: boolean): void;
  }>();
  /**
   * Whether the consent dialog is open. A ref as well as the state, so a callback holding an
   * older render (a drop, the desktop startup file) sees it too: nothing new is opened while
   * the user is being asked about a file.
   */
  const consentOpen = useRef(false);
  /** Asks, in the consent dialog, whether the file may be sent. Nothing is sent on "no". */
  function askConsent(request: ConsentRequest): Promise<boolean> {
    consentOpen.current = true;
    return new Promise((resolve) =>
      setConsent({
        request,
        resolve(yes) {
          consentOpen.current = false;
          setConsent(undefined);
          resolve(yes);
        },
      }),
    );
  }
  const officeConversion = useRef<OfficeConversion | null>(null);
  const [theme, setTheme] = useTheme();
  const [darkPages, setDarkPages] = useDarkPages();

  const [zoom, setZoom] = useState<Zoom>({ mode: "fit-width", scale: 1 });
  const [scale, setScale] = useState(1);
  const [page, setPage] = useState(0);
  /** The latest page, for work that finishes after a wait (reading a picture). */
  const pageRef = useRef(page);
  pageRef.current = page;
  const [pageInput, setPageInput] = useState("1");

  const [query, setQuery] = useState("");
  const [searched, setSearched] = useState<string | null>(null);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [currentHit, setCurrentHit] = useState(0);
  const [searching, setSearching] = useState(false);
  /** Bumped whenever a search is cleared or superseded, so late results are ignored. */
  const searchGeneration = useRef(0);

  /** Replace (or clear) the open document, freeing the old one's bitmaps. */
  const replaceDoc = useCallback((next: OpenDocument | undefined) => {
    setDoc((previous) => {
      previous?.renderer.dispose();
      return next;
    });
    searchGeneration.current++;
    setSearching(false);
    setQuery("");
    setHits([]);
    setSearched(null);
    setCurrentHit(0);
    setPage(0);
    setShowProperties(false);
    signaturesGeneration.current++;
    setSignatures(undefined);
    setShowSignatures(false);
    setPasswordDialog(undefined);
    setCompressDialog(undefined);
    compressedBytes.current = null;
    setExportDialog(undefined);
    exportStop.current = true;
    setSelection(EMPTY_SELECTION);
    setHistory(NO_HISTORY);
    setDirty(false);
    setPageDialog(undefined);
    setSignDialog(undefined);
    setStampDialog(false);
    setRedactDialog(false);
    setFlattenDialog(false);
    setMoveDialog(false);
    setFocusedField(null);
    setFormTool(undefined);
    setFieldDialog(undefined);
    lastRadioGroup.current = null;
    formDraft.current = null;
    setFormDraftPage(null);
    setPending(undefined);
    setTool(undefined);
    setSelecting(false);
    setSelectedAnnot(null);
    setEditingText(false);
    setTextDraft(null);
    setTextHelp(false);
    setTextConfirm(null);
    signedWarned.current = false;
  }, []);

  /** Start a fresh worker and begin loading MuPDF in the background. */
  const startEngine = useCallback(() => {
    client.current?.terminate();
    const pdf = new PdfWorkerClient({
      onLoadProgress: (progress) => {
        if (client.current === pdf) {
          setEngine({ status: "loading", progress });
        }
      },
      // The document lived in this worker. If it crashes, even between actions, stop
      // showing the document so nothing runs against an engine that no longer has it.
      // (A crash during an action is then also reported by that action, more specifically.)
      onFatalError: (err) => {
        if (client.current !== pdf) {
          return;
        }
        void recovery.current?.cancel();
        replaceDoc(undefined);
        // What was kept before the engine stopped is offered again.
        void refreshRecoverable();
        if (err instanceof EngineCrashedError) {
          setAlert("The PDF engine stopped unexpectedly. Please open the file again.");
        }
      },
    });
    client.current = pdf;
    setEngine({ status: "loading", progress: null });
    pdf.init().then(
      () => {
        if (client.current === pdf) {
          setEngine({ status: "ready" });
        }
        // Only once an engine has loaded, so caching the app doesn't compete with its
        // download. Not on a failure: a replacement engine may be about to download.
        registerServiceWorker();
      },
      (err) => client.current === pdf && setEngine({ status: "failed", message: messageOf(err) }),
    );
    return pdf;
  }, [replaceDoc, setAlert, refreshRecoverable]);

  useEffect(() => {
    startEngine();
    return () => client.current?.terminate();
  }, [startEngine]);

  /**
   * The current worker, replaced first if an earlier file crashed it. `forNewFile`: about to
   * open another file, so a worker that had trouble with a damaged file is replaced too (its
   * memory may be corrupted without anything having failed yet; see onEngineTrouble).
   */
  function getClient(forNewFile = false): PdfWorkerClient {
    const current = client.current;
    // A worker that has held a large file is replaced too, to give back its memory (MuPDF's
    // never shrinks).
    const replace = forNewFile && (current?.troubled || current?.bloated);
    if (current && !current.crashed && !replace) {
      return current;
    }
    return startEngine();
  }

  /** Turn an error into a message, and reset the view if the engine was lost. */
  function reportError(action: string, err: unknown) {
    if (err instanceof EngineCrashedError) {
      replaceDoc(undefined);
      setAlert(
        `The PDF engine stopped while trying to ${action}. The file may be damaged. ` +
          "The engine has been restarted, so you can try another file.",
      );
      startEngine();
    } else if (err instanceof EngineLoadError) {
      setAlert(engineLoadMessage());
    } else if (messageOf(err).startsWith(EDIT_REFUSED_PREFIX)) {
      // The engine checked the edit and put the page back: its message already says what
      // happened, in full, so it's shown as it is.
      setAlert(messageOf(err));
    } else {
      setAlert(`Could not ${action}: ${messageOf(err)}`);
    }
  }

  /**
   * Open a PDF file, or (desktop app) convert a Word, Excel or PowerPoint file and open the
   * PDF. `fresh`: a PDF just made (New PDF, or converted), which isn't saved anywhere yet.
   * `confirmed`: the user already agreed to drop unsaved changes. `convertedFrom`: what the
   * status line says a converted PDF came from.
   */
  async function openFile(
    file: File,
    {
      fresh = false,
      confirmed = false,
      convertedFrom,
      recovered,
    }: {
      fresh?: boolean;
      confirmed?: boolean;
      convertedFrom?: string;
      /** Recovered work being restored: opened as unsaved, under its original identity. */
      recovered?: RecoveryRecord;
    } = {},
  ): Promise<boolean> {
    // A ref, not the `busy` state: callbacks holding an older render's openFile (the
    // desktop startup file, a drop) would otherwise see a stale `busy` and run in parallel
    // with another open or a save. Nor while the consent dialog asks about another file.
    if (workingRef.current || consentOpen.current) {
      return false;
    }
    const route = routeFile(file.name, file.type);
    if (route.kind === "refuse") {
      setStatus(route.message);
      return false;
    }
    if (route.kind === "convert") {
      await convertAndOpen(file, route.app, confirmed);
      return false;
    }
    // Opening replaces the document and its undo history: never drop unsaved edits silently
    // (an answer still being typed in a form field counts).
    if (
      !confirmed &&
      (dirtyRef.current || formDraft.current !== null || textUnappliedRef.current) &&
      !(await askUser(
        `You have unsaved changes to ${docRef.current?.fileName ?? "this PDF"}.\n\n` +
          `Open ${file.name} anyway? Your changes will be lost.`,
      ))
    ) {
      return false;
    }
    // Something else may have started while the question was open.
    if (workingRef.current || consentOpen.current) {
      return false;
    }
    // The document being replaced is let go (the user agreed above, or it had no changes), so
    // its recovery copy (this tab's own only) goes too.
    if (recovered) {
      // An edit that started meanwhile finishes first (and notes its snapshot). Then, in the
      // same step, this takes the busy flag: from here no edit can start until Restore is done.
      // Rechecked after each wait: something queued may take the flag between `untilIdle`
      // resolving and this code resuming. The final check and the set are one step.
      do {
        await untilIdle();
      } while (workingRef.current);
      workingRef.current = true;
      setBusy(true);
      // A snapshot of the current document already being written would replace the claimed
      // copy (same document, same tab) once it lands: it finishes first. Any other snapshot is
      // called off (one waiting for the busy flag is dropped when it wakes, not waited for).
      await recovery.current?.cancel();
      // Taken for this tab before anything is opened, so two tabs can't both restore it.
      // It also replaces this tab's own earlier copy of the same document.
      const store = await getRecoveryStore();
      if ((await store?.claim(recovered, tabId).catch(() => "changed")) !== "claimed") {
        workingRef.current = false;
        setBusy(false);
        setAlert(
          `The recovered changes to ${recovered.fileName} were restored in another tab or changed, so nothing was restored.`,
        );
        void refreshRecoverable();
        return false;
      }
    }
    const replaced = docRef.current?.recoveryKey;
    const forgotten =
      replaced && dirtyRef.current && replaced !== recovered?.key
        ? recovery.current?.forget(replaced)
        : undefined;
    if (!forgotten) {
      void recovery.current?.cancel();
    }
    workingRef.current = true;
    setBusy(true);
    setStatus(`Opening ${file.name}…`);
    // Confirmed gone (or marked for deletion) before the next document is shown.
    if ((await forgotten) === false) {
      setAlert(
        "The recovery copy of the previous document could not be deleted yet; it will be tried again.",
      );
    }
    let didOpen = false;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      // Who this document is, for its recovery copy (a restored one keeps the original's).
      // Worked out first: opening hands the bytes to the worker, leaving none here.
      const recoveryKey =
        recovered?.key ??
        (await import("./recovery/recoveryStore")
          .then(({ documentKey }) =>
            documentKey(
              { name: file.name, size: file.size, lastModified: file.lastModified },
              bytes,
            ),
          )
          .catch(() => undefined));
      // Opening replaces the worker's document, so the previous one is gone from here on
      // even if this file fails. Stop showing it, so nothing acts on the wrong document.
      replaceDoc(undefined);
      // A fresh worker if the last file troubled this one (after the old document is gone).
      const pdf = getClient(true);
      const opened = await pdf.open(bytes);
      const info = opened.needsPassword
        ? await new Promise<DocumentInfo | null | "failed">((resolve) =>
            setPasswordPrompt({ fileName: file.name, fileSize: file.size, resolve }),
          )
        : opened;
      setPasswordPrompt(undefined);
      // On "failed" the error has already been reported: keep that message.
      if (info === "failed") {
        return false;
      }
      if (!info) {
        setStatus("");
        return false;
      }
      editCount.current = recovered?.edits ?? 0;
      const opening: OpenDocument = {
        id: nextDocId++,
        fileName: file.name,
        fileSize: file.size,
        info,
        renderer: new PageRenderer(pdf),
        recoveryKey,
      };
      replaceDoc(opening);
      docRef.current = opening;
      didOpen = true;
      setZoom({ mode: "fit-width", scale: 1 });
      void refreshSignatures();
      if (recovered) {
        // Unsaved, like any edited document: the first Save asks where to put it. The kept
        // copy stays until then (or until the changes are discarded).
        setDirty(true);
        setStatus(`Restored the unsaved changes to ${recovered.fileName}. Save it to keep them.`);
        // Already this tab's (claimed above): protected without waiting for an edit.
      } else if (fresh) {
        // Not saved anywhere yet: closing warns, and the first Save asks where to put it.
        setDirty(true);
        setStatus(
          `${convertedFrom ?? "New PDF"}, ${countPages(info.pageCount)}. ` +
            "It isn't saved yet: Save it to keep it.",
        );
        // Unsaved from the start, so it gets its first recovery copy without waiting for an edit.
        scheduleSnapshot(opening, false);
      } else {
        setStatus(formNotice(info.form));
      }
      if (recoveryKey && !recovered && !fresh) {
        // Did an earlier session of this same file leave unsaved work behind?
        // Only copies whose tab is gone; the newest if there are several.
        void getRecoveryStore().then(
          async (store) => {
            const [kept] = (await store?.offers(recoveryKey)) ?? [];
            if (kept) {
              setRecoverable((list) => [kept, ...list.filter((r) => r.key !== kept.key)]);
            }
          },
          () => undefined,
        );
      }
    } catch (err) {
      reportError("open this file", err);
    } finally {
      workingRef.current = false;
      setBusy(false);
    }
    return didOpen;
  }

  /**
   * Convert a Word, Excel or PowerPoint file with Microsoft Office (desktop app) or, once the
   * user agrees, PDFoctopus's conversion server (web app), then open the PDF as a new, unsaved
   * document (so the first Save asks where to put it, and the original is never written to).
   */
  async function convertAndOpen(file: File, app: OfficeApp, confirmed: boolean) {
    if (workingRef.current) {
      return;
    }
    // Asked before converting, as the PDF replaces the open document.
    if (
      !confirmed &&
      (dirtyRef.current || formDraft.current !== null || textUnappliedRef.current) &&
      !(await askUser(
        `You have unsaved changes to ${docRef.current?.fileName ?? "this PDF"}.\n\n` +
          `Open ${file.name} anyway? Your changes will be lost.`,
      ))
    ) {
      return;
    }
    if (workingRef.current) {
      return;
    }
    const server = !isTauri();
    if (
      server &&
      !(await askConsent({ what: describeOfficeFile(file.name, app), result: "a PDF" }))
    ) {
      setStatus("Not converted. Nothing was sent.");
      return;
    }
    if (workingRef.current) {
      return;
    }
    workingRef.current = true;
    setBusy(true);
    setConverting({ fileName: file.name, app, server });
    setStatus(convertingMessage(file.name, app, server));
    let pdf: Uint8Array;
    try {
      const conversion = startOfficeConversion(file);
      officeConversion.current = conversion;
      pdf = await conversion.result;
    } catch (err) {
      const error = conversionError(err);
      if (error.code === "cancelled") {
        setStatus("Conversion cancelled.");
      } else {
        setAlert(error.message);
      }
      return;
    } finally {
      workingRef.current = false;
      setBusy(false);
      setConverting(undefined);
      officeConversion.current = null;
    }
    const converted = new File([pdf as BlobPart], pdfNameFor(file.name), {
      type: "application/pdf",
    });
    await openFile(converted, {
      fresh: true,
      confirmed: true,
      convertedFrom: `Converted ${file.name} with ${converterName(app, server)}`,
    });
  }

  /**
   * Save the document. "Save" writes back to where it was last saved when the platform
   * allows it; the first save, and "Save as", ask where to save.
   */
  async function onSave(saveAs = false) {
    // Leaving a form field to press Save starts putting its text in: wait for that.
    if (workingRef.current) {
      await currentTask.current;
    }
    if (workingRef.current || !docRef.current) {
      return;
    }
    // Applying a text edit can ask a question first, so it isn't done as part of saving.
    if (textUnappliedRef.current) {
      setStatus(UNAPPLIED_TEXT);
      return;
    }
    workingRef.current = true;
    const pdf = getClient();
    setBusy(true);
    try {
      const doc = docRef.current;
      if (!doc) {
        return;
      }
      // Ask where to save first, while the browser still counts this as part of the click.
      const destination = await chooseDestination(
        doc.fileName,
        saveAs ? undefined : doc.saveTarget,
      );
      if (!destination) {
        setStatus("Not saved.");
        return;
      }
      // Text still being typed in a form field (Ctrl+S) goes in first, as its own step.
      await commitFormDraft(pdf);
      setStatus("Saving…");
      let bytes: Uint8Array;
      // After redacting, the whole file is rewritten (agreed to when applying), so nothing
      // removed is left in the original bytes.
      const rewritten = doc.info.redacted;
      // Adding or removing a password rewrites the whole file too (the engine sees to that).
      const security = docRef.current?.info.security.pending ?? "none";
      try {
        bytes = await pdf.save(!rewritten);
      } catch (err) {
        if (!(err instanceof IncrementalSaveError)) {
          throw err;
        }
        // Never rewrite a file silently: it can change how it looks and breaks signatures.
        const rewrite = await askUser(
          "This PDF was damaged and had to be repaired, so your changes can't simply be " +
            "added to the end of the original file.\n\nSave a rebuilt copy instead? It " +
            "should look the same, but any digital signatures in it will no longer be valid.",
        );
        if (!rewrite) {
          setStatus("Not saved.");
          return;
        }
        bytes = await pdf.save(false);
      }
      const outcome = await writeToDestination(destination, bytes);
      const savedId = doc.id;
      const savedBytes = bytes.byteLength;
      setDoc((prev) =>
        prev && prev.id === savedId
          ? {
              ...prev,
              fileName: outcome.fileName ?? prev.fileName,
              fileSize: savedBytes,
              // A "Save as" that fell back to a download leaves no file to write to again:
              // forget the old one, so the next Save asks instead of overwriting it.
              saveTarget: outcome.target ?? (saveAs ? undefined : prev.saveTarget),
            }
          : prev,
      );
      setDirty(false);
      // Saved: the recovery copy has done its job.
      const forgotten = recovery.current?.forget(doc.recoveryKey);
      // Its notice would offer a copy that no longer exists.
      setRecoverable((list) => list.filter((r) => r.key !== doc.recoveryKey));
      // The engine drops the history after saving a redacted file, so it can't be undone.
      if (rewritten) {
        setHistory(NO_HISTORY);
      }
      const name = outcome.fileName ?? doc.fileName;
      const done = outcome.result === "saved" ? `Saved ${name}.` : `Downloaded ${name}.`;
      setStatus(
        rewritten
          ? // Not "the redacted content is gone": an undone redaction is back, and saved.
            `${done} The whole file was rewritten, as it is after redacting.`
          : security === "protect"
            ? `${done} It's protected now (the whole file was rewritten).`
            : security === "remove"
              ? `${done} It has no password now (the whole file was rewritten).`
              : done,
      );
      // The old bytes (maybe without the password or the redactions just saved) must not
      // linger: wait until they are confirmed deleted, or marked so they are never offered.
      if ((await forgotten) === false) {
        setAlert(
          "The recovery copy of this document could not be deleted yet. It will not be offered again, and is deleted as soon as possible.",
        );
      }
    } catch (err) {
      reportError("save this file", err);
    } finally {
      workingRef.current = false;
      setBusy(false);
    }
  }

  // ---- Page tools ----

  /**
   * Keep a local copy of the unsaved work after a pause, in the background, so a crash or a
   * closed tab doesn't lose it. Nothing is written to the user's file, nothing is sent anywhere.
   */
  function scheduleSnapshot(current: OpenDocument, countsAsEdit = true) {
    const key = current.recoveryKey;
    if (!key) {
      return;
    }
    if (snapshotBlocker(current.info) !== null) {
      // An earlier edit's snapshot may still be waiting; it would now save a document that
      // can only be saved by a full rewrite (and drop its undo history). Call it off.
      void recovery.current?.cancel();
      return;
    }
    if (countsAsEdit) {
      editCount.current++;
    }
    const id = current.id;
    recovery.current?.noteEdit(
      {
        key,
        fileName: current.fileName,
        pageCount: current.info.pageCount,
        edits: editCount.current,
      },
      async () => {
        const pdf = client.current;
        // Not getClient(): that would start a new engine if this one had crashed.
        if (!pdf || pdf.crashed || docRef.current?.id !== id) {
          throw new Error("document changed");
        }
        // The state now, not when this was scheduled: redacting or a password change since
        // then makes the save a rewrite.
        if (snapshotBlocker(docRef.current.info) !== null) {
          throw new Error("document blocked");
        }
        const bytes = await pdf.save(true);
        if (docRef.current?.id !== id) {
          throw new Error("document changed");
        }
        return bytes;
      },
    );
  }

  /** Restore: open exactly the version the notice showed, as the working document, unsaved. */
  async function restoreRecovered(record: RecoveryRecord) {
    if (workingRef.current || consentOpen.current) {
      return;
    }
    const store = await getRecoveryStore();
    const kept = await store?.read(record).catch(() => null);
    if (kept?.status !== "ok") {
      setAlert(
        kept?.status === "damaged"
          ? `The recovered copy of ${record.fileName} was damaged, so it was discarded.`
          : `The recovered changes to ${record.fileName} were changed or removed since they were shown, so nothing was restored.`,
      );
      await refreshRecoverable();
      return;
    }
    // The kept bytes are the original file with the changes added on the end, so saving them
    // (and any later edits) is still an incremental update of the original.
    const file = new File([kept.bytes as BlobPart], record.fileName, { type: "application/pdf" });
    const opened = await openFile(file, { recovered: record });
    if (opened) {
      setRecoverable((list) => list.filter((r) => r.id !== record.id));
    } else {
      // Not opened. If it was claimed it is this tab's now, so other tabs won't offer it; keep
      // it offered here (as this tab's) so Restore can be tried again.
      const all = await store?.list().catch(() => []);
      const mine = all?.find((r) => r.id === record.id && r.owner === tabId);
      await refreshRecoverable();
      if (mine) {
        setRecoverable((list) => [mine, ...list.filter((r) => r.id !== mine.id)]);
      }
    }
  }

  async function discardRecovered(record: RecoveryRecord) {
    const result = await (await getRecoveryStore())?.discard(record).catch(() => "changed");
    // Whatever happened, show what is there now.
    await refreshRecoverable();
    setStatus(
      result === "discarded"
        ? `Discarded the recovered changes to ${record.fileName}.`
        : "Those changes were changed or are open in another tab, so nothing was discarded.",
    );
  }

  /**
   * Show the edited document. The renderer is replaced, because its cached bitmaps show the
   * pages as they were. The document keeps its id, so the view and its scroll position stay.
   */
  function applyEdit(
    result: EditResult,
    message: string,
    select?: Selection,
    scrollTo?: number,
    keepAnnotation = false,
  ) {
    const current = docRef.current;
    if (!current) {
      return;
    }
    // A selected annotation may have moved or gone (undo, page edits): let go of it, unless it's
    // the selection's own change, after which its layer reports where it is now.
    if (!keepAnnotation) {
      setSelectedAnnot(null);
    }
    // A line being edited may have moved or changed; its layer starts afresh anyway.
    setTextDraft(null);
    const renderer = new PageRenderer(getClient());
    current.renderer.dispose();
    const next = { ...current, info: result.info, renderer };
    setEditVersion((v) => v + 1);
    docRef.current = next;
    setDoc(next);
    setHistory(result.history);
    setDirty(true);
    scheduleSnapshot(next);
    // Search results point at the old pages.
    searchGeneration.current++;
    setSearching(false);
    setHits([]);
    setSearched(null);
    const count = result.info.pageCount;
    setSelection(select ?? clampSelection(selection, count));
    setPage((p) => Math.min(p, count - 1));
    if (scrollTo !== undefined) {
      pendingScroll.current = Math.min(scrollTo, count - 1);
    }
    setStatus(message);
  }

  useEffect(() => {
    if (!doc || pendingScroll.current === null) {
      return;
    }
    const target = pendingScroll.current;
    pendingScroll.current = null;
    // After the viewer has laid out the new pages.
    requestAnimationFrame(() => viewer.current?.scrollToPage(target));
  }, [doc]);

  /** Run one task against the worker at a time, reporting failures in the status line. */
  function runTask(action: string, task: (pdf: PdfWorkerClient) => Promise<void>) {
    if (workingRef.current || !docRef.current) {
      return Promise.resolve();
    }
    workingRef.current = true;
    setBusy(true);
    const run = (async () => {
      try {
        await task(getClient());
      } catch (err) {
        reportError(action, err);
      } finally {
        workingRef.current = false;
        setBusy(false);
      }
    })();
    currentTask.current = run;
    return run;
  }

  const targets = targetPages(selection, page);
  /** Page tools and saving wait while a stamp is being placed. */
  const locked = busy || pending !== undefined || drafting;

  function rotate(degrees: RotationDelta) {
    const pages = targets;
    void runTask("rotate the pages", async (pdf) => {
      const result = await pdf.rotatePages(pages, degrees);
      applyEdit(result, `Rotated ${countPages(pages.length)}.`);
    });
  }

  function deleteSelected() {
    const pages = targets;
    void runTask("delete the pages", async (pdf) => {
      const result = await pdf.deletePages(pages);
      applyEdit(
        result,
        `Deleted ${countPages(pages.length)}. Undo with Ctrl+Z.`,
        EMPTY_SELECTION,
        pages[0],
      );
    });
  }

  function movePages(pages: number[], dropBefore: number) {
    const to = moveTarget(pages, dropBefore);
    if (to !== null) {
      movePagesTo(pages, to);
    }
  }

  /** Move pages so the first of them is at index `to` (they keep their order). */
  function movePagesTo(pages: number[], to: number) {
    void runTask("move the pages", async (pdf) => {
      const result = await pdf.movePages(pages, to);
      applyEdit(result, `Moved ${countPages(pages.length)}.`, selectRun(to, pages.length), to);
    });
  }

  function insertBlank() {
    const at = (targets.at(-1) as number) + 1;
    void runTask("insert a page", async (pdf) => {
      const result = await pdf.insertBlankPages(at, 1);
      applyEdit(result, "Inserted a blank page.", selectRun(at, 1), at);
    });
  }

  // ---- Signatures, initials and dates ----

  /** Show a stamp on the current page, ready to be dragged into place. */
  function startPlacing(
    kind: PendingStamp["kind"],
    image: StampImage,
    text?: string,
    textStamp?: PendingStamp["textStamp"],
  ) {
    const current = docRef.current;
    if (!current) {
      return;
    }
    // The page shown now: a picture may have taken a moment to read, and the view moved on.
    const page = pageRef.current;
    const size = current.info.pages[page];
    if (!size) {
      return;
    }
    // In the middle of what's on screen, not of the whole page, which may be mostly scrolled away.
    const centre = viewer.current?.visibleCentre(page) ?? undefined;
    const rect = initialRect(size, image.width / image.height, kind, centre);
    setTool(undefined); // Placing a stamp and drawing don't mix.
    setFormTool(undefined);
    setSelecting(false);
    setEditingText(false);
    setSelectedAnnot(null);
    setPending({ kind, image, text, textStamp, page, rect });
    setStatus(
      `Drag your ${STAMP_NOUN[kind]} into place, or click where it should go. ` +
        "Press Apply (or Enter) when it's right.",
    );
  }

  /** Read a picture and start placing it on the current page. */
  async function placePicture(file: File) {
    const startedWith = docRef.current;
    if (!startedWith || workingRef.current) {
      return;
    }
    // Everything else waits while the picture is read (a big photo takes a moment), so no
    // note, stamp or edit can start and then be swept away when it's ready.
    workingRef.current = true;
    setBusy(true);
    setStatus(`Reading ${file.name}…`);
    let image: StampImage;
    try {
      image = await pictureToImage(file);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : `${file.name} couldn't be read.`);
      return;
    } finally {
      workingRef.current = false;
      setBusy(false);
    }
    // The document was closed or replaced meanwhile: the picture isn't for this one.
    if (docRef.current !== startedWith) {
      return;
    }
    // No description from the file: its name could say more than the reader should see.
    startPlacing("image", image);
  }

  function addDate() {
    const text = formatToday();
    const image = dateToStamp(text, "#111111");
    if (image) {
      startPlacing("date", image, text);
    }
  }

  /** Move the pending stamp to where the user clicked, on whichever page, keeping its size. */
  function movePendingTo(index: number, point: { x: number; y: number }) {
    const size = docRef.current?.info.pages[index];
    if (!pending || !size) {
      return;
    }
    const { width, height } = pending.rect;
    const rect = { left: point.x - width / 2, top: point.y - height / 2, width, height };
    setPending({ ...pending, page: index, rect: clampRect(rect, size) });
  }

  /** Open the Sign dialog, and look up the empty signature fields a digital ID could sign. */
  function openSignDialog() {
    setSignDialog("signature");
    setEmptySignatureFields(null);
    const startedWith = docRef.current;
    getClient()
      .signatureFields()
      .then(
        (fields) => {
          if (docRef.current === startedWith) {
            setEmptySignatureFields(fields.filter((f) => !f.signed && !f.readOnly));
          }
        },
        // Signing in a new box still works.
        () => setEmptySignatureFields([]),
      );
  }

  /** Signing with a digital ID was chosen: sign the field, or place a new box first. */
  function chooseCertificate(choice: CertificateChoice) {
    setSignDialog(undefined);
    // Signing appends to the file, so it can't follow anything that makes the next save
    // rewrite it. Say so now rather than after the box has been placed (the engine checks too).
    const info = docRef.current?.info;
    const blocker = info
      ? info.redacted
        ? "Redactions were applied, so the whole file has to be rewritten first. Save it, open the saved file and sign that."
        : info.security.pending === "none"
          ? info.security.encrypted
            ? "Signing a file that has a password isn't supported yet. Remove the password, save, and sign the saved file."
            : null
          : "A password change is waiting to be saved, which rewrites the whole file. Save it (or undo the change) first, then sign."
      : null;
    if (blocker) {
      setStatus(`Can't sign yet: ${blocker}`);
      return;
    }
    if (choice.field) {
      const { page, name } = choice.field;
      void signWithCertificate(choice, page, { field: name });
      return;
    }
    const lines = signatureBoxLines(
      choice.identity.name,
      signingTimeText(new Date()),
      choice.reason,
      choice.location,
    );
    startPlacing("certificate", certificateToStamp(lines));
    setPending((p) => (p ? { ...p, certificate: choice } : p));
  }

  /**
   * Sign with a digital ID: the engine adds the field and room for the signature, the
   * signature is made here with the key (which never leaves the browser), and the engine
   * writes it in. The signed file becomes the document; Save writes it.
   */
  function signWithCertificate(
    choice: CertificateChoice,
    page: number,
    where: { field: string } | { rect: [number, number, number, number] },
  ) {
    return runTask("sign with your digital ID", async (pdf) => {
      setStatus(choice.timestamp ? "Signing and getting a timestamp…" : "Signing…");
      const sign = await loadSigning();
      const now = new Date();
      // The engine saves the file with room for the signature (more if a timestamp server
      // sends a bigger answer than expected, in which case it's prepared again).
      const prepare = (signatureSize: number) =>
        pdf.prepareSignature({
          page,
          ...where,
          signer: choice.identity.name,
          dateText: signingTimeText(now),
          signingTime: now.getTime(),
          reason: choice.reason,
          location: choice.location,
          signatureSize,
        });
      const server = choice.timestamp;
      let timestamped = false;
      let signature: Uint8Array;
      if (server) {
        try {
          signature = await sign.signWithRoom(choice.identity, prepare, {
            send: desktopTransport(server),
            roots: sign.tsaRoots()[server],
            serverName: serverName(server),
          });
          timestamped = true;
        } catch (err) {
          if (!(err instanceof sign.TimestampError)) {
            throw err;
          }
          // Never drop a timestamp the user asked for without asking.
          const without = await askUser(
            `${err.message}\n\nSign without a timestamp? The signature is still valid, but has no trusted time.`,
          );
          if (!without) {
            setStatus("Not signed: the timestamp couldn't be added.");
            return;
          }
          signature = await sign.signWithRoom(choice.identity, prepare);
        }
      } else {
        signature = await sign.signWithRoom(choice.identity, prepare);
      }
      const result = await pdf.finishSignature(signature);
      setPending(undefined);
      // Signing can't be undone (the engine starts a new history from the signed file).
      const how = timestamped && server ? `, timestamped by ${serverName(server)}` : "";
      applyEdit(
        { info: result.info, history: NO_HISTORY },
        `Signed page ${page + 1} with ${choice.identity.name}'s digital ID${how}. Save to keep it. ` +
          "It can't be undone; to drop it, close the file without saving.",
        undefined,
        page,
      );
      void refreshSignatures();
    });
  }

  /**
   * Look for signatures in the open file and check them: the worker reads them and works out
   * what was changed after each, and the hashes and signatures are checked here with WebCrypto.
   */
  async function refreshSignatures() {
    const generation = ++signaturesGeneration.current;
    const current = () => signaturesGeneration.current === generation;
    try {
      const inspection = await getClient().inspectSignatures();
      if (!current()) {
        return;
      }
      if (!inspection.file || inspection.signatures.length === 0) {
        setSignatures(undefined);
        return;
      }
      setSignatures({ kind: "checking" });
      const sign = await loadSigning();
      const checked = await sign.checkSignatures(inspection.file, inspection.signatures);
      if (!current()) {
        return;
      }
      setSignatures({ kind: "checked", signatures: checked, skipped: inspection.skipped });
    } catch (err) {
      if (!current()) {
        return;
      }
      setSignatures({
        kind: "failed",
        message: `The signatures couldn't be checked: ${messageOf(err)}`,
      });
    }
  }

  function applyPending() {
    const stamp = pending;
    if (!stamp) {
      return;
    }
    const { left, top, width, height } = stamp.rect;
    if (stamp.kind === "certificate") {
      const rect: [number, number, number, number] = [left, top, left + width, top + height];
      if (stamp.certificate) {
        void signWithCertificate(stamp.certificate, stamp.page, { rect });
      }
      return;
    }
    const kind = stamp.kind;
    void runTask(`add the ${STAMP_NOUN[stamp.kind]}`, async (pdf) => {
      const rect: [number, number, number, number] = [left, top, left + width, top + height];
      const result =
        stamp.kind === "stamp" && stamp.textStamp
          ? await pdf.addTextStamp({ page: stamp.page, rect, ...stamp.textStamp })
          : await pdf.addImageStamp({
              page: stamp.page,
              rect,
              // A copy: the bytes are handed over to the worker, and a saved image may be reused.
              image: stamp.image.png.slice(),
              kind: kind === "stamp" ? "image" : kind,
              text: stamp.text,
            });
      setPending(undefined);
      const where = `page ${stamp.page + 1}`;
      applyEdit(
        result,
        stamp.kind === "signature"
          ? `Signed ${where}. Save to keep it.`
          : `Added the ${STAMP_NOUN[stamp.kind]} to ${where}. Save to keep it.`,
      );
    });
  }

  function cancelPending() {
    setPending(undefined);
    setStatus("");
  }

  // ---- Annotations ----

  /** Pick a tool, or put it down if it's already picked. */
  function pickTool(id: ToolId) {
    if (tool === id) {
      setTool(undefined);
      setStatus("");
      return;
    }
    setSelecting(false);
    setSelectedAnnot(null);
    setFormTool(undefined);
    setEditingText(false);
    setTool(id);
    setStatus(`${toolById(id).hint}. Press Escape when you're done.`);
  }

  /** Pick the Select tool, or put it down. */
  function pickSelect() {
    setSelectedAnnot(null);
    if (selecting) {
      setSelecting(false);
      setStatus("");
      return;
    }
    setTool(undefined);
    setFormTool(undefined);
    setEditingText(false);
    setSelecting(true);
    setStatus("Click an annotation to select it. Press Escape when you're done.");
  }

  // ---- Editing text ----

  // Putting the tool down (any way: another tool, Escape) drops the line being edited.
  useEffect(() => {
    if (!editingText) {
      setTextDraft(null);
    }
  }, [editingText]);

  /** Pick the Edit text tool, or put it down. */
  function pickEditText() {
    if (editingText) {
      if (textUnapplied) {
        setStatus(UNAPPLIED_TEXT);
        return;
      }
      setEditingText(false);
      setStatus("");
      return;
    }
    setTool(undefined);
    setSelecting(false);
    setSelectedAnnot(null);
    setFormTool(undefined);
    setEditingText(true);
    setStatus(
      "Click a line of text to change it; a line in a paragraph that can be edited as a whole opens the paragraph, so the text flows from line to line. Grey dashed lines can't be edited: click one to see why. Press Escape when you're done.",
    );
  }

  /**
   * Change a line of text: check it first, show any warnings (a stand-in font, too long, a
   * signed file), then make the change. Resolves true once it's made. When the text is too long
   * and the line's paragraph can take it, the warning offers to flow it there instead (`flow`).
   */
  async function editText(
    page: number,
    line: TextLineInfo,
    text: string,
    signed: boolean,
    paragraph: LineParagraph,
    flow: (() => void) | null,
  ) {
    if (workingRef.current) {
      return false;
    }
    let check: Awaited<ReturnType<PdfWorkerClient["checkTextEdit"]>>;
    try {
      check = await getClient().checkTextEdit(page, line.id, line.text, text);
    } catch (err) {
      reportError("change the text", err);
      return false;
    }
    const warnings = editWarnings(check, signed && !signedWarned.current, line.font, paragraph);
    if (warnings.length > 0) {
      const long = check.tooWide || runsPastMargin(check, paragraph);
      const offerFlow = long && flow !== null;
      const apply = await new Promise<boolean | "switch">((answer) =>
        setTextConfirm({
          warnings,
          ...(long && {
            title: "This text is too long for the line",
            applyLabel: offerFlow ? "Change just this line" : "Apply anyway",
          }),
          ...(offerFlow && { switchLabel: "Flow into paragraph" }),
          answer,
        }),
      );
      setTextConfirm(null);
      if (apply === "switch") {
        flow?.();
        return false;
      }
      if (!apply) {
        return false;
      }
      if (signed) {
        signedWarned.current = true;
      }
    }
    let done = false;
    await runTask("change the text", async (pdf) => {
      const result = await pdf.editTextLine(page, line.id, line.text, text);
      done = true;
      const { fallback } = result.check;
      const font = fallback
        ? result.check.font === fallback
          ? ` It's in ${fallback}.`
          : ` Some of it is in ${fallback}.`
        : "";
      applyEdit(result, `Changed the line.${font} Undo with Ctrl+Z.`);
    });
    return done;
  }

  /**
   * Change a paragraph's text, flowing it over its lines: check it first, show any warnings
   * (the text no longer fits, a stand-in font, a signed file), then make the change.
   */
  async function editParagraphText(
    page: number,
    paragraph: ParagraphInfo,
    line: TextLineInfo,
    text: string,
    signed: boolean,
  ) {
    if (workingRef.current) {
      return false;
    }
    let check: Awaited<ReturnType<PdfWorkerClient["checkParagraphEdit"]>>;
    try {
      check = await getClient().checkParagraphEdit(page, paragraph.id, paragraph.text, text);
    } catch (err) {
      reportError("change the paragraph", err);
      return false;
    }
    const warnings = paragraphWarnings(check, signed && !signedWarned.current, line.font);
    if (warnings.length > 0) {
      const apply = await new Promise<boolean | "switch">((answer) =>
        setTextConfirm({
          warnings,
          title: check.overflow ? "The new text doesn't fit" : "Change this paragraph?",
          applyLabel: check.overflow ? "Apply anyway" : "Change it",
          answer,
        }),
      );
      setTextConfirm(null);
      if (apply !== true) {
        return false;
      }
      if (signed) {
        signedWarned.current = true;
      }
    }
    let done = false;
    await runTask("change the paragraph", async (pdf) => {
      const result = await pdf.editParagraph(page, paragraph.id, paragraph.text, text);
      done = true;
      const { lines, oldLines, overflow, fallback } = result.check;
      const shape =
        lines === oldLines
          ? ""
          : lines < oldLines
            ? ` It takes ${lines} ${lines === 1 ? "line" : "lines"} now, not ${oldLines}.`
            : ` It takes ${lines} lines now, not ${oldLines}${overflow ? ", and overlaps what's below" : ""}.`;
      const font = fallback ? ` Some of it is in ${fallback}.` : "";
      applyEdit(result, `Changed the paragraph.${shape}${font} Undo with Ctrl+Z.`);
    });
    return done;
  }

  function selectAnnotation(page: number, annotation: AnnotationInfo | null) {
    setSelectedAnnot(annotation ? { page, annotation } : null);
    if (!annotation) {
      return;
    }
    const can = [
      "drag to move it",
      annotation.canResize ? "drag its corner to resize it" : null,
      "press Delete to remove it",
    ].filter(Boolean);
    setStatus(`Selected ${articled(annotation.label)}: ${can.join(", ")}.`);
  }

  function editAnnotation(page: number, annotation: AnnotationInfo, change: AnnotationChange) {
    const noun = `the ${annotation.label}`;
    void runTask(`change ${noun}`, async (pdf) => {
      const result = await pdf.editAnnotation(page, annotation.id, change);
      const done =
        change.text === undefined
          ? change.comment === undefined
            ? change.opacity === undefined
              ? change.color
                ? `Changed the colour of ${noun}.`
                : (result.history.undoLabel ?? "").startsWith("Resize")
                  ? `Resized ${noun}.`
                  : `Moved ${noun}.`
              : `Set ${noun} to ${Math.round(change.opacity * 100)}% opacity.`
            : change.comment.trim()
              ? `Saved the comment on ${noun}.`
              : `Removed the comment from ${noun}.`
          : `Updated ${noun}.`;
      applyEdit(result, `${done} Undo with Ctrl+Z.`, undefined, undefined, true);
      // The layer reads the annotation again only once its page has redrawn. Until then the
      // Details panel would show the old values and put its controls back: an opacity slider
      // jumps back, and the next arrow key starts from there.
      const shown = shownChange(change);
      if (Object.keys(shown).length === 0) {
        return;
      }
      setSelectedAnnot((current) =>
        current && current.page === page && current.annotation.id === annotation.id
          ? { page, annotation: { ...current.annotation, ...shown } }
          : current,
      );
    });
  }

  function deleteAnnotation(page: number, annotation: AnnotationInfo) {
    const noun = `the ${annotation.label}`;
    void runTask(`delete ${noun}`, async (pdf) => {
      const result = await pdf.deleteAnnotation(page, annotation.id);
      setSelectedAnnot(null);
      applyEdit(result, `Deleted ${noun} from page ${page + 1}. Undo with Ctrl+Z.`);
    });
  }

  /** Mark every search result for redaction, to check and then apply. */
  function redactSearchHits() {
    // The search stops after its limit: marking only those would leave later matches in place
    // while seeming to have marked them all.
    if (query.trim() !== searched) {
      return;
    }
    if (truncated) {
      setStatus(
        `There are more than ${hits.length} matches, too many to mark at once. ` +
          "Search for something more specific, or mark areas with the Redact tool.",
      );
      return;
    }
    const marks = hits.map((h) => ({ page: h.page, quads: h.quads }));
    if (marks.length === 0) {
      return;
    }
    // Apply redactions is there: marks left unapplied hide nothing.
    if (!pickJob("protect")) {
      return;
    }
    const word = searched ?? "the search";
    void runTask("mark the matches for redaction", async (pdf) => {
      const result = await pdf.markForRedaction(marks);
      applyEdit(
        result,
        `Marked ${marks.length === 1 ? "1 match" : `${marks.length} matches`} of "${word}" for redaction. ` +
          "Check them, then press Apply redactions.",
      );
    });
  }

  /** Mark every match of a pattern (emails, card numbers…) on every page, to check and apply. */
  function redactByPattern(kind: PatternKind) {
    setPatternMenu(false);
    patternMenuRef.current?.querySelector<HTMLElement>(".menu-button")?.focus();
    if (!pickJob("protect")) {
      return;
    }
    const noun = PATTERNS.find((p) => p.kind === kind)?.plural ?? "matches";
    void runTask(`find the ${noun}`, async (pdf) => {
      const { hits: found, truncated: tooMany, skippedPages } = await pdf.findPattern(kind);
      if (tooMany) {
        setStatus(
          `There are more than ${found.length} ${noun}, too many to mark at once. Mark areas with the Redact tool instead.`,
        );
        return;
      }
      if (found.length === 0) {
        setStatus(noPatternMatchesMessage(noun, skippedPages));
        return;
      }
      const result = await pdf.markForRedaction(
        found.map((h) => ({ page: h.page, quads: h.quads })),
      );
      applyEdit(result, patternMarkedMessage(found.length, noun, skippedPages));
    });
  }

  function applyRedactionsNow() {
    setRedactDialog(false);
    void runTask("apply the redactions", async (pdf) => {
      const result = await pdf.applyRedactions();
      applyEdit(
        result,
        redactionAppliedMessage(countPages(result.pages), result.annotationsRemoved),
      );
    });
  }

  /** Note text typed in a form field that isn't in the document yet (null: there's none). */
  function setFormDraftValue(pageIndex: number, field: FormField, value: string | null) {
    if (value === null) {
      if (formDraft.current?.field.id === field.id) {
        formDraft.current = null;
      }
    } else {
      formDraft.current = { page: pageIndex, field, value };
    }
    setFormDraftPage(formDraft.current?.page ?? null);
  }

  /** Put a form field's new value in the document and show it. */
  async function fillField(
    pdf: PdfWorkerClient,
    pageIndex: number,
    field: FormField,
    value: string | boolean,
  ) {
    if (formDraft.current?.field.id === field.id) {
      formDraft.current = null;
      setFormDraftPage(null);
    }
    const hybrid = docRef.current?.info.form.xfa === "hybrid";
    const result = await pdf.setFieldValue(pageIndex, field.id, value);
    const note =
      hybrid && result.info.form.xfa === "none"
        ? " The form's XFA copy was removed, so every app shows what you filled in."
        : "";
    const what = READABLE_LABEL.test(field.label) ? `"${field.label}"` : "a form field";
    applyEdit(result, `Filled in ${what} on page ${pageIndex + 1}.${note} Undo with Ctrl+Z.`);
  }

  /** Fill in a form field, from its box on the page. */
  function setField(pageIndex: number, field: FormField, value: string | boolean) {
    void runTask("fill in the form field", async (pdf) => {
      // Text still being typed in another field goes in first, as its own step.
      if (formDraft.current?.field.id !== field.id) {
        await commitFormDraft(pdf);
      }
      await fillField(pdf, pageIndex, field, value);
    });
  }

  /** Put in text still being typed in a form field, if any (part of a running task). */
  async function commitFormDraft(pdf: PdfWorkerClient) {
    const draft = formDraft.current;
    if (draft) {
      await fillField(pdf, draft.page, draft.field, draft.value);
    }
  }

  function flattenFormNow() {
    setFlattenDialog(false);
    void runTask("flatten the form", async (pdf) => {
      const result = await pdf.flattenForm();
      setFocusedField(null);
      applyEdit(
        result,
        "Flattened the form: what was filled in is now part of the pages and can't be changed. " +
          "Undo with Ctrl+Z.",
      );
    });
  }

  // ---- Passwords and permissions ----

  /** Run a change from the password dialog: an error keeps the dialog open and shows there. */
  function runPasswordTask(action: string, task: (pdf: PdfWorkerClient) => Promise<void>) {
    void runTask(action, async (pdf) => {
      try {
        await task(pdf);
      } catch (err) {
        if (isFatalEngineError(err)) {
          throw err;
        }
        setPasswordDialog({ error: messageOf(err) });
      }
    });
  }

  function protectNow(spec: PasswordSpec) {
    runPasswordTask("set the password", async (pdf) => {
      const result = await pdf.setPassword(spec);
      setPasswordDialog(undefined);
      applyEdit(
        result,
        `${spec.openPassword ? "Password set" : "Limits set"}: the file is protected when you ` +
          "save it, which rewrites the whole file. Undo with Ctrl+Z.",
      );
    });
  }

  function removePasswordNow() {
    runPasswordTask("remove the password", async (pdf) => {
      const result = await pdf.removePassword();
      setPasswordDialog(undefined);
      applyEdit(
        result,
        result.info.security.pending === "remove"
          ? "The password is removed when you save, which rewrites the whole file. Undo with Ctrl+Z."
          : "The file won't get a password when you save. Undo with Ctrl+Z.",
      );
    });
  }

  function unlockPermissionsNow(password: string) {
    runPasswordTask("unlock the permissions", async (pdf) => {
      const info = await pdf.unlockPermissions(password);
      if (!info) {
        setPasswordDialog({ error: "That isn't the permissions password." });
        return;
      }
      const current = docRef.current;
      if (current) {
        const next = { ...current, info };
        docRef.current = next;
        setDoc(next);
      }
      setPasswordDialog({});
      setStatus("Permissions unlocked: the password and limits can be changed.");
    });
  }

  // ---- New PDF ----

  async function createNow(spec: CreateSpec, name: string) {
    if (workingRef.current) {
      return;
    }
    // Asked before making anything, as the new PDF replaces the open one.
    if (
      (dirtyRef.current || formDraft.current !== null || textUnappliedRef.current) &&
      !(await askUser(
        `You have unsaved changes to ${docRef.current?.fileName ?? "this PDF"}.\n\n` +
          "Make a new PDF anyway? Your changes will be lost.",
      ))
    ) {
      return;
    }
    if (workingRef.current) {
      return;
    }
    workingRef.current = true;
    setBusy(true);
    let bytes: Uint8Array;
    try {
      bytes = await getClient().createPdf(spec);
    } catch (err) {
      if (isFatalEngineError(err)) {
        reportError("make the PDF", err);
      } else {
        setCreateDialog({ error: messageOf(err) });
      }
      return;
    } finally {
      workingRef.current = false;
      setBusy(false);
    }
    setCreateDialog(undefined);
    const file = new File([bytes as BlobPart], `${name}.pdf`, { type: "application/pdf" });
    await openFile(file, { fresh: true, confirmed: true });
  }

  // ---- Compress ----

  function openCompress() {
    compressedBytes.current = null;
    setCompressDialog({});
    // Where the bytes go: worked out in the worker, so the dialog opens at once and fills in.
    void runTask("measure the file", async (pdf) => {
      try {
        const breakdown = await pdf.sizeBreakdown();
        setCompressDialog((d) => d && { ...d, breakdown });
      } catch (err) {
        // The breakdown is only extra information: the dialog works without it.
        if (isFatalEngineError(err)) {
          throw err;
        }
      }
    });
  }

  function closeCompress() {
    compressedBytes.current = null;
    setCompressDialog(undefined);
  }

  function compressNow(request: CompressRequest) {
    void runTask("compress the file", async (pdf) => {
      const breakdown = compressDialog?.breakdown;
      try {
        if ("target" in request) {
          const controller = new AbortController();
          compressAbort.current = controller;
          setCompressSearching(true);
          const result = await pdf.compressToTarget(request.target, { signal: controller.signal });
          compressedBytes.current = result.bytes;
          setCompressDialog({
            breakdown,
            outcome: {
              mode: "target",
              preset: "balanced",
              size: result.bytes.byteLength,
              images: result.images,
              target: {
                bytes: request.target,
                reached: result.reached,
                over: result.over,
                attempts: result.attempts,
                setting: result.setting,
              },
            },
          });
          return;
        }
        const result = await pdf.compressedCopy(request.preset);
        compressedBytes.current = result.bytes;
        setCompressDialog({
          breakdown,
          outcome: {
            mode: "preset",
            preset: request.preset,
            size: result.bytes.byteLength,
            images: result.images,
          },
        });
      } catch (err) {
        if (isFatalEngineError(err)) {
          throw err;
        }
        compressedBytes.current = null;
        setCompressDialog({
          breakdown,
          error:
            err instanceof CompressCancelled ? "Stopped. Nothing was changed." : messageOf(err),
        });
      } finally {
        compressAbort.current = null;
        setCompressSearching(false);
      }
    });
  }

  function saveCompressed() {
    const bytes = compressedBytes.current;
    const fileName = doc?.fileName ?? "document.pdf";
    if (!bytes) {
      return;
    }
    void runTask("save the compressed copy", async () => {
      const destination = await chooseDestination(derivedName(fileName, "compressed"));
      if (!destination) {
        setStatus("Not saved.");
        return;
      }
      const outcome = await writeToDestination(destination, bytes);
      closeCompress();
      setStatus(
        `Saved the compressed copy (${formatSize(bytes.byteLength)}) as ` +
          `${outcome.fileName ?? "a new PDF"}. The open file isn't changed.`,
      );
    });
  }

  // ---- Export ----

  function exportNow(options: ExportOptions, pages: number[]) {
    if (!doc) {
      return;
    }
    const { fileName } = doc;
    const pageCount = doc.info.pageCount;
    const zipped = filePerPage(options.format) && pages.length > 1;
    const kind = zipped ? ZIP_TYPE : EXPORT_TYPES[options.format];
    exportStop.current = false;
    void runTask("export the pages", async (pdf) => {
      // Asked first, while the browser still counts it as part of the click.
      const destination = await chooseDestination(
        exportFileName(fileName, options.format, pages, pageCount),
        undefined,
        kind,
      );
      if (!destination) {
        return;
      }
      const exported: ExportedPage[] = [];
      let total = 0;
      try {
        for (const page of pages) {
          if (exportStop.current) {
            setExportDialog({});
            setStatus("Export stopped. Nothing was saved.");
            return;
          }
          setExportDialog({ progress: { done: exported.length, total: pages.length } });
          const bytes = await pdf.exportPage(page, options);
          total += bytes.byteLength;
          if (total > MAX_EXPORT_BYTES) {
            throw new Error(
              "That's too much to save at once (over 1.5 GB). Choose fewer pages or a lower " +
                "resolution.",
            );
          }
          // Each page's checksum now, while the next one is made, rather than all at the end.
          exported.push({ page, bytes, crc: zipped ? crc32(bytes) : undefined });
        }
        // Stop pressed while the last page was being made.
        if (exportStop.current) {
          setExportDialog({});
          setStatus("Export stopped. Nothing was saved.");
          return;
        }
        const file = assembleExport(fileName, options.format, exported, pageCount);
        const outcome = await writeToDestination(destination, file.bytes);
        setExportDialog(undefined);
        setStatus(
          `Exported ${countPages(pages.length)} as ${outcome.fileName ?? file.name}. ` +
            "The open file isn't changed.",
        );
      } catch (err) {
        if (isFatalEngineError(err)) {
          setExportDialog(undefined);
          throw err;
        }
        setExportDialog({ error: messageOf(err) });
      }
    });
  }

  /**
   * The chosen pages as a Word (.docx) or OpenDocument (.odt) file (export/word.ts), made by
   * the engine on this device a page at a time, as the pages are now. Stop works between
   * pages, until the file is being saved.
   */
  function exportWord(format: WordFormat, pages: number[]) {
    if (!doc) {
      return;
    }
    const { fileName } = doc;
    exportStop.current = false;
    const stopped = () => {
      setExportDialog({});
      setStatus("Export stopped. Nothing was saved.");
    };
    void runTask("export to Word", async (pdf) => {
      // Asked first, while the click still counts.
      const destination = await chooseDestination(
        wordFileName(fileName, format),
        undefined,
        WORD_KINDS[format],
      );
      if (!destination) {
        return;
      }
      setExportDialog({ progress: { done: 0, total: pages.length, word: true } });
      try {
        const result = await pdf.toWord(pages, format, {
          onPage: (done, total) => setExportDialog({ progress: { done, total, word: true } }),
          shouldStop: () => exportStop.current,
        });
        if (!result || exportStop.current) {
          return stopped();
        }
        // From here on it's saved: Stop is disabled while the file is written.
        setExportDialog({
          progress: { done: pages.length, total: pages.length, word: true, saving: true },
        });
        const outcome = await writeToDestination(destination, result.bytes);
        setExportDialog(undefined);
        setStatus(
          `Exported ${countPages(pages.length)} as ${outcome.fileName ?? "a Word document"}. ` +
            "It's a beta: check tables and complex layouts. The open file isn't changed." +
            skippedPicturesNote(result.skippedImages),
        );
      } catch (err) {
        if (isFatalEngineError(err)) {
          setExportDialog(undefined);
          throw err;
        }
        setExportDialog({ error: messageOf(err) });
      }
    });
  }

  // ---- Building forms ----

  function pickFormTool(id: NewFieldKind | "edit") {
    if (formTool === id) {
      setFormTool(undefined);
      setStatus("");
      return;
    }
    setTool(undefined);
    setSelecting(false);
    setSelectedAnnot(null);
    setEditingText(false);
    setFormTool(id);
    setStatus(
      id === "edit"
        ? "Click a field to change its name, options or default, or to delete it. Press Escape when you're done."
        : `Drag on a page where the ${FIELD_KIND_NAMES[id].toLowerCase()} goes, or click for the usual size. Press Escape when you're done.`,
    );
  }

  /**
   * Open the dialog for a new field whose box was just drawn, with a name no field has yet
   * ("Text field 3"), or for a radio button, the group the last one joined if it's still there.
   */
  function openAddDialog(kind: NewFieldKind, page: number, rect: [number, number, number, number]) {
    void (async () => {
      let names: Set<string>;
      try {
        names = new Set(await getClient().listFieldNames());
      } catch {
        names = new Set();
      }
      let suggestedName = "";
      if (kind === "radio" && lastRadioGroup.current && names.has(lastRadioGroup.current)) {
        suggestedName = lastRadioGroup.current;
      } else {
        const base = kind === "radio" ? "Group" : FIELD_KIND_NAMES[kind];
        for (let n = 1; !suggestedName || names.has(suggestedName); n++) {
          suggestedName = `${base} ${n}`;
        }
      }
      setFieldDialog({ mode: "add", kind, page, rect, suggestedName });
    })();
  }

  /** Run a field change from the dialog: an error keeps the dialog open and shows there. */
  function runFieldTask(action: string, task: (pdf: PdfWorkerClient) => Promise<void>) {
    void runTask(action, async (pdf) => {
      try {
        await task(pdf);
      } catch (err) {
        if (isFatalEngineError(err)) {
          throw err;
        }
        setFieldDialog((d) => (d ? { ...d, error: messageOf(err) } : d));
      }
    });
  }

  function addFieldNow(props: FieldProperties) {
    const d = fieldDialog;
    if (d?.mode !== "add") {
      return;
    }
    const noun = FIELD_KIND_NAMES[d.kind].toLowerCase();
    runFieldTask(`add the ${noun}`, async (pdf) => {
      const result = await pdf.addField({
        page: d.page,
        kind: d.kind,
        rect: d.rect,
        name: props.name,
        required: props.required,
        defaultValue: props.defaultValue,
        options: props.options,
        value: props.value,
        multiline: props.multiline,
      });
      if (d.kind === "radio") {
        lastRadioGroup.current = props.name.trim();
      }
      setFieldDialog(undefined);
      applyEdit(result, `Added ${articled(noun)} to page ${d.page + 1}. Undo with Ctrl+Z.`);
    });
  }

  function saveFieldNow(changes: FieldChanges) {
    const d = fieldDialog;
    if (d?.mode !== "edit") {
      return;
    }
    runFieldTask("change the field", async (pdf) => {
      const result = await pdf.updateField(d.page, d.field.id, changes);
      // The group the next radio button is offered follows a rename.
      if (d.field.kind === "radio" && changes.name && lastRadioGroup.current === d.field.name) {
        lastRadioGroup.current = changes.name.trim();
      }
      setFieldDialog(undefined);
      applyEdit(result, `Changed "${changes.name ?? d.field.name}". Undo with Ctrl+Z.`);
    });
  }

  function deleteFieldNow() {
    const d = fieldDialog;
    if (d?.mode !== "edit") {
      return;
    }
    runFieldTask("delete the field", async (pdf) => {
      const result = await pdf.deleteField(d.page, d.field.id);
      setFieldDialog(undefined);
      applyEdit(result, `Deleted "${d.field.name}" from page ${d.page + 1}. Undo with Ctrl+Z.`);
    });
  }

  /** Add an annotation; resolves to whether it was added. */
  function addAnnotation(spec: AnnotationSpec): Promise<boolean> {
    const { noun } = toolById(spec.kind);
    let added = false;
    return runTask(`add ${noun}`, async (pdf) => {
      const result = await pdf.addAnnotation(spec);
      applyEdit(result, `Added ${noun} to page ${spec.page + 1}.`);
      added = true;
    }).then(() => added);
  }

  function undoOrRedo(which: "undo" | "redo") {
    if (!(which === "undo" ? history.canUndo : history.canRedo)) {
      return;
    }
    const label = which === "undo" ? history.undoLabel : history.redoLabel;
    void runTask(which, async (pdf) => {
      const result = await (which === "undo" ? pdf.undo() : pdf.redo());
      if (!result) {
        return;
      }
      applyEdit(
        result,
        `${which === "undo" ? "Undone" : "Redone"}: ${label ?? "last change"}.`,
        EMPTY_SELECTION,
      );
    });
  }

  /** Said after pages of a digitally signed file were copied into new ones. */
  function signaturesStay(): string {
    const signed = signatures?.kind === "checked" && signatures.signatures.length > 0;
    return signed
      ? " Digital signatures only count in the original file, so they aren't copied."
      : "";
  }

  function extractSelected() {
    const pages = targets;
    const fileName = doc?.fileName ?? "document.pdf";
    void runTask("extract the pages", async (pdf) => {
      const destination = await chooseDestination(derivedName(fileName, describePages(pages)));
      if (!destination) {
        setStatus("Not saved.");
        return;
      }
      const outcome = await writeToDestination(destination, await pdf.extractPages(pages));
      setStatus(
        `Extracted ${countPages(pages.length)} into ${outcome.fileName ?? "a new PDF"}.${signaturesStay()}`,
      );
    });
  }

  function split(groups: number[][], names: string[]) {
    const fileName = doc?.fileName ?? "document.pdf";
    setPageDialog(undefined);
    void runTask("split the document", async (pdf) => {
      const folder = await chooseFolder();
      if (!folder) {
        setStatus("Not saved.");
        return;
      }
      setStatus(`Splitting into ${groups.length} files…`);
      const parts = await pdf.splitPages(groups);
      const result = await writeFiles(
        folder,
        parts.map((bytes, i) => ({
          bytes,
          name: derivedName(fileName, names[i] ?? `part-${i + 1}`),
        })),
      );
      setStatus(
        `${result === "saved" ? "Saved" : "Downloaded"} ${parts.length} files.${signaturesStay()}`,
      );
    });
  }

  async function insertPdfs(files: ChosenPdf[], position: InsertPosition) {
    const current = docRef.current;
    if (!current || workingRef.current) {
      return;
    }
    const count = current.info.pageCount;
    const at = { start: 0, before: page, after: page + 1, end: count }[position];
    workingRef.current = true;
    setBusy(true);
    try {
      const sources = await Promise.all(
        files.map(async (f) => ({
          bytes: new Uint8Array(await f.file.arrayBuffer()),
          password: f.password || undefined,
        })),
      );
      const result = await getClient().insertPdfs(at, sources);
      const added = result.info.pageCount - count;
      setPageDialog(undefined);
      applyEdit(
        result,
        `Added ${countPages(added)} from ${files.length === 1 ? files[0]?.file.name : `${files.length} files`}.${
          result.signaturesLeftOut > 0
            ? " Digital signatures only count in the original file, so they weren't copied."
            : ""
        }`,
        selectRun(at, added),
        at,
      );
    } catch (err) {
      if (isFatalEngineError(err)) {
        setPageDialog(undefined);
        reportError("add the pages", err);
      } else {
        const locked = err instanceof PasswordRequiredError;
        setPageDialog((d) =>
          d?.kind === "insert"
            ? {
                ...d,
                needsPasswords: d.needsPasswords || locked,
                error: locked
                  ? "One of these files is password-protected. Enter its password and try again."
                  : `Could not add the pages: ${messageOf(err)}`,
              }
            : d,
        );
      }
    } finally {
      workingRef.current = false;
      setBusy(false);
    }
  }

  function onThumbClick(index: number, modifiers: { toggle: boolean; range: boolean }) {
    setSelection((s) => clickSelection(s, index, modifiers));
    if (!modifiers.toggle && !modifiers.range) {
      goToPage(index);
    }
  }

  // Warn before leaving with unsaved changes, or text still being typed on the page.
  const unsaved = dirty || formDraftPage !== null || textUnapplied;
  useEffect(() => {
    if (!unsaved) {
      return;
    }
    return warnBeforeClosing(() =>
      setAlert(
        "PDFoctopus stayed open because you have unsaved changes. Save them, then close it.",
      ),
    );
  }, [unsaved, setAlert]);

  // A new version of the app has been downloaded and waits (serviceWorker.ts). It's only
  // mentioned: the page is never reloaded for the user.
  const [updateReady, setUpdateReady] = useState(false);
  useEffect(() => onUpdateReady(() => setUpdateReady(true)), []);

  // What reloading (web) or restarting to install an update (desktop) would lose.
  function workInProgress() {
    return {
      unsaved,
      // A note or text box being typed, a line of text being edited, a stamp being placed.
      adding: drafting || textDraft !== null || pending !== undefined,
      busy: workingRef.current || busy,
    };
  }

  function updateNow() {
    // Reloading drops the open document and whatever is half done. The new version may also
    // take over at once, so this can't wait for the browser's "Leave the page?" question,
    // which the user could answer with Cancel.
    const blocked = whyNotNow(workInProgress(), "reload");
    if (blocked) {
      setStatus(blocked);
    } else {
      void reloadToUpdate();
    }
  }

  // Desktop: updates (desktopUpdate.ts). Nothing is looked for until the user agrees, and
  // nothing is downloaded until they click "Download and install".
  const [desktopUpdate, setDesktopUpdate] = useState<UpdateState>({ kind: "idle" });
  const [updatesAvailable, setUpdatesAvailable] = useState(false);
  const [checkAtStart, setCheckAtStart] = useState(() => savedUpdateChecks() === "on");
  const updater = useRef<UpdateController | null>(null);
  useEffect(() => {
    if (updater.current) {
      return;
    }
    // `start` reports a change as soon as it knows this build can update, before the check
    // at start (which can take a while), so the footer's settings show straight away.
    const controller: UpdateController = new UpdateController(tauriUpdater, (state) => {
      setDesktopUpdate(state);
      setUpdatesAvailable(controller.available);
    });
    updater.current = controller;
    controller.start().catch(() => {});
  }, []);

  function chooseUpdateChecks(on: boolean) {
    setCheckAtStart(on);
    void updater.current?.choose(on);
  }

  // The update downloads while the app is in use, so it asks again, with this render's
  // state, just before the installer starts (which closes the app).
  const currentWork = useRef(workInProgress);
  currentWork.current = workInProgress;

  async function installUpdate() {
    const blocked = await updater.current?.install(() => currentWork.current());
    if (blocked) {
      setStatus(blocked);
    }
  }

  // Desktop: open the PDF the app was launched with ("Open with", double-click), once.
  const startupFileHandled = useRef(false);
  useEffect(() => {
    if (!isTauri() || startupFileHandled.current) {
      return;
    }
    startupFileHandled.current = true;
    (async () => {
      const name = await invoke<string | null>("startup_file_name");
      if (!name) {
        return;
      }
      const bytes = await invoke<ArrayBuffer>("read_startup_file");
      // A Word, Excel or PowerPoint file ("Open with") is converted first.
      const type = officeAppFor(name) ? "" : "application/pdf";
      await openFile(new File([bytes], name, { type }));
    })().catch((err) => setAlert(`Could not open the file: ${messageOf(err)}`));
  });

  // ---- Navigation and zoom ----

  const pageCount = doc?.info.pageCount ?? 0;
  const goToPage = useCallback(
    (index: number) => {
      if (!pageCount) {
        return;
      }
      viewer.current?.scrollToPage(Math.min(pageCount - 1, Math.max(0, index)));
    },
    [pageCount],
  );

  const onCurrentPageChange = useCallback((index: number) => setPage(index), []);
  useEffect(() => setPageInput(String(page + 1)), [page]);

  // Tell screen readers which page is shown once scrolling settles, rather than every page
  // scrolled past. Not when a file is opened: the status line says what happened then.
  const pageLabel = doc?.info.labels[page];
  const announcedDoc = useRef<number | undefined>(undefined);
  const docId = doc?.id;
  useEffect(() => {
    if (docId === undefined || !pageCount) {
      return;
    }
    if (announcedDoc.current !== docId) {
      announcedDoc.current = docId;
      return;
    }
    const timer = setTimeout(
      () =>
        setAnnouncement(`Page ${page + 1} of ${pageCount}${pageLabel ? ` (${pageLabel})` : ""}`),
      500,
    );
    return () => clearTimeout(timer);
  }, [docId, page, pageCount, pageLabel]);

  // And how many pages are selected, when that changes.
  const selectedCount = selection.pages.length;
  const lastSelectedCount = useRef(0);
  useEffect(() => {
    const before = lastSelectedCount.current;
    lastSelectedCount.current = selectedCount;
    if (selectedCount === before) {
      return;
    }
    if (selectedCount > 0) {
      setAnnouncement(`${countPages(selectedCount)} selected`);
    } else if (before > 0) {
      setAnnouncement("No pages selected");
    }
  }, [selectedCount]);

  const zoomBy = useCallback(
    (direction: 1 | -1) => setZoom({ mode: "custom", scale: stepZoom(scale, direction) }),
    [scale],
  );

  // ---- Search ----

  const showHit = useCallback((list: SearchHit[], index: number) => {
    const hit = list[index];
    if (!hit) {
      return;
    }
    setCurrentHit(index);
    viewer.current?.scrollToHit(hit);
  }, []);

  async function runSearch(direction: 1 | -1 = 1) {
    const text = query.trim();
    if (!doc || !text) {
      setHits([]);
      setSearched(null);
      return;
    }
    if (text === searched) {
      if (hits.length) {
        showHit(hits, (currentHit + direction + hits.length) % hits.length);
      }
      return;
    }
    const generation = ++searchGeneration.current;
    setSearching(true);
    try {
      const result = await getClient().search(text);
      // The search was cleared, replaced, or the document changed while it ran.
      if (generation !== searchGeneration.current) {
        return;
      }
      setHits(result.hits);
      setTruncated(result.truncated);
      setSearched(text);
      // Start from the page being read: the first hit on or after it for "next", the last
      // hit on or before it for "previous" (wrapping round if there's none that way).
      const hitsFound = result.hits;
      if (hitsFound.length) {
        let start: number;
        if (direction > 0) {
          start = hitsFound.findIndex((h) => h.page >= page);
          if (start < 0) {
            start = 0;
          }
        } else {
          start = hitsFound.length - 1;
          for (let i = hitsFound.length - 1; i >= 0; i--) {
            if ((hitsFound[i] as SearchHit).page <= page) {
              start = i;
              break;
            }
          }
        }
        showHit(hitsFound, start);
      }
    } catch (err) {
      if (generation === searchGeneration.current) {
        reportError("search this file", err);
      }
    } finally {
      if (generation === searchGeneration.current) {
        setSearching(false);
      }
    }
  }

  function clearSearch() {
    searchGeneration.current++;
    setSearching(false);
    setQuery("");
    setHits([]);
    setSearched(null);
  }

  // ---- Keyboard shortcuts ----

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      // No shortcuts while a dialog is open: it has the user's attention (and its own keys).
      if (
        pageDialog ||
        passwordPrompt ||
        showProperties ||
        passwordDialog ||
        compressDialog ||
        exportDialog ||
        createDialog ||
        signDialog ||
        stampDialog ||
        redactDialog ||
        flattenDialog ||
        moveDialog ||
        fieldDialog ||
        commandsOpen ||
        textHelp ||
        textConfirm ||
        consent
      ) {
        return;
      }
      if (mod && e.key.toLowerCase() === "o") {
        e.preventDefault();
        chooseFile();
        return;
      }
      if (mod && e.key.toLowerCase() === "k" && !drafting && textDraft === null) {
        e.preventDefault();
        setFileMenu(false);
        setCommandsOpen(true);
        return;
      }
      if (!doc) {
        return;
      }
      if (
        (tool || selecting || formTool || editingText) &&
        !drafting &&
        e.key === "Escape" &&
        !typingInField(e.target)
      ) {
        // The first Escape lets go of the selection, the next puts the tool down.
        if (selectedAnnot) {
          setSelectedAnnot(null);
        } else {
          setTool(undefined);
          setSelecting(false);
          setFormTool(undefined);
          setEditingText(false);
        }
        setStatus("");
        return;
      }
      // Delete works on the selection wherever the focus is (it's lost for a moment while the
      // page is redrawn after each change).
      if (
        selectedAnnot &&
        !drafting &&
        !mod &&
        (e.key === "Delete" || e.key === "Backspace") &&
        !typingInField(e.target)
      ) {
        e.preventDefault();
        if (!busy) {
          deleteAnnotation(selectedAnnot.page, selectedAnnot.annotation);
        }
        return;
      }
      const nudge = selectedAnnot && !mod && !e.altKey && arrowDelta(e.key, e.shiftKey);
      if (selectedAnnot && nudge && !drafting && !typingInField(e.target)) {
        e.preventDefault();
        const size = doc.info.pages[selectedAnnot.page];
        const { annotation } = selectedAnnot;
        const rect = size && moveBox(annotation.rect, nudge[0], nudge[1], size);
        if (rect && !busy && !sameBox(rect, annotation.rect)) {
          editAnnotation(selectedAnnot.page, annotation, { rect });
        }
        return;
      }
      // While a stamp is being placed, its keys work wherever the focus is, even when its page
      // has scrolled out of view. Enter on a button is that button's own click.
      if (pending && !mod && !e.altKey && !typingInField(e.target)) {
        const size = doc.info.pages[pending.page];
        const enterOnButton = e.key === "Enter" && e.target instanceof HTMLButtonElement;
        const action =
          size && !enterOnButton ? placementKey(e.key, e.shiftKey, pending.rect, size) : null;
        if (action) {
          e.preventDefault();
          if (action.type === "change") {
            setPending({ ...pending, rect: action.rect });
          } else if (action.type === "apply" && !busy) {
            applyPending();
          } else if (action.type === "cancel" && !busy) {
            cancelPending();
          }
          return;
        }
      }
      const key = e.key.toLowerCase();
      if (mod && key === "s") {
        e.preventDefault();
        // Not while placing a stamp or typing a note: what's on screen isn't in the file yet.
        if (!pending && !drafting) {
          void onSave(e.shiftKey);
        }
      } else if (mod && !typingInField(e.target) && (key === "z" || key === "y")) {
        e.preventDefault();
        // Undo while placing a stamp means "never mind the stamp" (unless it's being applied).
        if (pending) {
          if (!busy) {
            cancelPending();
          }
        } else if (!drafting) {
          undoOrRedo(key === "y" || e.shiftKey ? "redo" : "undo");
        }
      } else if (mod && e.shiftKey && key === "l") {
        e.preventDefault();
        toggleDarkPages();
      } else if (mod && e.key.toLowerCase() === "f") {
        e.preventDefault();
        openFind();
      } else if (mod && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        zoomBy(1);
      } else if (mod && e.key === "-") {
        e.preventDefault();
        zoomBy(-1);
      } else if (mod && e.key === "0") {
        e.preventDefault();
        setZoom({ mode: "fit-width", scale });
      } else if (!mod && !e.altKey && !typingInField(e.target)) {
        if (e.key === "Home") {
          e.preventDefault();
          goToPage(0);
        } else if (e.key === "End") {
          e.preventDefault();
          goToPage(pageCount - 1);
        } else if (e.key === "ArrowRight" && !viewer.current?.canScrollHorizontally()) {
          e.preventDefault();
          goToPage(page + 1);
        } else if (e.key === "ArrowLeft" && !viewer.current?.canScrollHorizontally()) {
          e.preventDefault();
          goToPage(page - 1);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ---- Drag and drop ----

  // Installed once, so the enter/leave counter survives re-renders; it opens files through
  // a ref that always points at the latest openFile.
  const openFileRef = useRef(openFile);
  openFileRef.current = openFile;
  /** Places a dropped picture, while a document is open and nothing else is in progress. */
  const dropPictureRef = useRef<((file: File) => void) | null>(null);
  dropPictureRef.current =
    doc &&
    !locked &&
    !pageDialog &&
    !signDialog &&
    !stampDialog &&
    !redactDialog &&
    !passwordPrompt &&
    !consent
      ? (file) => void placePicture(file)
      : null;
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) {
        return;
      }
      e.preventDefault();
      depth++;
      setDragging(true);
    };
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) {
        return;
      }
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = "copy";
      }
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) {
        return;
      }
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        setDragging(false);
      }
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) {
        return;
      }
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      const pdf = files.find(isPdfFile);
      const picture = files.find(isPictureFile);
      // A picture dropped on an open document goes on the page; anything else is opened.
      if (!pdf && picture && dropPictureRef.current) {
        dropPictureRef.current(picture);
      } else if (pdf ?? files[0]) {
        void openFileRef.current((pdf ?? files[0]) as File);
      }
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, []);

  // A newly opened file starts on the job its start screen card asked for, and the very first
  // file opened shows the tour.
  const openedId = doc?.id;
  useEffect(() => {
    if (openedId === undefined) {
      return;
    }
    setFindOpen(false);
    if (startJob.current) {
      setJob(startJob.current);
      startJob.current = undefined;
    }
    if (!tourSeen()) {
      setTouring(true);
    }
  }, [openedId]);

  // The pattern menu closes the same way.
  useEffect(() => {
    if (!patternMenu) {
      return;
    }
    const onPointer = (e: PointerEvent) => {
      if (!patternMenuRef.current?.contains(e.target as Node)) {
        setPatternMenu(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      setPatternMenu(false);
      patternMenuRef.current?.querySelector<HTMLElement>("button")?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [patternMenu]);

  // The File menu closes on Escape (back to its button) and on a click anywhere else.
  useEffect(() => {
    if (!fileMenu) {
      return;
    }
    const onPointer = (e: PointerEvent) => {
      if (!fileMenuRef.current?.contains(e.target as Node)) {
        setFileMenu(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") {
        return;
      }
      e.preventDefault();
      setFileMenu(false);
      fileMenuRef.current?.querySelector<HTMLElement>("button")?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [fileMenu]);

  // The Details panel goes with the selection.
  useEffect(() => {
    if (!selectedAnnot) {
      setDetails(false);
    }
  }, [selectedAnnot]);

  /** Switch jobs, putting down any tool from the last one. */
  /** Switch jobs; false when it can't (something is still being typed or placed). */
  function pickJob(next: Job): boolean {
    if (next === job) {
      return true;
    }
    // A note, text box, text edit or stamp being placed would go with its tool: finish it first.
    if (drafting || textDraft !== null || pending) {
      setStatus("Finish or cancel what you're adding first.");
      return false;
    }
    if (tool || selecting || formTool || editingText) {
      setTool(undefined);
      setSelecting(false);
      setSelectedAnnot(null);
      setFormTool(undefined);
      setEditingText(false);
      setStatus("");
    }
    setJob(next);
    return true;
  }

  /** Run a File menu item and close the menu. */
  function fromMenu(action: () => void) {
    setFileMenu(false);
    // The menu's items go when it closes, so a dialog hands the focus back to File instead.
    fileMenuRef.current?.querySelector<HTMLElement>(".menu-button")?.focus();
    action();
  }

  // "Need a hand?" when someone seems stuck: an edit, a new job or a tool counts as progress.
  const [stuck, notStuck] = useStuck(
    !!doc && !touring && !commandsOpen,
    `${editVersion}:${job}:${tool ?? ""}:${formTool ?? ""}:${editingText}:${page}`,
  );

  /** Bring out the find box and put the cursor in it. */
  function openFind() {
    setFindOpen(true);
    requestAnimationFrame(() => {
      searchInput.current?.focus();
      searchInput.current?.select();
    });
  }

  /** Put the find box away, with its results, and leave the focus on its button. */
  function closeFind() {
    clearSearch();
    setFindOpen(false);
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('.view-pill [data-tour="search"]')?.focus(),
    );
  }

  function toggleDarkPages() {
    setDarkPages(!darkPages);
    setStatus(darkPages ? "Dark pages off." : "Dark pages on.");
  }

  function cycleTheme() {
    setTheme(THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length] as Theme);
  }

  // ---- Render ----

  const percent = scaleToPercent(scale);
  const zoomValue = zoom.mode === "custom" ? "custom" : zoom.mode;
  const progress = engine.status === "loading" ? engine.progress : null;
  const label = doc?.info.labels[page];

  const fileInputEl = (
    <input
      ref={fileInput}
      className="visually-hidden"
      type="file"
      accept={acceptList(openable)}
      disabled={busy}
      tabIndex={-1}
      aria-hidden="true"
      onChange={(e) => {
        const file = e.target.files?.[0];
        // Reset so choosing the same file again (e.g. to retry) still fires.
        e.target.value = "";
        if (file) {
          void openFile(file);
        } else {
          startJob.current = undefined;
        }
      }}
    />
  );

  const openButton = (
    <button type="button" className="button" disabled={busy} onClick={() => chooseFile()}>
      Open a PDF
    </button>
  );

  /** An annotation tool's button: an icon, or with `labelled` an icon and its name. */
  const toolButton = (id: ToolId, labelled = false) => {
    const t = toolById(id);
    return (
      <button
        key={id}
        type="button"
        className={labelled ? "tool with-icon" : "tool icon"}
        disabled={locked}
        aria-pressed={tool === id}
        aria-label={t.label}
        title={t.label}
        onClick={() => pickTool(id)}
      >
        <Icon name={id} />
        {labelled && (
          <span className="tool-label" aria-hidden="true">
            {t.label}
          </span>
        )}
      </button>
    );
  };

  /** The picked tool's colour and line width, in the tray that holds the tool. */
  const toolOptions = (jobTools: readonly ToolId[] | undefined) =>
    tool && jobTools?.includes(tool) ? (
      <>
        {hasColor(tool) && (
          <>
            <span className="divider" />
            <fieldset className="pdfo-fieldset pdfo-colours">
              <legend className="visually-hidden">Colour</legend>
              {PALETTE.map((c) => {
                const current = toolColors[tool] ?? toolById(tool).defaultColor;
                return (
                  <label key={c.label} className="pdfo-colour" title={c.label}>
                    <input
                      type="radio"
                      name="annotation-colour"
                      checked={current.join() === c.value.join()}
                      onChange={() => setToolColors((m) => ({ ...m, [tool]: c.value }))}
                    />
                    <span className="pdfo-swatch" style={{ background: cssColor(c.value) }} />
                    <span className="visually-hidden">{c.label}</span>
                  </label>
                );
              })}
            </fieldset>
          </>
        )}
        {toolById(tool).hasWidth && (
          <select
            aria-label="Line width"
            value={lineWidth}
            onChange={(e) => setLineWidth(Number(e.target.value))}
          >
            {WIDTHS.map((w) => (
              <option key={w.value} value={w.value}>
                {w.label}
              </option>
            ))}
          </select>
        )}
      </>
    ) : null;

  // ---- Find an action (Ctrl+K) ----

  /** Switch to a job and pick one of its tools, unless it's already picked. */
  const withTool = (to: Job, id: ToolId) => {
    if (pickJob(to) && tool !== id) {
      pickTool(id);
    }
  };
  const commands: Command[] = [];
  const add = (
    id: string,
    name: string,
    group: string,
    run: () => void,
    more: { keywords?: string; disabled?: boolean } = {},
  ) => commands.push({ id, name, group, run, ...more });
  add("open", "Open a PDF", "File", () => chooseFile(), { keywords: "file load", disabled: busy });
  add("new", "Make a new PDF", "File", () => setCreateDialog({}), {
    keywords: "create blank pictures images",
    disabled: busy,
  });
  if (doc) {
    add("save", "Save", "File", () => void onSave(false), {
      keywords: "download",
      disabled: locked,
    });
    add("save-as", "Save as", "File", () => void onSave(true), {
      keywords: "copy download rename",
      disabled: locked,
    });
    add("export", "Export", "File", () => setExportDialog({}), {
      keywords: "image png jpg jpeg svg text html picture",
      disabled: locked,
    });
    add("properties", "Properties", "File", () => setShowProperties(true), {
      keywords: "info metadata title author size",
    });
    add("undo", "Undo", "Edit", () => undoOrRedo("undo"), { disabled: !history.canUndo || busy });
    add("redo", "Redo", "Edit", () => undoOrRedo("redo"), { disabled: !history.canRedo || busy });
    add(
      "select",
      "Select annotations",
      "Annotate",
      () => {
        if (!pickJob("annotate")) {
          return;
        }
        if (!selecting) {
          pickSelect();
        }
      },
      { keywords: "move resize pick", disabled: locked },
    );
    for (const id of JOB_TOOLS.annotate ?? []) {
      add(`tool-${id}`, toolById(id).label, "Annotate", () => withTool("annotate", id), {
        keywords: "mark draw annotate",
        disabled: locked,
      });
    }
    add(
      "sign",
      "Sign",
      "Sign",
      () => {
        if (!pickJob("sign")) {
          return;
        }
        openSignDialog();
      },
      { keywords: "signature autograph", disabled: locked },
    );
    add(
      "initials",
      "Initials",
      "Sign",
      () => {
        if (!pickJob("sign")) {
          return;
        }
        setSignDialog("initials");
      },
      { disabled: locked },
    );
    add(
      "date",
      "Add today's date",
      "Sign",
      () => {
        if (!pickJob("sign")) {
          return;
        }
        addDate();
      },
      { keywords: "today", disabled: locked },
    );
    add(
      "stamp",
      "Stamp",
      "Sign",
      () => {
        if (!pickJob("sign")) {
          return;
        }
        setStampDialog(true);
      },
      { keywords: "approved draft", disabled: locked },
    );
    add("image", "Add a picture", "Sign", () => imageInput.current?.click(), {
      keywords: "image logo photo",
      disabled: locked,
    });
    for (const kind of FORM_TOOLS) {
      add(
        `field-${kind}`,
        `Add ${articled(FIELD_KIND_NAMES[kind].toLowerCase())}`,
        "Fill",
        () => {
          if (!pickJob("fill")) {
            return;
          }
          if (formTool !== kind) {
            pickFormTool(kind);
          }
        },
        { keywords: "form field", disabled: locked },
      );
    }
    if (doc.info.form.fields > 0) {
      add(
        "flatten",
        "Flatten form",
        "Fill",
        () => {
          if (!pickJob("fill")) {
            return;
          }
          setFlattenDialog(true);
        },
        { keywords: "form fields lock", disabled: locked },
      );
    }
    add(
      "edit-text",
      "Edit text",
      "Edit",
      () => {
        if (!pickJob("edit")) {
          return;
        }
        if (!editingText) {
          pickEditText();
        }
      },
      { keywords: "typo change words", disabled: locked },
    );
    for (const id of JOB_TOOLS.edit ?? []) {
      add(`tool-${id}`, toolById(id).label, "Edit", () => withTool("edit", id), {
        disabled: locked,
      });
    }
    add("rotate-left", "Rotate pages left", "Pages", () => rotate(-90), {
      keywords: "turn anticlockwise counterclockwise",
      disabled: locked,
    });
    add("rotate-right", "Rotate pages right", "Pages", () => rotate(90), {
      keywords: "turn clockwise",
      disabled: locked,
    });
    add("delete-pages", "Delete pages", "Pages", deleteSelected, {
      keywords: "remove",
      disabled: locked || targets.length >= pageCount,
    });
    add("extract", "Extract pages", "Pages", extractSelected, {
      keywords: "save copy new pdf",
      disabled: locked,
    });
    add("move", "Move pages", "Pages", () => setMoveDialog(true), {
      keywords: "reorder order",
      disabled: locked || targets.length >= pageCount,
    });
    add("blank", "Insert a blank page", "Pages", insertBlank, {
      keywords: "add empty",
      disabled: locked,
    });
    add(
      "insert",
      "Insert a PDF",
      "Pages",
      () =>
        setPageDialog({
          kind: "insert",
          title: "Insert pages from a PDF",
          defaultPosition: "after",
        }),
      { keywords: "add pages", disabled: locked },
    );
    add(
      "merge",
      "Merge PDFs",
      "Pages",
      () => setPageDialog({ kind: "insert", title: "Merge PDFs", defaultPosition: "end" }),
      { keywords: "combine join", disabled: locked },
    );
    add("split", "Split", "Pages", () => setPageDialog({ kind: "split" }), {
      keywords: "separate break",
      disabled: locked,
    });
    add("compress", "Compress", "Pages", openCompress, {
      keywords: "smaller shrink reduce size",
      disabled: locked,
    });
    for (const id of JOB_TOOLS.protect ?? []) {
      add(`tool-${id}`, toolById(id).label, "Protect", () => withTool("protect", id), {
        keywords: "black out hide private",
        disabled: locked,
      });
    }
    if (doc.info.redactionMarks > 0) {
      add("apply-redactions", "Apply redactions", "Protect", () => setRedactDialog(true), {
        keywords: "black out remove",
        disabled: locked,
      });
    }
    add("password", "Password", "Protect", () => setPasswordDialog({}), {
      keywords: "lock encrypt protect permissions",
      disabled: locked,
    });
    add("find", "Find in document", "View", () => openFind(), { keywords: "search words text" });
    add("zoom-in", "Zoom in", "View", () => zoomBy(1), { keywords: "bigger larger" });
    add("zoom-out", "Zoom out", "View", () => zoomBy(-1), { keywords: "smaller" });
    add(
      "pages-list",
      sidebar ? "Hide the page list" : "Show the page list",
      "View",
      () => setSidebar((v) => !v),
      { keywords: "thumbnails sidebar" },
    );
    add("tour", "Show the tour", "Help", () => setTouring(true), { keywords: "tutorial help" });
  }
  add(
    "dark-pages",
    darkPages ? "Turn dark pages off" : "Turn dark pages on",
    "View",
    toggleDarkPages,
    {
      keywords: "dark night light text paper invert reading",
    },
  );
  add("theme", "Change the theme", "View", cycleTheme, { keywords: "dark light mode" });

  const jobIndex = JOBS.findIndex(([id]) => id === job);
  const jobLabel = JOBS[jobIndex]?.[2] ?? "Tools";

  const dock = doc && (
    <div className="dock" data-tour="dock" ref={dockRef}>
      <div key={job} className="dock-tray" role="toolbar" aria-label={jobLabel} id="pdfo-dock-tray">
        {job === "annotate" && (
          <>
            <button
              type="button"
              className="tool icon"
              disabled={locked}
              aria-pressed={selecting}
              aria-label="Select, move or delete annotations"
              title="Select, move or delete annotations"
              onClick={pickSelect}
            >
              <Icon name="select" />
            </button>
            <span className="divider" />
            {JOB_TOOLS.annotate?.map((id) => toolButton(id))}
            {toolOptions(JOB_TOOLS.annotate)}
          </>
        )}
        {job === "sign" && (
          <>
            <button
              type="button"
              className="tool"
              disabled={locked}
              onClick={openSignDialog}
              title="Draw, type or upload your signature, or sign with a digital ID"
            >
              Sign
            </button>
            <button
              type="button"
              className="tool"
              disabled={locked}
              onClick={() => setSignDialog("initials")}
              title="Add your initials"
            >
              Initials
            </button>
            <button
              type="button"
              className="tool"
              disabled={locked}
              onClick={addDate}
              title="Add today's date"
            >
              Date
            </button>
            <button
              type="button"
              className="tool"
              disabled={locked}
              onClick={() => setStampDialog(true)}
              title="Add a stamp such as Approved or Draft"
            >
              Stamp
            </button>
            <button
              type="button"
              className="tool"
              disabled={locked}
              onClick={() => imageInput.current?.click()}
              title="Add a picture, such as a logo or a photo (you can also drop one on the page)"
            >
              Image
            </button>
          </>
        )}
        {job === "fill" && (
          <>
            {FORM_TOOLS.map((kind) => (
              <button
                key={kind}
                type="button"
                className="tool"
                disabled={locked}
                aria-pressed={formTool === kind}
                // "Date field", so it isn't taken for the Sign job's Date (today's date).
                aria-label={kind === "date" ? "Date field" : undefined}
                title={`Add ${articled(FIELD_KIND_NAMES[kind].toLowerCase())}`}
                onClick={() => pickFormTool(kind)}
              >
                {FIELD_KIND_NAMES[kind]}
              </button>
            ))}
            <span className="divider" />
            <button
              type="button"
              className="tool"
              // Still enabled while picked, so it can be put down after deleting the last field.
              disabled={locked || (doc.info.form.fields === 0 && formTool !== "edit")}
              aria-pressed={formTool === "edit"}
              title="Change or delete a field"
              onClick={() => pickFormTool("edit")}
            >
              Edit fields
            </button>
            {doc.info.form.fields > 0 && (
              <button
                type="button"
                className="tool"
                disabled={locked}
                onClick={() => setFlattenDialog(true)}
                title="Turn the form's fields into ordinary page content"
              >
                Flatten form
              </button>
            )}
          </>
        )}
        {job === "edit" && (
          <>
            <button
              type="button"
              className="tool with-icon"
              disabled={locked}
              aria-pressed={editingText}
              title="Change text in the document: a line, or a whole paragraph"
              onClick={pickEditText}
            >
              <Icon name="editText" />
              <span className="tool-label">Edit text</span>
            </button>
            {editingText && (
              <button
                type="button"
                className="tool icon"
                onClick={() => setTextHelp(true)}
                aria-label="What can and can't be edited"
                title="What can and can't be edited"
              >
                <Icon name="help" />
              </button>
            )}
            <span className="divider" />
            {JOB_TOOLS.edit?.map((id) => toolButton(id, true))}
            <button
              type="button"
              className="tool"
              disabled={locked}
              onClick={() => imageInput.current?.click()}
              title="Add a picture, such as a logo or a photo (you can also drop one on the page)"
            >
              Image
            </button>
            {toolOptions(JOB_TOOLS.edit)}
          </>
        )}
        {job === "pages" && (
          <>
            <span className="page-target">
              {selection.pages.length > 1
                ? `${selection.pages.length} pages selected`
                : `Page ${(targets[0] as number) + 1}`}
            </span>
            <button
              type="button"
              className="tool icon"
              disabled={locked}
              onClick={() => rotate(-90)}
              aria-label="Rotate left"
              title="Rotate left"
            >
              <Icon name="rotateLeft" />
            </button>
            <button
              type="button"
              className="tool icon"
              disabled={locked}
              onClick={() => rotate(90)}
              aria-label="Rotate right"
              title="Rotate right"
            >
              <Icon name="rotateRight" />
            </button>
            <button
              type="button"
              className="tool"
              disabled={locked || targets.length >= pageCount}
              onClick={deleteSelected}
              title="Delete (Delete key in the page list)"
            >
              Delete
            </button>
            <button
              type="button"
              className="tool"
              disabled={locked}
              onClick={extractSelected}
              title="Save these pages as a new PDF"
            >
              Extract
            </button>
            <button
              type="button"
              className="tool"
              disabled={locked || targets.length >= pageCount}
              onClick={() => setMoveDialog(true)}
              title="Move these pages to another place in the document"
            >
              Move
            </button>
            <span className="divider" />
            <button
              type="button"
              className="tool"
              disabled={locked}
              onClick={insertBlank}
              title="Insert a blank page after these pages"
            >
              Blank page
            </button>
            <button
              type="button"
              className="tool"
              disabled={locked}
              onClick={() =>
                setPageDialog({
                  kind: "insert",
                  title: "Insert pages from a PDF",
                  defaultPosition: "after",
                })
              }
            >
              Insert PDF
            </button>
            <button
              type="button"
              className="tool"
              disabled={locked}
              onClick={() =>
                setPageDialog({ kind: "insert", title: "Merge PDFs", defaultPosition: "end" })
              }
              title="Add other PDFs to this one"
            >
              Merge
            </button>
            <button
              type="button"
              className="tool"
              disabled={locked}
              onClick={() => setPageDialog({ kind: "split" })}
              title="Split into separate PDFs"
            >
              Split
            </button>
            <span className="divider" />
            <button
              type="button"
              className="tool"
              disabled={locked}
              onClick={openCompress}
              title="Save a smaller copy of the file"
            >
              Compress
            </button>
          </>
        )}
        {job === "protect" && (
          <>
            {JOB_TOOLS.protect?.map((id) => toolButton(id, true))}
            {doc.info.redactionMarks > 0 && (
              <button
                type="button"
                className="tool redact-apply"
                disabled={locked}
                onClick={() => setRedactDialog(true)}
                title="Remove what's under the redaction marks for good"
              >
                Apply redactions ({doc.info.redactionMarks})
              </button>
            )}
            <span className="divider" />
            <button
              type="button"
              className="tool with-icon"
              disabled={locked}
              onClick={() => setPasswordDialog({})}
              title="Protect the file with a password, or limit what people can do with it"
            >
              <Icon name="lock" />
              <span className="tool-label">
                {doc.info.security.encrypted || doc.info.security.pending === "protect"
                  ? "Password (on)"
                  : "Password"}
              </span>
            </button>
            {toolOptions(JOB_TOOLS.protect)}
          </>
        )}
      </div>
      <div
        className="dock-jobs"
        role="tablist"
        aria-label="Jobs"
        style={{ "--job": jobIndex } as CSSProperties}
      >
        <span className="dock-pill" aria-hidden="true" />
        {JOBS.map(([id, name], index) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`pdfo-job-${id}`}
            aria-selected={job === id}
            aria-controls="pdfo-dock-tray"
            tabIndex={job === id ? 0 : -1}
            className="dock-job"
            data-tip={JOB_TIPS[id]}
            onClick={() => pickJob(id)}
            onKeyDown={(e) => {
              const n = tabKey(e, index, JOBS.length);
              const to = n === null ? undefined : JOBS[n];
              if (!to) {
                return;
              }
              e.preventDefault();
              pickJob(to[0]);
              document.getElementById(`pdfo-job-${to[0]}`)?.focus();
            }}
          >
            {name}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <div className="app" data-recovery-checked={recoveryChecked}>
      <a className="skip-link" href={doc ? "#pdfo-document" : "#pdfo-main"}>
        {doc ? "Skip to the document" : "Skip to the main content"}
      </a>
      <header className="app-header">
        <div className="toolbar" role="toolbar" aria-label="Document">
          <div className="bar-start">
            {doc && (
              <button
                type="button"
                className="tool icon"
                aria-pressed={sidebar}
                aria-controls={sidebar ? "pdfo-thumbs" : undefined}
                onClick={() => setSidebar((s) => !s)}
                aria-label="Pages"
                title="Show or hide page thumbnails"
              >
                <Icon name="sidebar" />
              </button>
            )}
            <h1 className="brand">
              <Octopus />
              <span className={doc ? "visually-hidden" : undefined}>PDFoctopus</span>
            </h1>
            {doc && (
              <p className="doc-title">
                <span className="doc-name" title={doc.fileName}>
                  {doc.fileName}
                </span>
                <span className="doc-state" aria-hidden="true">
                  {dirty ? "Unsaved changes" : "No unsaved changes"}
                </span>
              </p>
            )}
          </div>
          <div className="bar-end">
            <button
              type="button"
              className={doc ? "find-action" : "tool icon"}
              data-tour="actions"
              disabled={drafting || textDraft !== null}
              onClick={() => setCommandsOpen(true)}
              // With the words showing, they are its name (the shortcut is shown, not read).
              aria-label={doc ? undefined : "Find an action"}
              title="Every tool in one search: type what you want to do"
              aria-keyshortcuts="Control+K Meta+K"
            >
              <Icon name="search" size={18} />
              {doc && (
                <>
                  <span className="find-action-text">Find an action</span>
                  <span className="find-action-keys" aria-hidden="true">
                    {MAC ? "⌘K" : "Ctrl K"}
                  </span>
                </>
              )}
            </button>
            {doc && (
              <button
                type="button"
                className="tool icon"
                disabled={locked || !history.canUndo}
                onClick={() => undoOrRedo("undo")}
                aria-keyshortcuts="Control+Z"
                aria-label={history.undoLabel ? `Undo ${history.undoLabel}` : "Undo"}
                title={history.undoLabel ? `Undo ${history.undoLabel}` : "Nothing to undo"}
              >
                <Icon name="undo" />
              </button>
            )}
            {/* On wide screens these sit in the bar; on narrow ones they're under More. */}
            {doc && (
              <span className="wide-bar">
                <button
                  type="button"
                  className="tool icon"
                  disabled={locked || !history.canRedo}
                  onClick={() => undoOrRedo("redo")}
                  aria-keyshortcuts="Control+Y"
                  aria-label={history.redoLabel ? `Redo ${history.redoLabel}` : "Redo"}
                  title={history.redoLabel ? `Redo ${history.redoLabel}` : "Nothing to redo"}
                >
                  <Icon name="redo" />
                </button>
                <button
                  type="button"
                  className="tool icon theme-toggle"
                  onClick={cycleTheme}
                  title="Switch between light, dark and your system's setting"
                  aria-label={`Theme: ${THEME_LABEL[theme]}. Click to change.`}
                >
                  <Icon name={THEME_ICON[theme]} />
                </button>
                <button
                  type="button"
                  className="tool icon"
                  onClick={() => setTouring(true)}
                  aria-label="Show the tour"
                  title="A short walk through the app"
                >
                  <Icon name="help" />
                </button>
              </span>
            )}
            {doc ? (
              <>
                <div className="menu" ref={fileMenuRef}>
                  <button
                    type="button"
                    className="tool icon menu-button"
                    aria-label="More"
                    title="Open, New, Save as, Export and Properties"
                    aria-expanded={fileMenu}
                    aria-controls={fileMenu ? "pdfo-file-menu" : undefined}
                    onClick={() => setFileMenu((m) => !m)}
                  >
                    <Icon name="more" />
                  </button>
                  {fileMenu && (
                    <div id="pdfo-file-menu" className="menu-list">
                      <p className="menu-head">File</p>
                      <button
                        type="button"
                        className="tool"
                        disabled={busy}
                        onClick={() => fromMenu(() => chooseFile())}
                        aria-keyshortcuts="Control+O"
                      >
                        Open
                      </button>
                      <button
                        type="button"
                        className="tool"
                        disabled={busy}
                        onClick={() => fromMenu(() => setCreateDialog({}))}
                        title="Make a new PDF: blank pages, pictures, or text"
                      >
                        New
                      </button>
                      <button
                        type="button"
                        className="tool"
                        disabled={locked}
                        onClick={() => fromMenu(() => onSave(true))}
                        title="Save a copy under a new name"
                        aria-keyshortcuts="Control+Shift+S"
                      >
                        Save as
                      </button>
                      <button
                        type="button"
                        className="tool"
                        disabled={locked}
                        onClick={() => fromMenu(() => setExportDialog({}))}
                        title="Save pages as pictures, SVG drawings, text, a web page or a Word document"
                      >
                        Export
                      </button>
                      <button
                        type="button"
                        className="tool"
                        onClick={() => fromMenu(() => setShowProperties(true))}
                      >
                        Properties
                      </button>
                      <div className="narrow-only">
                        <p className="menu-head">Edit and view</p>
                        <button
                          type="button"
                          className="tool"
                          disabled={locked || !history.canRedo}
                          onClick={() => fromMenu(() => undoOrRedo("redo"))}
                          aria-keyshortcuts="Control+Y"
                          title={
                            history.redoLabel ? `Redo ${history.redoLabel}` : "Nothing to redo"
                          }
                        >
                          Redo
                        </button>
                        <button
                          type="button"
                          className="tool"
                          onClick={() => fromMenu(openFind)}
                          aria-keyshortcuts="Control+F"
                        >
                          Find in document
                        </button>
                        <button
                          type="button"
                          className="tool"
                          onClick={() => fromMenu(toggleDarkPages)}
                          aria-pressed={darkPages}
                          aria-keyshortcuts="Control+Shift+L Meta+Shift+L"
                          title="Light text on dark paper. Only changes how pages look here"
                        >
                          Dark pages
                        </button>
                        <button
                          type="button"
                          className="tool"
                          onClick={() => fromMenu(cycleTheme)}
                          title="Switch between light, dark and your system's setting"
                        >
                          Theme: {THEME_LABEL[theme]}
                        </button>
                        <p className="menu-head">Help</p>
                        <button
                          type="button"
                          className="tool"
                          onClick={() => fromMenu(() => setTouring(true))}
                        >
                          Show the tour
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  className="button save-button"
                  data-tour="save"
                  disabled={locked}
                  onClick={() => onSave(false)}
                  title="Save your changes to the file"
                  aria-keyshortcuts="Control+S"
                >
                  Save
                  {dirty && (
                    <span className="unsaved-dot">
                      <span aria-hidden="true">•</span>
                      <span className="visually-hidden">(unsaved changes)</span>
                    </span>
                  )}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="tool icon theme-toggle"
                  onClick={cycleTheme}
                  title="Switch between light, dark and your system's setting"
                  aria-label={`Theme: ${THEME_LABEL[theme]}. Click to change.`}
                >
                  <Icon name={THEME_ICON[theme]} />
                </button>
                {openButton}
              </>
            )}
          </div>
        </div>
        {fileInputEl}
        {doc && (
          <input
            ref={imageInput}
            className="visually-hidden"
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) {
                void placePicture(file);
              }
            }}
          />
        )}
      </header>

      {/* Always there, even when empty, so screen readers notice when a message appears. */}
      <div
        className={
          engine.status !== "ready" ||
          updateReady ||
          recoverable.length > 0 ||
          updateMessage(desktopUpdate)
            ? "notices"
            : "notices empty"
        }
      >
        {engine.status === "loading" && (
          <div className="engine-loading">
            <progress
              value={progress?.total ? Math.min(progress.loaded, progress.total) : undefined}
              max={progress?.total ?? undefined}
              aria-label="PDF engine download"
            />
            <span className="status">{formatProgress(progress)}</span>
          </div>
        )}
        {engine.status === "failed" && (
          <div className="engine-loading" role="alert">
            <span className="status" title={engine.message}>
              {engineLoadMessage(offline)}
            </span>
            <button type="button" className="button secondary" onClick={startEngine}>
              Try again
            </button>
          </div>
        )}
        <p className="visually-hidden" aria-live="polite" aria-atomic="true">
          {announcement}
        </p>
        {recoverable[0] && (
          <RecoveryNotice
            record={recoverable[0]}
            onRestore={() => void restoreRecovered(recoverable[0] as RecoveryRecord)}
            onDiscard={() => void discardRecovered(recoverable[0] as RecoveryRecord)}
          />
        )}
        {/* A polite live region of its own (always in the page, like the status line), so the
            update is announced without interrupting, and doesn't replace other messages. */}
        <div className="update-notice">
          <p className="status" aria-live="polite" aria-atomic="true">
            {updateReady ? "A new version of PDFoctopus is ready. Reload the page to update." : ""}
          </p>
          {updateReady && (
            <button type="button" className="button secondary" onClick={updateNow}>
              Reload now
            </button>
          )}
        </div>
        {/* Desktop updates: the same kind of polite notice. Only the desktop app gets here,
            and only once its build can update (desktopUpdate.ts). */}
        <div className="update-notice">
          {/* Announced once per step: the download's progress is the bar, not this text. */}
          <p className="status" aria-live="polite" aria-atomic="true">
            {updateAnnouncement(desktopUpdate)}
          </p>
          {desktopUpdate.kind === "downloading" && (
            <progress
              // Without a known size the bar just shows that something is happening.
              value={desktopUpdate.total ? desktopUpdate.done : undefined}
              max={desktopUpdate.total || undefined}
              aria-label="Update download"
            />
          )}
          {desktopUpdate.kind === "ask" && (
            <>
              <button
                type="button"
                className="button secondary"
                onClick={() => chooseUpdateChecks(true)}
              >
                Yes, look for updates
              </button>
              <button
                type="button"
                className="button secondary"
                onClick={() => chooseUpdateChecks(false)}
              >
                No
              </button>
            </>
          )}
          {desktopUpdate.kind === "available" && (
            <>
              <button type="button" className="button secondary" onClick={installUpdate}>
                Download and install
              </button>
              <button
                type="button"
                className="button secondary"
                onClick={() => void updater.current?.dismiss()}
              >
                Not now
              </button>
              {desktopUpdate.update.notes && (
                <details className="update-notes">
                  <summary>What's new</summary>
                  <ReleaseNotes markdown={desktopUpdate.update.notes} />
                </details>
              )}
            </>
          )}
          {desktopUpdate.kind === "downloaded" && (
            <>
              <button type="button" className="button secondary" onClick={installUpdate}>
                Install now
              </button>
              <button
                type="button"
                className="button secondary"
                onClick={() => void updater.current?.dismiss()}
              >
                Not now
              </button>
            </>
          )}
          {(desktopUpdate.kind === "latest" || desktopUpdate.kind === "failed") && (
            <button
              type="button"
              className="button secondary"
              onClick={() => void updater.current?.dismiss()}
            >
              OK
            </button>
          )}
        </div>
      </div>

      {doc && signatures && (
        <SignatureBanner state={signatures} onShow={() => setShowSignatures(true)} />
      )}

      {/* After the signature bar, so a message never covers its button. */}
      <div className="toast-place">
        <Toast message={statusMessage} />
      </div>

      <main className={doc ? "app-main" : "app-main empty"} id="pdfo-main" tabIndex={-1}>
        {doc ? (
          // Keyed by document, so a newly opened file starts with fresh views and caches.
          <div className="workspace" key={doc.id}>
            {sidebar && (
              <Thumbnails
                pages={doc.info.pages}
                labels={doc.info.labels}
                renderer={doc.renderer}
                dark={darkPages}
                current={page}
                selected={selection.pages}
                onClickPage={onThumbClick}
                onMovePages={locked ? undefined : movePages}
                onShowPage={goToPage}
                onKeyDown={(e) => {
                  const mod = e.ctrlKey || e.metaKey;
                  if (e.key === "Delete" || e.key === "Backspace") {
                    e.preventDefault();
                    if (!locked && targets.length < pageCount) {
                      deleteSelected();
                    }
                  } else if (mod && e.key.toLowerCase() === "a") {
                    e.preventDefault();
                    setSelection(selectAll(pageCount));
                  } else if (e.key === "Escape") {
                    setSelection(EMPTY_SELECTION);
                  }
                }}
              />
            )}
            <div className="view-area">
              <div className="view-pill" role="toolbar" aria-label="View">
                <button
                  type="button"
                  className="tool icon"
                  onClick={() => goToPage(page - 1)}
                  disabled={page === 0}
                  aria-label="Previous page"
                  title="Previous page"
                >
                  <Icon name="prev" />
                </button>
                <form
                  className="page-nav"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const n = Number.parseInt(pageInput, 10);
                    if (Number.isFinite(n)) {
                      goToPage(n - 1);
                    } else {
                      setPageInput(String(page + 1));
                    }
                  }}
                >
                  <input
                    aria-label="Page number"
                    inputMode="numeric"
                    value={pageInput}
                    onChange={(e) => setPageInput(e.target.value)}
                    onBlur={() => setPageInput(String(page + 1))}
                    size={Math.max(2, String(pageCount).length)}
                  />
                  <span>
                    <span className="visually-hidden">of </span>
                    <span aria-hidden="true">/ </span>
                    {pageCount}
                    {label ? ` (${label})` : ""}
                  </span>
                </form>
                <button
                  type="button"
                  className="tool icon"
                  onClick={() => goToPage(page + 1)}
                  disabled={page >= pageCount - 1}
                  aria-label="Next page"
                  title="Next page"
                >
                  <Icon name="next" />
                </button>
                <span className="divider wide-only" />
                <button
                  type="button"
                  className="tool icon wide-only"
                  onClick={() => zoomBy(-1)}
                  aria-label="Zoom out"
                  title="Zoom out (Ctrl+-)"
                  aria-keyshortcuts="Control+-"
                >
                  <Icon name="minus" />
                </button>
                <select
                  aria-label="Zoom"
                  value={zoomValue}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === "fit-width" || v === "fit-page") {
                      setZoom({ mode: v, scale });
                    } else if (v !== "custom") {
                      setZoom({ mode: "custom", scale: percentToScale(Number(v)) });
                    }
                  }}
                >
                  <option value="fit-width">Fit width</option>
                  <option value="fit-page">Fit page</option>
                  <option value="custom" hidden>
                    {percent}%
                  </option>
                  {ZOOM_PRESETS.map((p) => (
                    <option key={p} value={p}>
                      {p}%
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="tool icon wide-only"
                  onClick={() => zoomBy(1)}
                  aria-label="Zoom in"
                  title="Zoom in (Ctrl++)"
                  aria-keyshortcuts="Control++"
                >
                  <Icon name="plus" />
                </button>
                <button
                  type="button"
                  className="tool icon wide-only"
                  onClick={toggleDarkPages}
                  aria-label="Dark pages"
                  aria-pressed={darkPages}
                  title="Dark pages: light text on dark paper (Ctrl+Shift+L)"
                  aria-keyshortcuts="Control+Shift+L Meta+Shift+L"
                >
                  <Icon name="moon" />
                </button>
                <span className="divider" />
                {findOpen ? (
                  <form
                    className="search"
                    data-tour="search"
                    aria-label="Find in document"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void runSearch(1);
                    }}
                  >
                    <input
                      ref={searchInput}
                      type="search"
                      placeholder="Find in document"
                      aria-label="Find in document"
                      aria-keyshortcuts="Control+F"
                      value={query}
                      onChange={(e) => {
                        if (e.target.value === "") {
                          clearSearch();
                          return;
                        }
                        setQuery(e.target.value);
                        // The text changed: a search still running is for the old text.
                        if (searching) {
                          searchGeneration.current++;
                          setSearching(false);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          // Escape clears the box; a second Escape puts it away.
                          if (query) {
                            clearSearch();
                          } else {
                            closeFind();
                          }
                        } else if (e.key === "Enter" && e.shiftKey) {
                          e.preventDefault();
                          void runSearch(-1);
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="tool icon"
                      onClick={() => void runSearch(-1)}
                      disabled={!query.trim()}
                      aria-label="Previous match"
                      title="Previous match (Shift+Enter)"
                    >
                      ↑
                    </button>
                    <button
                      type="submit"
                      className="tool icon"
                      disabled={!query.trim()}
                      aria-label="Next match"
                      title="Next match (Enter)"
                    >
                      ↓
                    </button>
                    <span className="search-count" aria-live="polite" aria-atomic="true">
                      {searching ? (
                        "Searching…"
                      ) : searched === null ? (
                        ""
                      ) : hits.length ? (
                        <>
                          <span className="visually-hidden">Match </span>
                          {`${currentHit + 1} of ${hits.length}${truncated ? "+" : ""}`}
                        </>
                      ) : (
                        "No matches"
                      )}
                    </span>
                    {/* Only for the search shown: not for results of an earlier one after the box changed. */}
                    {hits.length > 0 && !searching && query.trim() === searched && (
                      <button
                        type="button"
                        className="tool"
                        disabled={locked}
                        onClick={redactSearchHits}
                        title={
                          truncated
                            ? "Too many matches to mark them all: search for something more specific"
                            : "Mark every match for redaction"
                        }
                      >
                        Redact all
                      </button>
                    )}
                    <div className="menu" ref={patternMenuRef}>
                      <button
                        type="button"
                        className="tool menu-button"
                        disabled={locked}
                        aria-expanded={patternMenu}
                        aria-haspopup="true"
                        aria-controls={patternMenu ? "pdfo-pattern-menu" : undefined}
                        onClick={() => setPatternMenu((m) => !m)}
                        title="Mark every email address, phone number, IBAN, card number, date or web address"
                      >
                        Patterns
                      </button>
                      {patternMenu && (
                        <div id="pdfo-pattern-menu" className="menu-list">
                          <p className="menu-head">Mark every…</p>
                          {PATTERNS.map((p) => (
                            <button
                              key={p.kind}
                              type="button"
                              className="tool"
                              title={p.hint}
                              onClick={() => redactByPattern(p.kind)}
                            >
                              {p.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      className="tool icon"
                      onClick={closeFind}
                      aria-label="Close find"
                    >
                      <Icon name="close" size={16} />
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    className="tool icon"
                    data-tour="search"
                    onClick={openFind}
                    aria-label="Find in document"
                    aria-keyshortcuts="Control+F"
                    title="Find words in this PDF"
                  >
                    <Icon name="search" />
                  </button>
                )}
              </div>
              <Viewer
                ref={viewer}
                id="pdfo-document"
                pages={doc.info.pages}
                labels={doc.info.labels}
                renderer={doc.renderer}
                dark={darkPages}
                zoom={zoom}
                onZoomChange={setZoom}
                onScaleChange={setScale}
                onCurrentPageChange={onCurrentPageChange}
                hits={hits}
                currentHit={currentHit}
                onPageClick={pending && !busy ? movePendingTo : undefined}
                // A draft, or the selection (so it stays up to date), keeps its page loaded.
                keepPage={draftPage ?? formDraftPage ?? selectedAnnot?.page ?? textDraft?.page}
                renderPageOverlay={(index, viewScale) => {
                  const size = doc.info.pages[index] ?? { width: 1, height: 1 };
                  if (pending) {
                    return pending.page === index ? (
                      <Placement
                        rect={pending.rect}
                        page={size}
                        scale={viewScale}
                        imageUrl={pending.image.dataUrl}
                        noun={STAMP_NOUN[pending.kind]}
                        busy={busy}
                        onChange={(rect) => setPending((p) => (p ? { ...p, rect } : p))}
                        onApply={applyPending}
                        onCancel={cancelPending}
                      />
                    ) : null;
                  }
                  if (editingText) {
                    return (
                      <TextEditLayer
                        key={`${editVersion}:${index}`}
                        scale={viewScale}
                        busy={busy}
                        list={() => getClient().listTextLines(index)}
                        editing={textDraft?.page === index ? textDraft : null}
                        onEditingChange={(draft) =>
                          setTextDraft(draft ? { ...draft, page: index } : null)
                        }
                        onEdit={(line, text, signed, paragraph, flow) =>
                          editText(index, line, text, signed, paragraph, flow)
                        }
                        onEditParagraph={(paragraph, line, text, signed) =>
                          editParagraphText(index, paragraph, line, text, signed)
                        }
                        onExplain={(reason) => setStatus(reason ?? "This text can't be edited.")}
                      />
                    );
                  }
                  if (selecting) {
                    return (
                      <SelectLayer
                        key={`${editVersion}:${index}`}
                        pageIndex={index}
                        page={size}
                        scale={viewScale}
                        busy={busy}
                        blocked={drafting && draftPage !== index}
                        selectedId={
                          selectedAnnot?.page === index ? selectedAnnot.annotation.id : null
                        }
                        list={() => getClient().listAnnotations(index)}
                        onSelect={(a) => selectAnnotation(index, a)}
                        onRefresh={(annotation) => setSelectedAnnot({ page: index, annotation })}
                        onEdit={(a, change) => editAnnotation(index, a, change)}
                        onDelete={(a) => deleteAnnotation(index, a)}
                        onDetails={(a) => {
                          setSelectedAnnot({ page: index, annotation: a });
                          setDetails(true);
                        }}
                        onDraftChange={setDraftPage}
                      />
                    );
                  }
                  if (formTool === "edit") {
                    return (
                      <FieldEditLayer
                        key={`${editVersion}:${index}`}
                        scale={viewScale}
                        busy={busy}
                        list={() => getClient().listFields(index)}
                        onPick={(field) => setFieldDialog({ mode: "edit", page: index, field })}
                      />
                    );
                  }
                  if (formTool) {
                    return (
                      <FieldDrawLayer
                        kind={formTool}
                        pageIndex={index}
                        centre={() => viewer.current?.visibleCentre(index) ?? null}
                        page={size}
                        scale={viewScale}
                        busy={busy}
                        onDraw={(rect) => openAddDialog(formTool, index, rect)}
                      />
                    );
                  }
                  if (!tool) {
                    if (doc.info.form.fields === 0) {
                      return null;
                    }
                    return (
                      <FormLayer
                        key={`${editVersion}:${index}`}
                        pageIndex={index}
                        scale={viewScale}
                        busy={busy || drafting}
                        list={() => getClient().listFields(index)}
                        onSet={(field, value) => setField(index, field, value)}
                        onDraft={(field, value) => setFormDraftValue(index, field, value)}
                        focusId={focusedField}
                        onFocusField={setFocusedField}
                      />
                    );
                  }
                  const picked = toolById(tool);
                  return (
                    <AnnotateLayer
                      // A fresh layer after every edit, so nothing half-done carries over to
                      // whatever page now has this index.
                      key={`${editVersion}:${index}`}
                      pageIndex={index}
                      page={size}
                      scale={viewScale}
                      tool={picked}
                      color={toolColors[tool] ?? picked.defaultColor}
                      width={lineWidth}
                      busy={busy}
                      selectText={(from, to) => getClient().selectText(index, from, to)}
                      onCommit={addAnnotation}
                      onDraftChange={setDraftPage}
                      blocked={drafting && draftPage !== index}
                      centre={() => {
                        const at = viewer.current?.visibleCentre(index);
                        return at ? [at.x, at.y] : null;
                      }}
                    />
                  );
                }}
              />
            </div>
          </div>
        ) : (
          <div className="start">
            <h2 className="start-title">
              What do you <em>want to do?</em>
            </h2>
            <button
              type="button"
              className="start-drop"
              disabled={busy}
              onClick={() => chooseFile()}
            >
              <span className="start-paper" aria-hidden="true">
                <span />
                <span />
              </span>
              <span className="start-drop-title">Drop a PDF here</span>
              <span className="start-drop-line">or click to choose one.</span>
            </button>
            <ul className="start-jobs" aria-label="Start with a job">
              {START_JOBS.map(([id, icon, name, line]) => (
                <li key={id}>
                  <button
                    type="button"
                    className="start-chip"
                    disabled={busy}
                    onClick={() => chooseFile(id)}
                    data-tip={line}
                  >
                    <Icon name={icon} size={18} />
                    {name}
                  </button>
                </li>
              ))}
            </ul>
            <button
              type="button"
              className="link-button start-new"
              disabled={busy}
              onClick={() => setCreateDialog({})}
            >
              Make a new PDF
            </button>
            {isTauri() && canConvertOffice(officeApps) && (
              <p className="status">
                Word, Excel and PowerPoint files are converted to PDF with the Microsoft Office on
                this PC.
              </p>
            )}
          </div>
        )}
        {doc && details && selectedAnnot && (
          <Details
            key={`${selectedAnnot.page}-${selectedAnnot.annotation.id}`}
            annotation={selectedAnnot.annotation}
            page={selectedAnnot.page}
            busy={busy}
            onEdit={(change) =>
              editAnnotation(selectedAnnot.page, selectedAnnot.annotation, change)
            }
            onDelete={() => deleteAnnotation(selectedAnnot.page, selectedAnnot.annotation)}
            onClose={() => {
              setDetails(false);
              document.querySelector<HTMLElement>(".pdfo-selection-box")?.focus();
            }}
          />
        )}
        {doc && dock}
        {stuck && doc && (
          <LazyBoundary onError={notStuck}>
            <Suspense fallback={null}>
              <StuckHelp
                job={job}
                onFind={() => {
                  notStuck();
                  setCommandsOpen(true);
                }}
                onTour={() => {
                  notStuck();
                  setTouring(true);
                }}
                onClose={notStuck}
              />
            </Suspense>
          </LazyBoundary>
        )}
      </main>
      {touring && doc && (
        <LazyBoundary
          onError={() => {
            setTouring(false);
            setAlert("Could not load the tour. Check your connection and try again.");
          }}
        >
          <Suspense fallback={null}>
            <Tour onClose={() => setTouring(false)} />
          </Suspense>
        </LazyBoundary>
      )}
      {commandsOpen && <Commands commands={commands} onClose={() => setCommandsOpen(false)} />}
      <Tips />

      {dragging && (
        <div className="drop-overlay" aria-hidden="true">
          {dropHint(openable, !!dropPictureRef.current)}
        </div>
      )}

      {converting && (
        <ConvertingDialog
          fileName={converting.fileName}
          app={converting.app}
          server={converting.server}
          onCancel={() => officeConversion.current?.cancel()}
        />
      )}

      {consent && (
        <ConsentDialog
          request={consent.request}
          onAccept={() => consent.resolve(true)}
          onCancel={() => consent.resolve(false)}
        />
      )}

      {passwordPrompt && (
        <PasswordDialog
          fileName={passwordPrompt.fileName}
          onSubmit={async (password) => {
            try {
              const info = await getClient().authenticate(password);
              if (info) {
                passwordPrompt.resolve(info);
              }
              return info !== null;
            } catch (err) {
              reportError("unlock this file", err);
              passwordPrompt.resolve("failed");
              return true;
            }
          }}
          onCancel={() => passwordPrompt.resolve(null)}
        />
      )}

      {createDialog && (
        <CreateDialog
          busy={busy}
          error={createDialog.error}
          onCreate={(spec, name) => void createNow(spec, name)}
          onCancel={() => setCreateDialog(undefined)}
        />
      )}
      {compressDialog && doc && (
        <LazyBoundary
          onError={(err) => {
            CompressDialog = lazy(loadCompressDialog);
            closeCompress();
            setAlert(
              `Could not open Compress: ${messageOf(err)}. Check your connection and try again. ` +
                "Your document is unchanged.",
            );
          }}
        >
          <Suspense fallback={null}>
            <CompressDialog
              sizeNow={doc.fileSize}
              edited={dirty}
              breakdown={compressDialog.breakdown}
              outcome={compressDialog.outcome}
              error={compressDialog.error}
              busy={busy}
              onCompress={compressNow}
              onStop={() => compressAbort.current?.abort()}
              searching={compressSearching}
              onSave={saveCompressed}
              onClose={closeCompress}
            />
          </Suspense>
        </LazyBoundary>
      )}
      {exportDialog && doc && (
        <ExportDialog
          fileName={doc.fileName}
          pageCount={doc.info.pageCount}
          current={page}
          selected={selection.pages}
          progress={exportDialog.progress}
          error={exportDialog.error}
          onExport={exportNow}
          onExportWord={exportWord}
          onStop={() => {
            exportStop.current = true;
          }}
          onClose={() => setExportDialog(undefined)}
        />
      )}
      {passwordDialog && doc && (
        <LazyBoundary
          onError={(err) => {
            SecurityDialog = lazy(loadSecurityDialog);
            setPasswordDialog(undefined);
            setAlert(
              `Could not open Password: ${messageOf(err)}. Check your connection and try again. ` +
                "Your document is unchanged.",
            );
          }}
        >
          <Suspense fallback={null}>
            <SecurityDialog
              security={doc.info.security}
              error={passwordDialog.error}
              busy={busy}
              onProtect={protectNow}
              onRemove={removePasswordNow}
              onUnlock={unlockPermissionsNow}
              onCancel={() => setPasswordDialog(undefined)}
            />
          </Suspense>
        </LazyBoundary>
      )}
      {showSignatures && doc && signatures && (
        <SignaturesDialog
          state={signatures}
          // Changes since the file was opened or signed (signing starts a new history).
          edited={history.canUndo}
          onClose={() => setShowSignatures(false)}
        />
      )}
      {showProperties && doc && (
        <PropertiesDialog
          fileName={doc.fileName}
          fileSize={doc.fileSize}
          info={doc.info}
          onClose={() => setShowProperties(false)}
        />
      )}

      {pageDialog?.kind === "split" && doc && (
        <SplitDialog
          pageCount={pageCount}
          initialRanges={selection.pages.length ? formatRanges(selection.pages) : ""}
          onSplit={split}
          onCancel={() => setPageDialog(undefined)}
        />
      )}

      {pageDialog?.kind === "insert" && doc && (
        <InsertPdfDialog
          title={pageDialog.title}
          defaultPosition={pageDialog.defaultPosition}
          error={pageDialog.error}
          needsPasswords={pageDialog.needsPasswords}
          busy={busy}
          onInsert={(files, position) => void insertPdfs(files, position)}
          onCancel={() => setPageDialog(undefined)}
        />
      )}

      {moveDialog && doc && (
        <MovePagesDialog
          pageCount={pageCount}
          pages={targets}
          onMove={(to) => {
            setMoveDialog(false);
            movePagesTo([...targets], to);
          }}
          onCancel={() => setMoveDialog(false)}
        />
      )}

      {redactDialog && doc && (
        <RedactDialog
          marks={doc.info.redactionMarks}
          onApply={applyRedactionsNow}
          onCancel={() => setRedactDialog(false)}
        />
      )}
      {textHelp && <TextEditHelp onClose={() => setTextHelp(false)} />}
      {textConfirm && (
        <TextEditConfirm
          warnings={textConfirm.warnings}
          title={textConfirm.title}
          applyLabel={textConfirm.applyLabel}
          switchLabel={textConfirm.switchLabel}
          onApply={() => textConfirm.answer(true)}
          onSwitch={() => textConfirm.answer("switch")}
          onCancel={() => textConfirm.answer(false)}
        />
      )}
      {fieldDialog?.mode === "add" && doc && (
        <FieldDialog
          // A fresh dialog for each box drawn.
          key={`add:${fieldDialog.page}:${fieldDialog.rect.join(",")}`}
          mode="add"
          kind={fieldDialog.kind}
          suggestedName={fieldDialog.suggestedName}
          suggestedValue={`Choice${(doc.info.form.fields ?? 0) + 1}`}
          error={fieldDialog.error}
          busy={busy}
          onSubmit={addFieldNow}
          onCancel={() => setFieldDialog(undefined)}
        />
      )}
      {fieldDialog?.mode === "edit" && doc && (
        <FieldDialog
          key={`edit:${fieldDialog.field.id}`}
          mode="edit"
          field={fieldDialog.field}
          error={fieldDialog.error}
          busy={busy}
          onSubmit={saveFieldNow}
          onDelete={deleteFieldNow}
          onCancel={() => setFieldDialog(undefined)}
        />
      )}
      {flattenDialog && doc && (
        <FlattenDialog onFlatten={flattenFormNow} onCancel={() => setFlattenDialog(false)} />
      )}
      {stampDialog && doc && (
        <LazyBoundary
          onError={(err) => {
            StampDialog = lazy(loadStampDialog);
            setStampDialog(false);
            setAlert(
              `Could not open Stamp: ${messageOf(err)}. Check your connection and try again. ` +
                "Your document is unchanged.",
            );
          }}
        >
          <Suspense fallback={null}>
            <StampDialog
              onPlace={(chosen) => {
                setStampDialog(false);
                startPlacing("stamp", chosen.image, undefined, {
                  text: chosen.text,
                  detail: chosen.detail,
                  color: chosen.color,
                });
              }}
              onCancel={() => setStampDialog(false)}
            />
          </Suspense>
        </LazyBoundary>
      )}
      {signDialog && doc && (
        <SignDialog
          // A fresh dialog for each kind, so a drawn signature isn't offered as initials.
          key={signDialog}
          kind={signDialog}
          onUse={(image) => {
            const kind = signDialog;
            setSignDialog(undefined);
            startPlacing(kind, image);
          }}
          onCancel={() => setSignDialog(undefined)}
          signatureFields={emptySignatureFields}
          onCertificate={chooseCertificate}
        />
      )}

      <Footer>
        {updatesAvailable && (
          <span className="footer-updates">
            <label>
              <input
                type="checkbox"
                checked={checkAtStart}
                onChange={(e) => chooseUpdateChecks(e.currentTarget.checked)}
              />{" "}
              Look for updates at start
            </label>
            <button
              type="button"
              className="link-button"
              disabled={
                desktopUpdate.kind === "checking" ||
                desktopUpdate.kind === "downloading" ||
                desktopUpdate.kind === "installing"
              }
              onClick={() => void updater.current?.checkNow()}
            >
              Check for updates
            </button>
          </span>
        )}
      </Footer>
    </div>
  );
}
