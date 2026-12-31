// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What every command shares: opening a file (with its password), and saving the result to the
// right place without ever overwriting something by accident.

import { randomBytes } from "node:crypto";
import type { BigIntStats } from "node:fs";
import {
  closeSync,
  fchmodSync,
  fchownSync,
  fstatSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { IncrementalSaveError } from "@pdfoctopus/core";
import type { DocumentInfo } from "@pdfoctopus/core/engine";
import { PdfEngine } from "@pdfoctopus/core/engine";
import type { Confiner } from "./confine";
import { asCliError, CliError, fileError, passwordError, usageError } from "./errors";

/** Everything a command needs from its surroundings. */
export interface Ctx {
  confine: Confiner;
}

/** Where a password comes from. Never a plain argument: it would show up in `ps`. */
export interface PasswordParams {
  /** A file whose first line is the password. */
  password_file?: string;
  /** The password itself, read from standard input by the command line (not an MCP field). */
  password?: string;
}

/** Where a changed file goes. Exactly one of `output` and `in_place`, unless `dry_run`. */
export interface OutputParams {
  output?: string;
  in_place?: boolean;
  /** Do everything except write, and say what would happen. */
  dry_run?: boolean;
  /** Allow `output` to replace an existing file. */
  force?: boolean;
  /** Agree to a full rewrite when the file can't be saved incrementally. */
  rewrite?: boolean;
}

export type SaveMode = "incremental" | "rewrite";

/** Drop one trailing line break, which editors and `echo` add. */
export function cleanPassword(text: string): string {
  return text.replace(/\r?\n$/, "");
}

export function readPassword(ctx: Ctx, p: PasswordParams): string | null {
  if (p.password !== undefined) {
    return p.password;
  }
  if (!p.password_file) {
    return null;
  }
  const path = ctx.confine.existing(p.password_file);
  // Only the first line is the password; anything after it is a comment or a stray line.
  return (readFileSync(path, "utf8").split(/\r?\n/, 1)[0] as string).replace(/\r$/, "");
}

/** What identifies a file and its content version, to tell later whether it changed. */
export interface FileStamp {
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
}

const stampOf = (st: BigIntStats): FileStamp => ({
  dev: st.dev,
  ino: st.ino,
  size: st.size,
  mtimeNs: st.mtimeNs,
});

const sameStamp = (a: FileStamp, b: FileStamp) =>
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs;

/** Whether two paths are the same file on disk, including through hard links. */
export function isSameFile(a: string, b: string): boolean {
  const x = statSync(a, { bigint: true, throwIfNoEntry: false });
  const y = statSync(b, { bigint: true, throwIfNoEntry: false });
  return !!x && !!y && x.dev === y.dev && x.ino === y.ino;
}

export interface OpenDoc {
  engine: PdfEngine;
  info: DocumentInfo;
  /** The file's real path. */
  path: string;
  size: number;
  /** The file as it was when read, so a later replacement can tell if it has changed since. */
  stamp: FileStamp;
}

/** Open a PDF, unlocking it if it has a password. The caller must close the engine. */
export function openPdf(ctx: Ctx, file: string, p: PasswordParams): OpenDoc {
  const path = ctx.confine.existing(file);
  let bytes: Uint8Array;
  let stamp: FileStamp;
  try {
    // Read and stamp through one handle, so the stamp describes the bytes that were read.
    const fd = openSync(path, "r");
    try {
      stamp = stampOf(fstatSync(fd, { bigint: true }));
      bytes = new Uint8Array(readFileSync(fd));
    } finally {
      closeSync(fd);
    }
  } catch (err) {
    throw fileError(`Can't read ${file}: ${(err as Error).message}`);
  }
  const engine = new PdfEngine();
  try {
    const opened = engine.open(bytes);
    if (opened.needsPassword) {
      const password = readPassword(ctx, p);
      if (password === null) {
        throw passwordError(
          `${file} needs a password. Give it with --password-file <path> or --password-stdin.`,
        );
      }
      const info = engine.authenticate(password);
      if (!info) {
        throw passwordError(`That isn't the password for ${file}`);
      }
      return { engine, info, path, size: bytes.byteLength, stamp };
    }
    const { needsPassword: _unused, ...opening } = opened;
    let info: DocumentInfo = opening;
    // A file that opens freely but restricts changes (an owner password only) is unlocked for
    // them with the password the caller gave. Without one it stays open for what it allows.
    if (info.security.encrypted && !info.security.canChange) {
      const owner = readPassword(ctx, p);
      if (owner !== null) {
        info = engine.unlockPermissions(owner) ?? info;
      }
    }
    return { engine, info, path, size: bytes.byteLength, stamp };
  } catch (err) {
    engine.close();
    if (err instanceof CliError) {
      throw err;
    }
    const error = asCliError(err);
    // A damaged or non-PDF file says so in plain words, not in the engine's.
    if (error.exitCode === 2) {
      throw fileError(`${file} can't be opened as a PDF: ${error.message}`);
    }
    throw error;
  }
}

/** Open, run `fn`, and always close. */
export function withPdf<T>(ctx: Ctx, file: string, p: PasswordParams, fn: (doc: OpenDoc) => T): T {
  const doc = openPdf(ctx, file, p);
  try {
    return fn(doc);
  } catch (err) {
    throw asCliError(err);
  } finally {
    doc.engine.close();
  }
}

/** Where the result of an edit will be written, worked out (and checked) before any work. */
export interface Target {
  path: string | null;
  inPlace: boolean;
}

export function chooseTarget(ctx: Ctx, input: string, p: OutputParams): Target {
  const inputReal = ctx.confine.existing(input);
  if (p.output && p.in_place) {
    throw usageError("Use either --output or --in-place, not both");
  }
  if (p.in_place) {
    return { path: inputReal, inPlace: true };
  }
  if (!p.output) {
    if (p.dry_run) {
      return { path: null, inPlace: false };
    }
    throw usageError("Say where to write the result: --output <file>, or --in-place");
  }
  const path = ctx.confine.forWrite(p.output);
  // Compared by identity too: a hard link has another name but is the same file.
  if (path === inputReal || isSameFile(path, inputReal)) {
    throw usageError("--output is the input file. Use --in-place if you mean to change it");
  }
  return { path, inPlace: false };
}

/** A name nobody else is using, so a leftover file can't be mistaken for ours. */
export const tempNameFor = (path: string) =>
  join(
    dirname(path),
    `.${basename(path)}.pdfoctopus-${process.pid}-${randomBytes(6).toString("hex")}.tmp`,
  );

/**
 * Create `path` (it must not exist) and fill it. The file is ours the moment the exclusive
 * create succeeds, so it is removed if anything after that fails; a path that already existed
 * is never touched. `like` gives the mode and owner of a file this one will stand in for.
 */
function createFile(path: string, bytes: Uint8Array, like?: BigIntStats): void {
  const fd = openSync(path, "wx", like ? Number(like.mode & 0o777n) : undefined);
  try {
    writeFileSync(fd, bytes);
    if (like) {
      // Owner first: changing it can clear permission bits that the mode then sets again.
      const own = fstatSync(fd, { bigint: true });
      if (own.uid !== like.uid || own.gid !== like.gid) {
        try {
          fchownSync(fd, Number(like.uid), Number(like.gid));
        } catch (err) {
          throw fileError(
            `Can't keep the owner and group of the file being replaced (${(err as Error).message}). It was left as it was`,
          );
        }
      }
      // Access control lists are not carried over; only owner, group and mode are.
      fchmodSync(fd, Number(like.mode & 0o7777n));
    }
  } catch (err) {
    try {
      closeSync(fd);
    } catch {}
    try {
      unlinkSync(path);
    } catch {}
    throw err;
  }
  closeSync(fd);
}

const removeQuietly = (path: string) => {
  try {
    unlinkSync(path);
  } catch {}
};

/** Write a new file, refusing to replace one unless `force`. */
export function writeNew(path: string, bytes: Uint8Array, force: boolean | undefined): void {
  if (!force) {
    try {
      createFile(path, bytes);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") {
        throw usageError(`${path} already exists. Use --force to replace it, or pick another name`);
      }
      throw err instanceof CliError
        ? err
        : fileError(`Can't write ${path}: ${(err as Error).message}`);
    }
    return;
  }
  // Replacing: the old file stays whole until the new one is complete.
  replaceFile(path, bytes, undefined, true);
}

