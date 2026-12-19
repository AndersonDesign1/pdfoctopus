// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What every command shares: opening a file (with its password), and saving the result to the
// right place without ever overwriting something by accident.

import { randomBytes } from "node:crypto";
import { chmodSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { IncrementalSaveError } from "@pdfoctopus/core";
import { type DocumentInfo, PdfEngine } from "@pdfoctopus/core/engine";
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
  if (p.password !== undefined) return p.password;
  if (!p.password_file) return null;
  const path = ctx.confine.existing(p.password_file);
  return cleanPassword(readFileSync(path, "utf8"));
}

export interface OpenDoc {
  engine: PdfEngine;
  info: DocumentInfo;
  /** The file's real path. */
  path: string;
  size: number;
}

/** Open a PDF, unlocking it if it has a password. The caller must close the engine. */
export function openPdf(ctx: Ctx, file: string, p: PasswordParams): OpenDoc {
  const path = ctx.confine.existing(file);
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(readFileSync(path));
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
      if (!info) throw passwordError(`That isn't the password for ${file}`);
      return { engine, info, path, size: bytes.byteLength };
    }
    const { needsPassword: _unused, ...info } = opened;
    return { engine, info, path, size: bytes.byteLength };
  } catch (err) {
    engine.close();
    if (err instanceof CliError) throw err;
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
  if (p.output && p.in_place) throw usageError("Use either --output or --in-place, not both");
  if (p.in_place) return { path: inputReal, inPlace: true };
  if (!p.output) {
    if (p.dry_run) return { path: null, inPlace: false };
    throw usageError("Say where to write the result: --output <file>, or --in-place");
  }
  const path = ctx.confine.forWrite(p.output);
  if (path === inputReal) {
    throw usageError("--output is the input file. Use --in-place if you mean to change it");
  }
  return { path, inPlace: false };
}

/** Write a new file, refusing to replace one unless `force`. */
export function writeNew(path: string, bytes: Uint8Array, force: boolean | undefined): void {
  try {
    writeFileSync(path, bytes, { flag: force ? "w" : "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") {
      throw usageError(`${path} already exists. Use --force to replace it, or pick another name`);
    }
    throw fileError(`Can't write ${path}: ${(err as Error).message}`);
  }
}

/** Replace a file's contents without ever leaving it half-written. */
export function replaceFile(path: string, bytes: Uint8Array): void {
  // A name nobody else is using, so a leftover file can't be mistaken for ours.
  const temp = `${path}.pdfoctopus-${process.pid}-${randomBytes(6).toString("hex")}.tmp`;
  let created = false;
  try {
    const mode = statSync(path).mode & 0o777;
    writeFileSync(temp, bytes, { flag: "wx", mode });
    created = true;
    chmodSync(temp, mode);
    renameSync(temp, path);
  } catch (err) {
    // Remove the temp file only if this call made it.
    if (created) {
      try {
        unlinkSync(temp);
      } catch {}
    }
    throw fileError(`Can't write ${path}: ${(err as Error).message}`);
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
      if (target.inPlace) replaceFile(target.path, bytes);
      else writeNew(target.path, bytes, p.force);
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
