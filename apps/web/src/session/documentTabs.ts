// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The documents open in the app, a tab for each, and which one is in front. There's always at
// least one tab: with nothing open it shows the start screen.

import { askUser } from "../askUser";
import { routeFile } from "../office/convert";
import type { RecentFiles } from "../recent/recentFiles";
import type { RecoveryRecord } from "../recovery/recoveryStore";
import type { SaveTarget } from "../saveFile";
import { dialogOpen } from "../ui/tabScope";
import { AutosaveSetting } from "./autosave";
import type { FileStamp, OpenDocument, SessionHost } from "./documentSession";
import { DocumentSession } from "./documentSession";
import { Observable } from "./observable";
import type { OpenRequest } from "./opening";
import { forgetReplaced, openFile, restoreRecovered, stampOf } from "./opening";
import type { RecoveryOffers } from "./recoveryOffers";

/** Opening more files than this at once asks first: each document takes memory of its own. */
const MANY_FILES = 10;

export interface TabsState {
  tabs: readonly DocumentSession[];
  active: DocumentSession;
  /** Closing the app now would lose something in one of them. */
  unsaved: boolean;
}

function sameStamp(a: FileStamp | undefined, b: FileStamp): boolean {
  return (
    a !== undefined && a.name === b.name && a.size === b.size && a.lastModified === b.lastModified
  );
}

async function samePlace(a: SaveTarget | undefined, b: SaveTarget | undefined): Promise<boolean> {
  if (a?.kind === "path" && b?.kind === "path") {
    return a.path === b.path;
  }
  if (a?.kind === "handle" && b?.kind === "handle") {
    return a.handle.isSameEntry(b.handle).catch(() => false);
  }
  return false;
}

/** Whether what's to be opened is this open document. */
async function sameFile(doc: OpenDocument, request: OpenRequest): Promise<boolean> {
  return (
    sameStamp(doc.openedFrom, stampOf(request.file)) || samePlace(doc.saveTarget, request.place)
  );
}

export class DocumentTabs extends Observable<TabsState> {
  /** The tabs that were in front before this one, the last of them last. */
  private before: DocumentSession[] = [];
  /** The files on their way, each with the tab that waits for it. */
  private readonly loading = new Map<DocumentSession, OpenRequest>();
  private readonly host: SessionHost;
  private readonly unfollow = new Map<DocumentSession, () => void>();

  constructor(
    readonly recovery: RecoveryOffers,
    readonly recent: RecentFiles,
    autosave = new AutosaveSetting(null),
    private readonly newSession = (...args: ConstructorParameters<typeof DocumentSession>) =>
      new DocumentSession(...args),
  ) {
    const host: SessionHost = {
      autosave,
      keyInUse: (key, session) => this.keyInUse(key, session),
      savedTo: (place, file) => void recent.note(place, file),
    };
    const first = newSession(recovery, 1, host);
    super({ tabs: [first], active: first, unsaved: false });
    this.host = host;
    this.follow(first);
  }

  get active(): DocumentSession {
    return this.state.active;
  }

  /** What reloading or restarting the app now would lose. */
  get work(): { unsaved: boolean; adding: boolean; busy: boolean } {
    const { tabs } = this.state;
    return {
      unsaved: tabs.some((t) => t.unsaved),
      adding: tabs.some((t) => t.state.drafts.adding),
      busy: tabs.some((t) => t.state.busy),
    };
  }

  /** Nothing is open in it, or on its way. */
  private isEmpty(session: DocumentSession): boolean {
    const { doc, busy } = session.state;
    return !(doc || busy || this.loading.has(session));
  }

  private follow(session: DocumentSession): void {
    this.unfollow.set(
      session,
      session.subscribe(() => this.set({ unsaved: this.work.unsaved })),
    );
  }

  private keyInUse(key: string, except: DocumentSession): boolean {
    return (
      this.recovery.isLost(key) ||
      this.state.tabs.some((t) => t !== except && t.doc?.recoveryKey === key)
    );
  }

  private create(tabs = this.state.tabs): DocumentSession {
    let number = 1;
    while (tabs.some((t) => t.tabNumber === number)) {
      number++;
    }
    const session = this.newSession(this.recovery, number, this.host);
    session.start();
    this.follow(session);
    return session;
  }

  /** Bring a tab to the front. */
  activate(session: DocumentSession): void {
    const { active, tabs } = this.state;
    if (session === active || !tabs.includes(session)) {
      return;
    }
    this.before = [...this.before.filter((t) => t !== session && t !== active), active];
    this.set({ active: session });
    active.rest();
  }

  /** Bring the tab `step` places along to the front, going round at the ends. */
  step(step: 1 | -1): void {
    const { active, tabs } = this.state;
    const next = tabs[(tabs.indexOf(active) + step + tabs.length) % tabs.length];
    if (next) {
      this.activate(next);
    }
  }

  /** A new tab, after the others. */
  private add(): DocumentSession {
    const { active, tabs } = this.state;
    const session = this.create();
    session.pickJob(active.state.job);
    this.set({ tabs: [...tabs, session] });
    return session;
  }

  /** The start screen in a new tab, or the one that shows it already. */
  addEmpty(): void {
    this.activate(this.state.tabs.find((t) => this.isEmpty(t)) ?? this.add());
  }

