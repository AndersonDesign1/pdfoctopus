// SPDX-License-Identifier: AGPL-3.0-or-later

import { readFileSync } from "node:fs";
import { OFFICE_TYPES } from "@pdfoctopus/convert-api";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  acceptList,
  canConvertOffice,
  cancelOfficeConversion,
  conversionError,
  convertingMessage,
  convertOfficeFile,
  describeOfficeFile,
  dropHint,
  NO_OFFICE,
  OFFICE_EXTENSIONS,
  OfficeConversionError,
  officeAppFor,
  officeAvailability,
  pdfNameFor,
  routeFile,
  startOfficeConversion,
} from "./convert";

const invoke = vi.hoisted(() => vi.fn());
const isTauri = vi.hoisted(() => vi.fn(() => false));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke,
  isTauri,
}));

beforeEach(() => {
  invoke.mockReset();
  isTauri.mockReset();
  isTauri.mockReturnValue(false);
});

const ALL = { supported: true, word: true, excel: true, powerpoint: true };

describe("which files are Office files", () => {
  test("by extension, in any case", () => {
    expect(officeAppFor("Report.docx")).toBe("word");
    expect(officeAppFor("OLD.DOC")).toBe("word");
    expect(officeAppFor("letter.rtf")).toBe("word");
    expect(officeAppFor("notes.odt")).toBe("word");
    expect(officeAppFor("Budget 2026.xlsx")).toBe("excel");
    expect(officeAppFor("sheet.ods")).toBe("excel");
    expect(officeAppFor("Deck.pptx")).toBe("powerpoint");
    expect(officeAppFor("show.ppsx")).toBe("powerpoint");
    expect(officeAppFor("talk.odp")).toBe("powerpoint");
    expect(officeAppFor("file.pdf")).toBeNull();
    expect(officeAppFor("data.csv")).toBeNull();
    expect(officeAppFor("docx")).toBeNull();
    expect(officeAppFor("Report.docx.exe")).toBeNull();
    // Not fooled by Object's own properties.
    expect(officeAppFor("x.constructor")).toBeNull();
    expect(officeAppFor("x.__proto__")).toBeNull();
  });

  test("the same list as the desktop app's", () => {
    const rust = readFileSync(
      new URL("../../../desktop/src-tauri/src/office/mod.rs", import.meta.url),
      "utf8",
    );
    const table = rust.slice(rust.indexOf("pub const EXTENSIONS"), rust.indexOf("];"));
    const names = { Word: "word", Excel: "excel", PowerPoint: "powerpoint" } as const;
    const fromRust = Object.fromEntries(
      [...table.matchAll(/\("(\w+)", OfficeApp::(Word|Excel|PowerPoint)\)/g)].map(
        ([, ext, app]) => [ext, names[app as keyof typeof names]],
      ),
    );
    expect(Object.keys(fromRust).length).toBeGreaterThan(10);
    expect(fromRust).toEqual(OFFICE_EXTENSIONS);
  });

  test("the same list as the conversion server's, and the Worker's", () => {
    const rust = readFileSync(
      new URL("../../../../services/convert/server/src/office.rs", import.meta.url),
      "utf8",
    );
    const start = rust.indexOf("pub const OFFICE_TYPES");
    const table = rust.slice(start, rust.indexOf("];", start));
    const fromServer = [...table.matchAll(/"(\w+)"/g)].map(([, ext]) => ext);
    const desktop = Object.keys(OFFICE_EXTENSIONS);
    expect(fromServer.length).toBeGreaterThan(10);
    expect([...fromServer].sort()).toEqual([...desktop].sort());
    expect([...OFFICE_TYPES].sort()).toEqual([...desktop].sort());
  });

  test("the PDF is named after the file", () => {
    expect(pdfNameFor("Report.docx")).toBe("Report.pdf");
    expect(pdfNameFor("a.b.pptx")).toBe("a.b.pdf");
    expect(pdfNameFor(".xlsx")).toBe(".xlsx.pdf");
    expect(pdfNameFor("noextension")).toBe("noextension.pdf");
  });
});

