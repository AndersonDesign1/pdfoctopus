// SPDX-License-Identifier: AGPL-3.0-or-later

import { IncrementalSaveError } from "@pdfoctopus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SaveTarget } from "../saveFile";
import { AUTOSAVE_DELAY_MS, Autosave, AutosaveSetting } from "./autosave";
import type { DocumentSession, OpenDocument, SessionState } from "./documentSession";
import { Observable } from "./observable";

const PLACE: SaveTarget = { kind: "path", path: "/a.pdf" };

/** A session with a saved document, an engine that saves it, and a disk that can fail. */
class FakeSession extends Observable<SessionState> {
  readonly autosave: Autosave;
  readonly host = { autosave: new AutosaveSetting(null), savedTo: vi.fn() };
  readonly signaturesLooked = Promise.resolve();
  readonly snapshots = { forget: vi.fn(async () => true) };
  readonly recovery = { withdraw: vi.fn() };
  readonly alert = vi.fn();
  readonly currentEngine = { save: vi.fn(async (_incremental: boolean) => new Uint8Array([1, 2])) };

  constructor(saveTarget: SaveTarget | undefined = PLACE, info: object = {}) {
    const doc = {
      id: 1,
      fileName: "a.pdf",
      recoveryKey: "key",
      saveTarget,
      info: { redacted: false, security: { pending: "none" }, ...info },
    };
    super({
      doc,
      dirty: false,
      busy: false,
      editVersion: 0,
      drafts: { adding: false, form: false, text: false },
    } as unknown as SessionState);
    this.autosave = new Autosave(this as unknown as DocumentSession);
  }

  get doc() {
    return this.state.doc;
  }
  showDocument(doc: OpenDocument) {
    this.set({ doc });
  }
  update(change: Partial<SessionState>) {
    this.set(change);
  }
  edit() {
    this.set({ dirty: true, editVersion: this.state.editVersion + 1 });
  }
}

const wait = (ms = AUTOSAVE_DELAY_MS) => vi.advanceTimersByTimeAsync(ms);
const write = vi.hoisted(() => vi.fn());
vi.mock("../saveFile", () => ({ writeToDestination: write }));

beforeEach(() => {
  vi.useFakeTimers();
  write.mockReset().mockResolvedValue({ result: "saved", target: PLACE, fileName: "a.pdf" });
});
afterEach(() => vi.useRealTimers());

function on(session: FakeSession): FakeSession {
  session.host.autosave.toggle();
  return session;
}

describe("the setting", () => {
  it("is off until it's turned on, and remembered", () => {
    const kept = new Map<string, string>();
    const store = {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    };
    const setting = new AutosaveSetting(store);
    expect(setting.state.on).toBe(false);
    setting.toggle();
    expect(new AutosaveSetting(store).state.on).toBe(true);
    setting.toggle();
    expect(new AutosaveSetting(store).state.on).toBe(false);
  });
});

