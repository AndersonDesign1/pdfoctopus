// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Web Worker that owns the MuPDF engine, so heavy PDF work never blocks the UI.
//
// The message handler is registered synchronously, and MuPDF is loaded lazily with a
// dynamic import. MuPDF initialises its WebAssembly with a top-level await, so a static
// import would delay the handler and messages sent in the meantime could be lost.

import type { Engine } from "./engine/engine";
import { EngineLoadError, errorCode, errorMessage } from "./errors";
import { withWasmProgress } from "./loadProgress";
import type {
  LoadProgress,
  RequestType,
  WorkerMessage,
  WorkerRequest,
  WorkerSuccess,
} from "./protocol";
import type { WordWriter } from "./word";

/**
 * Uncompressed size of MuPDF's .wasm file, injected by the app's bundler (see
 * apps/web/vite.config.ts). Used for the progress bar when the server compresses the file
 * and so doesn't send a usable Content-Length.
 */
declare const __MUPDF_WASM_SIZE__: number | undefined;
const WASM_SIZE = typeof __MUPDF_WASM_SIZE__ === "number" ? __MUPDF_WASM_SIZE__ : null;

// The minimal worker-scope API we use. Typed here so the shared TypeScript config
// doesn't need to mix the DOM and WebWorker libraries.
interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerMessage, transfer: Transferable[]): void;
  fetch: typeof fetch;
}
const scope = self as unknown as WorkerScope;

let enginePromise: Promise<Engine> | undefined;

/** MuPDF's WebAssembly memory, found while it loads (see `captureMemory`). */
let wasmMemory: WebAssembly.Memory | null = null;
/** The memory size last reported to the client. */
let reportedMemory = 0;

/**
 * Note MuPDF's WebAssembly memory as it's instantiated, so its size can be reported (MuPDF.js
 * doesn't expose it). Returns a function that puts WebAssembly back as it was.
 */
function captureMemory(): () => void {
  const wasm = WebAssembly;
  const { instantiate, instantiateStreaming } = wasm;
  const note = (instance: WebAssembly.Instance) => {
    wasmMemory ??=
      Object.values(instance.exports).find(
        (value): value is WebAssembly.Memory => value instanceof WebAssembly.Memory,
      ) ?? null;
  };
  wasm.instantiateStreaming = async (...args: Parameters<typeof instantiateStreaming>) => {
    const result = await instantiateStreaming.apply(wasm, args);
    note(result.instance);
    return result;
  };
  // MuPDF falls back to this when streaming fails. With a module it gives an instance; with
  // bytes, a module and an instance.
  wasm.instantiate = (async (...args: Parameters<typeof instantiate>) => {
    const result: unknown = await instantiate.apply(wasm, args);
    const source = result as Partial<WebAssembly.WebAssemblyInstantiatedSource>;
    note(source.instance ?? (result as WebAssembly.Instance));
    return result;
  }) as typeof instantiate;
  return () => {
    wasm.instantiate = instantiate;
    wasm.instantiateStreaming = instantiateStreaming;
  };
}

/** Tell the client when MuPDF's memory has grown (it never shrinks). */
function reportMemory(): void {
  const bytes = wasmMemory?.buffer.byteLength ?? 0;
  if (bytes <= reportedMemory) {
    return;
  }
  reportedMemory = bytes;
  scope.postMessage({ event: "memory", bytes }, []);
}

/**
 * Load MuPDF once. A failed load is reported as fatal: the browser caches a module whose
 * top-level code failed, so retrying inside this worker would fail again. The client
 * replaces the worker instead.
 */
function getEngine(): Promise<Engine> {
  enginePromise ??= (async () => {
    const originalFetch = scope.fetch;
    const report = (progress: LoadProgress) =>
      scope.postMessage({ event: "load-progress", progress }, []);
    scope.fetch = withWasmProgress(originalFetch.bind(scope), report, WASM_SIZE);
    const restoreWasm = captureMemory();
    try {
      const { Engine, onEngineTrouble } = await import("./engine/engine");
      onEngineTrouble(() => scope.postMessage({ event: "troubled" }, []));
      return new Engine();
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new EngineLoadError(`The PDF engine could not be loaded: ${reason}`);
    } finally {
      scope.fetch = originalFetch;
      restoreWasm();
    }
  })();
  return enginePromise;
}

/** The Word conversion under way (word.ts), a page at a time: one at most. */
let word: WordWriter | undefined;

function currentWord(): WordWriter {
  if (!word) {
    throw new Error("No Word conversion is under way");
  }
  return word;
}