describe("opening a file", () => {
  test("a PDF opens, on the web and on the desktop", () => {
    expect(routeFile("a.pdf", "")).toEqual({ kind: "pdf" });
    expect(routeFile("download", "application/pdf")).toEqual({ kind: "pdf" });
  });

  test("the desktop app converts Office files", () => {
    expect(routeFile("Report.docx", "")).toEqual({ kind: "convert", app: "word" });
    expect(routeFile("Budget.xlsx", "application/vnd.ms-excel")).toEqual({
      kind: "convert",
      app: "excel",
    });
  });

  test("the web app converts too (on the server, after asking: session/opening.ts)", () => {
    expect(routeFile("Deck.pptx", "")).toEqual({ kind: "convert", app: "powerpoint" });
    expect(describeOfficeFile("Deck.pptx", "powerpoint")).toBe(
      "Deck.pptx (a PowerPoint presentation)",
    );
    expect(convertingMessage("Deck.pptx", "powerpoint", true)).toBe(
      "Converting Deck.pptx to PDF with PDFoctopus's conversion server…",
    );
    expect(invoke).not.toHaveBeenCalled();
  });

  test("anything else isn't a PDF", () => {
    expect(routeFile("notes.txt", "text/plain")).toEqual({
      kind: "refuse",
      message: "notes.txt isn't a PDF.",
    });
  });
});

describe("what the desktop app can convert", () => {
  test("nothing in the browser, without asking", async () => {
    expect(await officeAvailability()).toEqual(NO_OFFICE);
    expect(invoke).not.toHaveBeenCalled();
  });

  test("asks the desktop app, and copes with it failing", async () => {
    isTauri.mockReturnValue(true);
    invoke.mockResolvedValueOnce({ supported: true, word: true, excel: false, powerpoint: true });
    expect(await officeAvailability()).toEqual({
      supported: true,
      word: true,
      excel: false,
      powerpoint: true,
    });
    expect(invoke).toHaveBeenCalledWith("office_apps");
    invoke.mockRejectedValueOnce(new Error("no such command"));
    expect(await officeAvailability()).toEqual(NO_OFFICE);
  });

  test("the Open dialog lists only what can be converted", () => {
    expect(acceptList(NO_OFFICE)).toBe("application/pdf,.pdf");
    // Not on Windows: nothing, whatever the flags say.
    expect(acceptList({ ...ALL, supported: false })).toBe("application/pdf,.pdf");
    const wordOnly = acceptList({ ...NO_OFFICE, supported: true, word: true }).split(",");
    expect(wordOnly).toEqual(["application/pdf", ".pdf", ".doc", ".docx", ".docm", ".rtf", ".odt"]);
    const all = acceptList(ALL).split(",");
    expect(all).toContain(".xlsx");
    expect(all).toContain(".pptx");
    expect(all).toHaveLength(2 + Object.keys(OFFICE_EXTENSIONS).length);
  });

  test("the drop hint mentions Office files only when they can be converted", () => {
    expect(canConvertOffice(NO_OFFICE)).toBe(false);
    expect(canConvertOffice({ ...NO_OFFICE, supported: true })).toBe(false);
    expect(canConvertOffice({ ...NO_OFFICE, supported: true, excel: true })).toBe(true);
    expect(dropHint(NO_OFFICE, false)).toBe("Drop a PDF to open it");
    expect(dropHint(NO_OFFICE, true)).toBe(
      "Drop a PDF to open it, or a picture to put it on the page",
    );
    expect(dropHint(ALL, false)).toBe(
      "Drop a PDF, or a Word, Excel or PowerPoint file, to open it",
    );
  });
});