describe("saving by itself", () => {
  it("does nothing while it's off", async () => {
    const session = new FakeSession();
    session.edit();
    await wait(60_000);
    expect(write).not.toHaveBeenCalled();
  });

  it("adds the changes to the file once they've stopped for a moment", async () => {
    const session = on(new FakeSession());
    session.edit();
    await wait(AUTOSAVE_DELAY_MS - 1);
    session.edit();
    await wait(AUTOSAVE_DELAY_MS - 1);
    expect(write).not.toHaveBeenCalled();
    await wait(1);
    expect(write).toHaveBeenCalledOnce();
    expect(write.mock.calls[0]?.[0]).toMatchObject({ target: PLACE });
    expect(session.currentEngine.save).toHaveBeenCalledWith(true);
    expect(session.state.dirty).toBe(false);
    expect(session.doc?.savedAt).toBe(Date.now());
    expect(session.snapshots.forget).toHaveBeenCalledWith("key");
  });

  it("saves changes already made when it's turned on", async () => {
    const session = new FakeSession();
    session.edit();
    on(session);
    await wait();
    expect(write).toHaveBeenCalledOnce();
  });

  it("keeps a change made while it was writing as unsaved, and saves it next", async () => {
    const session = on(new FakeSession());
    write.mockImplementationOnce(async () => {
      session.edit();
      return { result: "saved", target: PLACE };
    });
    session.edit();
    await wait();
    expect(session.state.dirty).toBe(true);
    expect(session.snapshots.forget).not.toHaveBeenCalled();
    await wait();
    expect(write).toHaveBeenCalledTimes(2);
    expect(session.state.dirty).toBe(false);
  });

  it("waits while something is half done", async () => {
    const session = on(new FakeSession());
    session.update({ drafts: { adding: true, form: false, text: false } });
    session.edit();
    await wait(AUTOSAVE_DELAY_MS * 3);
    expect(write).not.toHaveBeenCalled();
    session.update({ drafts: { adding: false, form: false, text: false } });
    await wait();
    expect(write).toHaveBeenCalledOnce();
  });

  it("stops when the document is closed", async () => {
    const session = on(new FakeSession());
    session.edit();
    session.autosave.stop();
    await wait();
    expect(write).not.toHaveBeenCalled();
  });
});

describe("what waits for the user's own Save", () => {
  const handle = (permission: string) =>
    ({
      kind: "handle",
      handle: { queryPermission: async () => permission },
    }) as unknown as SaveTarget;

  it.each([
    ["a redacted document", PLACE, { redacted: true }],
    ["a new password", PLACE, { security: { pending: "protect" } }],
    ["a password taken away", PLACE, { security: { pending: "remove" } }],
    ["a file the browser would ask about", handle("prompt"), {}],
  ])("%s", async (_what, target, info) => {
    const session = on(new FakeSession(target, info));
    session.edit();
    await wait();
    expect(session.currentEngine.save).not.toHaveBeenCalled();
    expect(session.alert).not.toHaveBeenCalled();
    expect(session.state.dirty).toBe(true);
  });

  it("a document that was never saved", async () => {
    const session = on(new FakeSession());
    session.showDocument({ ...(session.doc as OpenDocument), saveTarget: undefined });
    session.edit();
    await wait();
    expect(session.currentEngine.save).not.toHaveBeenCalled();
  });

  it("a signed file, or one whose signatures are still being checked", async () => {
    const session = on(new FakeSession());
    session.update({ signatures: { kind: "checking" } });
    session.edit();
    await wait();
    expect(session.currentEngine.save).not.toHaveBeenCalled();
  });

  it("but not a file the browser already lets us write", async () => {
    const session = on(new FakeSession(handle("granted")));
    session.edit();
    await wait();
    expect(write).toHaveBeenCalledOnce();
  });
});

describe("when it can't save", () => {
  it("says so once, keeps the changes, and tries again after the user saves", async () => {
    const session = on(new FakeSession());
    write.mockRejectedValueOnce(new Error("The disk is full"));
    session.edit();
    await wait();
    expect(session.alert).toHaveBeenCalledWith(
      "Couldn't save a.pdf by itself: The disk is full. Your changes are still here. Press Save to try again.",
    );
    expect(session.state.dirty).toBe(true);
    expect(session.snapshots.forget).not.toHaveBeenCalled();
    session.edit();
    await wait();
    expect(session.alert).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledOnce();

    session.autosave.savedByUser();
    session.edit();
    await wait();
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("leaves a damaged file, which would be rebuilt, to the user", async () => {
    const session = on(new FakeSession());
    session.currentEngine.save.mockRejectedValueOnce(new IncrementalSaveError("repaired"));
    session.edit();
    await wait();
    expect(write).not.toHaveBeenCalled();
    expect(session.alert.mock.calls[0]?.[0]).toMatch(/^This file can't be saved by itself/);
  });
});