/** A step of the conversion; a failed step ends it. */
function runWord<T>(step: (writer: WordWriter) => T): T {
  try {
    return step(currentWord());
  } catch (err) {
    stopWord();
    throw err;
  }
}

function stopWord(): void {
  word?.destroy();
  word = undefined;
}

function success<K extends RequestType>(
  id: number,
  type: K,
  result: WorkerSuccess<K>["result"],
): WorkerSuccess<K> {
  return { id, ok: true, type, result } as WorkerSuccess<K>;
}

async function handle(req: WorkerRequest): Promise<WorkerSuccess> {
  const engine = await getEngine();
  switch (req.type) {
    case "init":
      return success(req.id, "init", null);
    case "open":
      return success(req.id, "open", engine.open(req.bytes));
    case "authenticate":
      return success(req.id, "authenticate", engine.authenticate(req.password));
    case "render":
      return success(req.id, "render", engine.renderPage(req.index, req.scale, req.dark));
    case "search":
      return success(req.id, "search", engine.search(req.query));
    case "save":
      return success(req.id, "save", engine.save({ incremental: req.incremental }));
    case "rotatePages":
      return success(req.id, "rotatePages", engine.rotatePages(req.pages, req.degrees));
    case "deletePages":
      return success(req.id, "deletePages", engine.deletePages(req.pages));
    case "movePages":
      return success(req.id, "movePages", engine.movePages(req.pages, req.to));
    case "insertBlankPages":
      return success(
        req.id,
        "insertBlankPages",
        engine.insertBlankPages(req.at, req.count, req.size),
      );
    case "insertPdfs":
      return success(req.id, "insertPdfs", engine.insertPdfs(req.at, req.sources));
    case "extractPages":
      return success(req.id, "extractPages", engine.extractPages(req.pages));
    case "pagesForConversion":
      return success(req.id, "pagesForConversion", engine.pagesForConversion(req.pages));
    case "wordStart": {
      // One conversion at a time; a new one replaces any left unfinished.
      stopWord();
      const { WordWriter } = await import("./word");
      word = new WordWriter(engine.pagesForConversion(req.pages), req.format, engine.readingTools);
      return success(req.id, "wordStart", word.pageCount);
    }
    case "wordPage":
      return success(
        req.id,
        "wordPage",
        runWord((w) => w.writePage()),
      );
    case "wordFinish": {
      const writer = currentWord();
      try {
        const bytes = await writer.finish();
        return success(req.id, "wordFinish", { bytes, skippedImages: writer.skippedImages });
      } finally {
        stopWord();
      }
    }
    case "wordStop":
      stopWord();
      return success(req.id, "wordStop", null);
    case "splitPages":
      return success(req.id, "splitPages", engine.splitPages(req.groups));
    case "addImageStamp":
      return success(req.id, "addImageStamp", engine.addImageStamp(req.stamp));
    case "addTextStamp":
      return success(req.id, "addTextStamp", engine.addTextStamp(req.stamp));
    case "addAnnotation":
      return success(req.id, "addAnnotation", engine.addAnnotation(req.spec));
    case "selectText":
      return success(req.id, "selectText", engine.selectText(req.page, req.from, req.to));
    case "markForRedaction":
      return success(req.id, "markForRedaction", engine.markForRedaction(req.marks));
    case "findPattern": {
      const { findPatternMatches } = await import("./patterns");
      return success(req.id, "findPattern", engine.findPattern(req.kind, findPatternMatches));
    }
    case "applyRedactions":
      return success(req.id, "applyRedactions", engine.applyRedactions());
    case "listFields":
      return success(req.id, "listFields", engine.listFields(req.page));
    case "setFieldValue":
      return success(req.id, "setFieldValue", engine.setFieldValue(req.page, req.field, req.value));
    case "flattenForm":
      return success(req.id, "flattenForm", engine.flattenForm());
    case "addField":
      return success(req.id, "addField", engine.addField(req.spec));
    case "updateField":
      return success(req.id, "updateField", engine.updateField(req.page, req.field, req.changes));
    case "setPassword":
      return success(req.id, "setPassword", engine.setPassword(req.spec));
    case "removePassword":
      return success(req.id, "removePassword", engine.removePassword());
    case "createPdf": {
      // Loaded with the engine (after it), like everything that uses MuPDF.
      const { createPdf } = await import("./create");
      return success(req.id, "createPdf", createPdf(req.spec));
    }
    case "exportPage":
      return success(req.id, "exportPage", engine.exportPage(req.page, req.options));
    case "printPage":
      return success(req.id, "printPage", engine.printPage(req.page, req.dpi));
    case "compressedCopy":
      return success(req.id, "compressedCopy", engine.compressedCopy(req.preset, req.generation));
    case "documentGeneration":
      return success(req.id, "documentGeneration", engine.documentGeneration);
    case "sizeSource":
      return success(req.id, "sizeSource", engine.sizeSource());
    case "sizeBreakdown": {
      // Needs no open document: bytes sent by a client that is only measuring (see
      // PdfWorkerClient.sizeBreakdown), in a worker made for it.
      const { sizeBreakdown } = await import("./sizeBreakdown");
      return success(req.id, "sizeBreakdown", sizeBreakdown(req.bytes, req.password));
    }
    case "unlockPermissions":
      return success(req.id, "unlockPermissions", engine.unlockPermissions(req.password));
    case "listFieldNames":
      return success(req.id, "listFieldNames", engine.listFieldNames());
    case "signatureFields": {
      const { signatureFields } = await import("./engine/signing");
      return success(req.id, "signatureFields", engine.use(signatureFields));
    }
    case "inspectSignatures": {
      // Asked for every file opened, and most have no signatures.
      if (!engine.openedSigned) {
        const none = { file: null, signatures: [], truncated: false, skipped: 0 };
        return success(req.id, "inspectSignatures", none);
      }
      const { inspectOpenedSignatures } = await import("./engine/signing");
      return success(req.id, "inspectSignatures", engine.use(inspectOpenedSignatures));
    }
    case "prepareSignature": {
      const { prepareSignature } = await import("./engine/signing");
      return success(req.id, "prepareSignature", engine.use(prepareSignature, req.spec));
    }
    case "finishSignature": {
      const { finishSignature } = await import("./engine/signing");
      return success(req.id, "finishSignature", engine.use(finishSignature, req.signature));
    }
    case "deleteField":
      return success(req.id, "deleteField", engine.deleteField(req.page, req.field));
    case "listAnnotations":
      return success(req.id, "listAnnotations", engine.listAnnotations(req.page));
    case "deleteAnnotation":
      return success(req.id, "deleteAnnotation", engine.deleteAnnotation(req.page, req.annotation));
    case "editAnnotation":
      return success(
        req.id,
        "editAnnotation",
        engine.editAnnotation(req.page, req.annotation, req.change),
      );
    case "listTextLines":
      return success(req.id, "listTextLines", engine.listTextLines(req.page));
    case "checkTextEdit":
      return success(
        req.id,
        "checkTextEdit",
        engine.checkTextEdit(req.page, req.line, req.expected, req.text),
      );
    case "editTextLine":
      return success(
        req.id,
        "editTextLine",
        engine.editTextLine(req.page, req.line, req.expected, req.text),
      );
    case "checkParagraphEdit":
      return success(
        req.id,
        "checkParagraphEdit",
        engine.checkParagraphEdit(req.page, req.paragraph, req.expected, req.text),
      );
    case "editParagraph":
      return success(
        req.id,
        "editParagraph",
        engine.editParagraph(req.page, req.paragraph, req.expected, req.text),
      );
    case "undo":
      return success(req.id, "undo", engine.undo());
    case "redo":
      return success(req.id, "redo", engine.redo());
    case "close":
      stopWord();
      engine.close();
      return success(req.id, "close", null);
  }
}