/**
 * Replace a file's contents without ever leaving it half-written. The new bytes are written
 * to a temporary file beside it and renamed over it, with the owner, group and mode kept. If
 * `expected` is given and the file no longer matches it (someone saved it since it was read),
 * nothing is replaced. The check is repeated just before the rename; a write landing in the
 * instants between that check and the rename can still be lost.
 */
export function replaceFile(
  path: string,
  bytes: Uint8Array,
  expected?: FileStamp,
  allowMissing = false,
): void {
  const temp = tempNameFor(path);
  const stale = () =>
    fileError(`${path} changed while it was being edited. Nothing was written; run it again`);
  let staged = false;
  try {
    const current = statSync(path, { bigint: true, throwIfNoEntry: false });
    if (!current && !allowMissing) {
      throw stale();
    }
    if (current && expected && !sameStamp(stampOf(current), expected)) {
      throw stale();
    }
    createFile(temp, bytes, current);
    staged = true;
    if (expected) {
      const again = statSync(path, { bigint: true, throwIfNoEntry: false });
      if (!again || !sameStamp(stampOf(again), expected)) {
        throw stale();
      }
    }
    renameSync(temp, path);
  } catch (err) {
    if (staged) {
      removeQuietly(temp);
    }
    throw err instanceof CliError
      ? err
      : fileError(`Can't write ${path}: ${(err as Error).message}`);
  }
}