  private async findOpen(request: OpenRequest): Promise<DocumentSession | undefined> {
    if (request.fresh) {
      return undefined;
    }
    const { tabs } = this.state;
    const stamp = stampOf(request.file);
    const same = await Promise.all(
      tabs.map((t) => {
        const coming = this.loading.get(t);
        return coming ? sameStamp(coming.file, stamp) : t.doc && sameFile(t.doc, request);
      }),
    );
    return tabs.find((t, i) => same[i] && this.state.tabs.includes(t));
  }

  /** The tab for a file, or how it went when there's nothing left to do. */
  private async tabFor(request: OpenRequest): Promise<DocumentSession | boolean> {
    const route = routeFile(request.file.name, request.file.type);
    if (route.kind === "refuse") {
      this.active.say(route.message);
      return false;
    }
    const already = await this.findOpen(request);
    if (already) {
      this.bringForward(already);
      if (already.doc) {
        already.say(`${already.doc.fileName} is already open.`);
      }
      return true;
    }
    if (this.isEmpty(this.active)) {
      this.loading.set(this.active, request);
      return this.active;
    }
    const session = this.add();
    this.loading.set(session, request);
    session.update({ opening: request.file.name });
    return session;
  }

  /** Open a file in its tab. A tab that was made for it goes again if it doesn't open. */
  private async load(session: DocumentSession, request: OpenRequest): Promise<boolean> {
    const opened = await openFile(session, request);
    const madeForIt = session.state.opening !== undefined;
    this.loading.delete(session);
    session.update({ opening: undefined });
    if (madeForIt && !session.doc) {
      this.removeFailed(session);
    }
    if (opened && request.place) {
      void this.recent.note(request.place, request.file);
    }
    return opened;
  }

  /** Take away a tab whose file didn't open. Why goes to whoever is in front then. */
  private removeFailed(session: DocumentSession): void {
    const { message } = session.state;
    const inFront = session === this.active;
    this.remove(session);
    if (inFront || message.alert) {
      this.active.update({ message });
    }
  }

  /**
   * Open a file: in the tab in front if it's empty, otherwise in a new one. A file that's open
   * already isn't opened twice: its tab comes to the front. Resolves to whether it's open.
   */
  async open(request: OpenRequest): Promise<boolean> {
    const tab = await this.tabFor(request);
    if (typeof tab === "boolean") {
      return tab;
    }
    this.bringForward(tab);
    return this.load(tab, request);
  }

  /** Open several files, each in its tab, with the first of them in front. */
  async openAll(requests: readonly OpenRequest[]): Promise<void> {
    if (
      requests.length > MANY_FILES &&
      !(await askUser(
        `Open ${requests.length} files at once? Each one takes some of this device's memory.`,
      ))
    ) {
      return;
    }
    let first = true;
    const loading: Promise<boolean>[] = [];
    // The tabs in order, one after the other; then the files alongside each other.
    for (const request of requests) {
      const tab = await this.tabFor(request);
      if (typeof tab !== "boolean") {
        if (first) {
          this.bringForward(tab);
          first = false;
        }
        loading.push(this.load(tab, request));
      }
    }
    await Promise.all(loading);
  }

  /** To the front, unless a dialog is open in the tab that is: it would be lost sight of. */
  private bringForward(session: DocumentSession): void {
    if (!dialogOpen()) {
      this.activate(session);
    }
  }

  /** Restore recovered work: in the tab that has the document open, if one does. */
  async restore(record: RecoveryRecord): Promise<void> {
    const holder = this.state.tabs.find((t) => t.doc?.recoveryKey === record.key);
    const empty = this.isEmpty(this.active) ? this.active : undefined;
    const session = holder ?? empty ?? this.add();
    this.activate(session);
    await restoreRecovered(session, record);
    if (!(session.doc || holder || empty)) {
      this.removeFailed(session);
    }
  }

  /** Close a tab, asking first if that would lose something. */
  async close(session: DocumentSession): Promise<void> {
    if (this.isEmpty(session) && this.state.tabs.length === 1) {
      return; // Nothing is open.
    }
    if (session.state.busy) {
      this.activate(session);
      session.say("Wait for the current task to finish, then close this.");
      return;
    }
    if (session.unsaved || session.state.drafts.adding) {
      this.activate(session);
      const name = session.doc?.fileName ?? "this PDF";
      const agreed = await askUser(
        `You have unsaved changes to ${name}.\n\nClose it anyway? Your changes will be lost.`,
      );
      if (!agreed || session.state.busy) {
        return;
      }
    }
    // The user let the changes go, so the recovery copy goes too.
    await forgetReplaced(session);
    const { message } = session.state;
    this.remove(session);
    if (message.alert) {
      this.active.update({ message });
    }
  }

  /** Take a tab away. If it was in front, the one that was there before it (or beside it) is. */
  private remove(session: DocumentSession): void {
    const { active, tabs } = this.state;
    const at = tabs.indexOf(session);
    if (at < 0) {
      return;
    }
    const left = tabs.filter((t) => t !== session);
    const [only] = left.length === 0 ? [this.create([])] : [];
    if (only) {
      only.pickJob(session.state.job);
      left.push(only);
    }
    this.before = this.before.filter((t) => t !== session);
    let front = active;
    if (active === session) {
      front = this.before.pop() ?? left[at] ?? left.at(-1) ?? active;
    }
    this.unfollow.get(session)?.();
    this.unfollow.delete(session);
    this.loading.delete(session);
    this.set({ tabs: left, active: front });
    session.dispose();
    this.set({ unsaved: this.work.unsaved });
  }
}
