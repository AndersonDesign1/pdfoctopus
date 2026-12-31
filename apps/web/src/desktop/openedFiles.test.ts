// SPDX-License-Identifier: AGPL-3.0-or-later

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenedFile } from "./openedFiles";
import { OpenedFileError, onFilesOpened, pickFiles, readOpenedFile } from "./openedFiles";

const tauri = vi.hoisted(() => ({
  invoke: vi.fn(),
  isTauri: vi.fn(),
  listen: vi.fn(),
  unlisten: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke, isTauri: tauri.isTauri }));
vi.mock("@tauri-apps/api/event", () => ({ listen: tauri.listen }));

const file = (name: string): OpenedFile => ({
  path: `/home/me/${name}`,
  name,
  size: 3,
  modified: 1,
});

/** The native side's queue, and its "files-opened" event. */
let waiting: OpenedFile[];
let announce: (() => void) | undefined;

beforeEach(() => {
  vi.resetAllMocks();
  waiting = [];
  announce = undefined;
  tauri.isTauri.mockReturnValue(true);
  tauri.listen.mockImplementation(async (event: string, handler: () => void) => {
    expect(event).toBe("files-opened");
    announce = handler;
    return tauri.unlisten;
  });
  tauri.invoke.mockImplementation(async (command: string) => {
    expect(command).toBe("take_opened_files");
    const files = waiting;
    waiting = [];
    return files;
  });
});

describe("files from the command line", () => {
  it("hands over those the app was started with, then those of later starts", async () => {
    waiting = [file("a.pdf"), file("b.pdf")];
    const opened = vi.fn();
    const stop = onFilesOpened(opened);
    await vi.waitFor(() => expect(opened).toHaveBeenCalledWith([file("a.pdf"), file("b.pdf")]));
    waiting = [file("c.pdf")];
    announce?.();
    await vi.waitFor(() => expect(opened).toHaveBeenLastCalledWith([file("c.pdf")]));
    // Started again without a file: nothing to open.
    announce?.();
    await vi.waitFor(() => expect(tauri.invoke).toHaveBeenCalledTimes(3));
    expect(opened).toHaveBeenCalledTimes(2);
    stop();
    expect(tauri.unlisten).toHaveBeenCalledOnce();
  });

  it("doesn't lose files that arrive before it's listening", async () => {
    tauri.listen.mockImplementation(async () => {
      waiting.push(file("early.pdf"));
      return tauri.unlisten;
    });
    const opened = vi.fn();
    onFilesOpened(opened);
    await vi.waitFor(() => expect(opened).toHaveBeenCalledWith([file("early.pdf")]));
  });

  it("leaves the files for the next listener when it's stopped at once", async () => {
    waiting = [file("a.pdf")];
    const first = vi.fn();
    const second = vi.fn();
    onFilesOpened(first)();
    onFilesOpened(second);
    await vi.waitFor(() => expect(second).toHaveBeenCalledWith([file("a.pdf")]));
    expect(first).not.toHaveBeenCalled();
    expect(tauri.unlisten).toHaveBeenCalledOnce();
  });

  it("still opens the files it was started with when it can't listen", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    tauri.listen.mockRejectedValue(new Error("not allowed"));
    waiting = [file("a.pdf")];
    const opened = vi.fn();
    onFilesOpened(opened);
    await vi.waitFor(() => expect(opened).toHaveBeenCalledOnce());
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });

  it("does nothing in a browser", () => {
    tauri.isTauri.mockReturnValue(false);
    onFilesOpened(() => {})();
    expect(tauri.listen).not.toHaveBeenCalled();
    expect(tauri.invoke).not.toHaveBeenCalled();
  });
});

describe("choosing and reading", () => {
  it("passes the native side's answer on", async () => {
    tauri.invoke.mockResolvedValueOnce([file("a.pdf")]);
    expect(await pickFiles()).toEqual([file("a.pdf")]);
    expect(tauri.invoke).toHaveBeenLastCalledWith("pick_files", undefined, undefined);
    tauri.invoke.mockResolvedValueOnce(new Uint8Array([1, 2, 3]).buffer);
    expect(await readOpenedFile("/home/me/a.pdf")).toEqual(new Uint8Array([1, 2, 3]));
    expect(tauri.invoke).toHaveBeenLastCalledWith(
      "read_opened_file",
      { path: "/home/me/a.pdf" },
      undefined,
    );
  });

  it("says why a file couldn't be read", async () => {
    const reading = async (reason: unknown) => {
      tauri.invoke.mockRejectedValueOnce(reason);
      return await readOpenedFile("/a.pdf").catch((err: unknown) => err);
    };
    const gone = await reading({ code: "missing", message: "The file isn't there any more." });
    expect(gone).toBeInstanceOf(OpenedFileError);
    expect(gone).toMatchObject({ code: "missing", message: "The file isn't there any more." });
    expect(await reading({ code: "new-code", message: "x" })).toMatchObject({ code: "failed" });
    expect(await reading("not allowed by ACL")).toMatchObject({
      code: "failed",
      message: "not allowed by ACL",
    });
  });
});