/** Files written beside their destinations first, then moved into place together. */
export interface Staged {
  temp: string;
  path: string;
}

/**
 * Write every file to a temporary name in its own folder, and only when all of them are
 * complete move them to their real names. If anything fails, no real name has been touched
 * and the temporary files are removed. Without `force`, a name that exists is refused.
 */
export function writeAll(files: { path: string; bytes: Uint8Array }[], force: boolean | undefined) {
  const staged: Staged[] = [];
  const cleanup = () => {
    for (const s of staged) {
      removeQuietly(s.temp);
    }
  };
  try {
    for (const f of files) {
      const temp = tempNameFor(f.path);
      try {
        createFile(temp, f.bytes);
      } catch (err) {
        throw err instanceof CliError
          ? err
          : fileError(`Can't write ${f.path}: ${(err as Error).message}`);
      }
      staged.push({ temp, path: f.path });
    }
    if (!force) {
      const clash = staged.find((s) => statSync(s.path, { throwIfNoEntry: false }));
      if (clash) {
        throw usageError(
          `${clash.path} already exists. Use --force to replace it, or pick another name`,
        );
      }
    }
  } catch (err) {
    cleanup();
    throw err;
  }
  // Publishing is the only step left. A new name is published with a hard link, which fails
  // instead of replacing a file that appeared since the check above; only with --force is an
  // existing file replaced. If a step fails, undo only the names this call created, and only
  // while they still hold the file it wrote.
  const created: { path: string; dev: number; ino: number }[] = [];
  try {
    for (const s of staged) {
      const mine = statSync(s.temp);
      const linked = linkNew(s.temp, s.path);
      if (linked === "linked") {
        // The staged name stays until the end: while it holds the file, its inode number
        // can't be reused by someone else's file, so the check in the undo below is sound.
        created.push({ path: s.path, dev: mine.dev, ino: mine.ino });
      } else if (force) {
        renameSync(s.temp, s.path);
      } else if (linked === "exists") {
        throw usageError(
          `${s.path} already exists. Use --force to replace it, or pick another name`,
        );
      } else {
        throw fileError(
          `Can't create ${s.path} without risking replacing a file made at the same moment: this folder doesn't support hard links. Use --force to allow replacing, or write to another folder`,
        );
      }
    }
  } catch (err) {
    // Undo before the staged copies go, so their inode numbers are still in use.
    for (const c of created) {
      unpublish(c);
    }
    cleanup();
    throw err instanceof CliError
      ? err
      : fileError(`Can't write the files: ${(err as Error).message}`);
  }
  cleanup();
}