/** Large binary results are transferred, not copied, back to the UI thread. */
function transferables(res: WorkerSuccess): Transferable[] {
  if (res.type === "render") {
    return [res.result.pixels.buffer as ArrayBuffer];
  }
  if (
    res.type === "save" ||
    res.type === "extractPages" ||
    res.type === "pagesForConversion" ||
    res.type === "createPdf" ||
    res.type === "exportPage"
  ) {
    return [res.result.buffer as ArrayBuffer];
  }
  if (res.type === "splitPages") {
    return res.result.map((b) => b.buffer as ArrayBuffer);
  }
  if (res.type === "compressedCopy" || res.type === "wordFinish" || res.type === "printPage") {
    return [res.result.bytes.buffer as ArrayBuffer];
  }
  if (res.type === "prepareSignature" || res.type === "finishSignature") {
    return [res.result.bytes.buffer as ArrayBuffer];
  }
  return [];
}

// Requests are processed one at a time, in order.
let queue: Promise<void> = Promise.resolve();

scope.onmessage = (event) => {
  const req = event.data;
  queue = queue.then(async () => {
    try {
      const res = await handle(req);
      // Before the answer, so the client knows the size by the time the request resolves.
      reportMemory();
      scope.postMessage(res, transferables(res));
    } catch (err) {
      reportMemory();
      const error = errorMessage(err);
      scope.postMessage({ id: req.id, ok: false, code: errorCode(err), error }, []);
    }
  });
};