describe("converting", () => {
  const docx = () => new File([new Uint8Array([0x50, 0x4b, 3, 4])], "Zürich report.docx");

  test("sends the file's bytes and name to the desktop app, and returns the PDF", async () => {
    isTauri.mockReturnValue(true);
    const pdf = new TextEncoder().encode("%PDF-1.7\n");
    invoke.mockResolvedValueOnce(pdf.buffer);
    const result = await convertOfficeFile(docx());
    expect(result).toEqual(pdf);
    expect(invoke).toHaveBeenCalledTimes(1);
    const [command, body, options] = invoke.mock.calls[0] ?? [];
    expect(command).toBe("convert_office");
    expect(body).toEqual(new Uint8Array([0x50, 0x4b, 3, 4]));
    // Headers are ASCII: the name is URI-encoded (office::percent_decode undoes it).
    expect(options).toEqual({ headers: { "x-file-name": "Z%C3%BCrich%20report.docx" } });
  });

  test("the desktop app's errors keep their code and message", async () => {
    isTauri.mockReturnValue(true);
    invoke.mockRejectedValueOnce({
      code: "password",
      message: "This Word document is protected with a password…",
      app: "word",
    });
    const error = await convertOfficeFile(docx()).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(OfficeConversionError);
    expect(error).toMatchObject({
      code: "password",
      message: "This Word document is protected with a password…",
    });
  });

  test("anything else thrown becomes a plain failure", () => {
    expect(conversionError("IPC went away")).toMatchObject({
      code: "failed",
      message: "The file couldn't be converted: IPC went away",
    });
    expect(conversionError(new Error("boom")).message).toBe("The file couldn't be converted: boom");
    const known = new OfficeConversionError("timeout", "Too slow.");
    expect(conversionError(known)).toBe(known);
  });

  test("in the browser the file goes to the conversion server, without its name", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(new TextEncoder().encode("%PDF-1.7")));
    const pdf = await convertOfficeFile(docx());
    expect(new TextDecoder().decode(pdf)).toBe("%PDF-1.7");
    expect(invoke).not.toHaveBeenCalled();
    const [url, init] = fetchSpy.mock.calls[0] ?? [];
    expect(url).toBe("/api/convert/office-to-pdf?type=docx");
    // Only the type: nothing that could carry the name, encoded or not.
    expect(init?.headers).toEqual({ "Content-Type": "application/octet-stream" });
    fetchSpy.mockRestore();
  });

  test("in the browser a file over the limit is refused before it's read or sent", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const big = docx();
    Object.defineProperty(big, "size", { value: 25 * 1024 * 1024 + 1 });
    const read = vi.spyOn(big, "arrayBuffer");
    await expect(convertOfficeFile(big)).rejects.toMatchObject({ code: "too_large" });
    expect(read).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  test("in the browser the server's refusal is the error", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ reason: "busy" }, { status: 503 }));
    await expect(convertOfficeFile(docx())).rejects.toMatchObject({
      code: "busy",
      message: expect.stringMatching(/busy/),
    });
    fetchSpy.mockRestore();
  });

  test("cancelling asks the desktop app, and never throws", async () => {
    invoke.mockResolvedValueOnce(true);
    expect(await cancelOfficeConversion()).toBe(true);
    expect(invoke).toHaveBeenCalledWith("cancel_office_conversion");
    invoke.mockResolvedValueOnce(false);
    expect(await cancelOfficeConversion()).toBe(false);
    invoke.mockRejectedValueOnce(new Error("gone"));
    expect(await cancelOfficeConversion()).toBe(false);
  });

  test("a read failure is a conversion error", async () => {
    isTauri.mockReturnValue(true);
    const file = docx();
    file.arrayBuffer = () => Promise.reject(new Error("file gone"));
    const error = await convertOfficeFile(file).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(OfficeConversionError);
    expect(error).toMatchObject({ code: "failed" });
    expect(invoke).not.toHaveBeenCalled();
  });

  test("cancel before the file is sent: Office is never started", async () => {
    isTauri.mockReturnValue(true);
    const file = docx();
    let finishReading: (buffer: ArrayBuffer) => void = () => {};
    file.arrayBuffer = () => new Promise((resolve) => (finishReading = resolve));
    const conversion = startOfficeConversion(file);
    conversion.cancel();
    finishReading(new ArrayBuffer(4));
    await expect(conversion.result).rejects.toMatchObject({ code: "cancelled" });
    expect(invoke).not.toHaveBeenCalledWith("convert_office", expect.anything(), expect.anything());
  });

  test("cancel before the native side has the conversion: it's sent again until it has", async () => {
    isTauri.mockReturnValue(true);
    let finishConverting: (pdf: ArrayBuffer) => void = () => {};
    let cancels = 0;
    invoke.mockImplementation((command: string) => {
      if (command === "convert_office") {
        return new Promise((resolve) => (finishConverting = resolve));
      }
      // Not registered yet the first two times.
      cancels++;
      return Promise.resolve(cancels >= 3);
    });
    const conversion = startOfficeConversion(docx());
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    conversion.cancel();
    await vi.waitFor(() => expect(cancels).toBe(3), { timeout: 2000 });
    // The native side answered with a PDF anyway (too late to stop): it's dropped.
    finishConverting(new TextEncoder().encode("%PDF-").buffer);
    await expect(conversion.result).rejects.toMatchObject({ code: "cancelled" });
    // No more cancels once it's over.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(cancels).toBe(3);
  });

  test("a cancel that's too late changes nothing", async () => {
    isTauri.mockReturnValue(true);
    invoke.mockResolvedValueOnce(new TextEncoder().encode("%PDF-").buffer);
    const conversion = startOfficeConversion(docx());
    const pdf = await conversion.result;
    expect(pdf.length).toBe(5);
    invoke.mockResolvedValue(false);
    conversion.cancel();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