/**
 * Give the staged file `temp` the name `path` only if nothing has that name, with a hard
 * link, which never replaces a file. "unsupported" when the file system has no hard links.
 */
function linkNew(temp: string, path: string): "linked" | "exists" | "unsupported" {
  try {
    linkSync(temp, path);
    return "linked";
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EEXIST") {
      return "exists";
    }
    if (code === "EPERM" || code === "ENOTSUP" || code === "EOPNOTSUPP" || code === "ENOSYS") {
      return "unsupported";
    }
    throw err;
  }
}

/**
 * Take back a name this call created, without ever removing someone else's file: move the
 * name aside in one step (a rename moves exactly what is there), then look at what moved.
 * Ours is deleted; anything else is put back with a link, which can't replace a file, and
 * if even that name is taken now, it is left under the side name.
 */
function unpublish(c: { path: string; dev: number; ino: number }) {
  const aside = tempNameFor(c.path);
  try {
    renameSync(c.path, aside);
  } catch {
    return; // The name is gone already, or can't be moved: leave it.
  }
  // lstat: a symlink put in its place is someone else's entry even if it points at our file.
  const moved = lstatSync(aside, { throwIfNoEntry: false });
  if (moved && moved.dev === c.dev && moved.ino === c.ino) {
    removeQuietly(aside);
    return;
  }
  try {
    linkSync(aside, c.path);
    removeQuietly(aside);
  } catch {
    // Leave it at the side name rather than risk replacing a newer file.
  }
}

/** What an edit changed, as the part of the result every editing command has. */
export interface Saved {
  schema: string;
  ok: true;
  file: string;
  /** Where the result was (or, for a dry run, would be) written; null for a dry run with none. */
  output: string | null;
  in_place: boolean;
  dry_run: boolean;
  /** Whether the file was written: false for a dry run. */
  written: boolean;
  /** "incremental": the original bytes are kept and changes are appended. "rewrite": the whole file was rebuilt. */
  save_mode: SaveMode;
  bytes: number;
  [key: string]: unknown;
}

export interface Edited {
  /** The command's own fields for the result. */
  result: Record<string, unknown>;
  /** Replaces the engine's save, for results the engine hands out as bytes (compress). */
  bytes?: Uint8Array;
}

/**
 * Open `file`, let `edit` change it, save it, and write it where `p` says. The result says how
 * it was saved. Nothing is written when anything fails, or on a dry run.
 */
export function editPdf(
  ctx: Ctx,
  schema: string,
  file: string,
  p: PasswordParams & OutputParams,
  edit: (doc: OpenDoc) => Edited,
): Saved {
  const target = chooseTarget(ctx, file, p);
  return withPdf(ctx, file, p, (doc) => {
    const { result, bytes: replacement } = edit(doc);
    const { engine } = doc;
    const after = engine.info();
    // Redaction and password changes force a rewrite, whatever was asked.
    const forced = replacement !== undefined || after.redacted || after.security.pending !== "none";
    let bytes: Uint8Array;
    let mode: SaveMode;
    if (replacement) {
      bytes = replacement;
      mode = "rewrite";
    } else {
      try {
        bytes = engine.save({ incremental: !p.rewrite });
      } catch (err) {
        if (err instanceof IncrementalSaveError) {
          throw fileError(
            `${err.message}. Run it again with --rewrite to agree to rebuilding the whole file.`,
          );
        }
        throw err;
      }
      mode = p.rewrite || forced ? "rewrite" : "incremental";
    }
    const written = !p.dry_run && target.path !== null;
    if (written && target.path) {
      if (target.inPlace) {
        replaceFile(target.path, bytes, doc.stamp);
      } else {
        writeNew(target.path, bytes, p.force);
      }
    }
    return {
      schema,
      ok: true,
      file,
      output: target.path,
      in_place: target.inPlace,
      dry_run: !!p.dry_run,
      written,
      save_mode: mode,
      bytes: bytes.byteLength,
      ...result,
    } satisfies Saved;
  });
}
