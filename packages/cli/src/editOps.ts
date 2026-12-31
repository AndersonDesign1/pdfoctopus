// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The commands that change a file. Each one opens the file, makes its changes in memory, and
// hands the result to editPdf (session.ts), which saves it and writes it where it was told to.
// Saving is incremental (the original bytes stay as they were, with the changes appended)
// except where the engine has to rebuild the file: redaction, compression, and passwords.

import { mkdirSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { CompressPreset } from "@pdfoctopus/core";
import { describePages, PasswordRequiredError } from "@pdfoctopus/core";
import type { AnnotationSpec, FormField, PagePoint, RotationDelta } from "@pdfoctopus/core/engine";
import { PdfEngine } from "@pdfoctopus/core/engine";
import { fileError, passwordError, usageError } from "./errors";
import { onePage, pageGroups, selectPages } from "./pages";
import type { Ctx, OutputParams, PasswordParams } from "./session";
import {
  chooseTarget,
  editPdf,
  isSameFile,
  readPassword,
  withPdf,
  writeAll,
  writeNew,
} from "./session";

type Edit = PasswordParams & OutputParams & { file: string };

// ---------------------------------------------------------------------------------------
// Small argument checks shared by the commands.

const NAMED_COLORS: Record<string, [number, number, number]> = {
  yellow: [1, 0.93, 0],
  red: [0.9, 0.1, 0.1],
  green: [0.1, 0.7, 0.2],
  blue: [0.1, 0.3, 0.9],
  orange: [1, 0.55, 0],
  black: [0, 0, 0],
  pink: [1, 0.4, 0.7],
};

/** "#ff0", "#ffee00", "yellow" or "1,0.9,0" (each 0 to 1) as red, green, blue. */
export function parseColor(value: string | number[] | undefined, fallback: string) {
  const v = value ?? fallback;
  if (Array.isArray(v)) {
    if (v.length !== 3) {
      throw usageError("A colour is three numbers from 0 to 1");
    }
    return v as [number, number, number];
  }
  const named = NAMED_COLORS[v.toLowerCase()];
  if (named) {
    return named;
  }
  const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim());
  if (hex?.[1]) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join("") : hex[1];
    return [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16) / 255) as [
      number,
      number,
      number,
    ];
  }
  const parts = v.split(",").map(Number);
  if (parts.length === 3 && parts.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) {
    return parts as [number, number, number];
  }
  throw usageError(`"${v}" isn't a colour. Use a name, #rrggbb, or r,g,b from 0 to 1`);
}

function numbers(value: unknown, count: number, what: string): number[] {
  const list =
    typeof value === "string" ? value.split(",").map((s) => Number(s.trim())) : (value as unknown);
  if (!Array.isArray(list) || list.length !== count || !list.every((n) => Number.isFinite(n))) {
    throw usageError(`${what} needs ${count} numbers`);
  }
  return list as number[];
}

const rect4 = (v: unknown, what = "rect") =>
  numbers(v, 4, what) as [number, number, number, number];
const point = (v: unknown, what: string) => numbers(v, 2, what) as PagePoint;

function readSource(ctx: Ctx, file: string): Uint8Array {
  return new Uint8Array(readFileSync(ctx.confine.existing(file)));
}

// ---------------------------------------------------------------------------------------
// pages

export interface PagesParams extends Edit {
  action: "rotate" | "delete" | "move" | "extract" | "split" | "merge";
  /** "1-3,5", "4-" or "all". */
  pages?: string;
  /** rotate: 90, 180, 270 or -90, clockwise. */
  degrees?: number;
  /** move: the position (1-based) the first moved page ends up at. */
  to?: number;
  /** split: ranges, one new file each ("1-3,4-"), or `every`: this many pages per file. */
  ranges?: string;
  every?: number;
  /** merge: the other files, appended in order after `file`. */
  more?: string[];
}

export function pages(ctx: Ctx, p: PagesParams) {
  const schema = `pdfoctopus.pages-${p.action}/1`;
  switch (p.action) {
    case "rotate":
    case "delete":
    case "move":
    case "merge":
      return editPdf(ctx, schema, p.file, p, ({ engine, info }) => {
        if (p.action === "merge") {
          return merge(ctx, engine, p);
        }
        const chosen = selectPages(p.pages, info.pageCount, p.action === "move");
        if (p.pages === undefined && p.action !== "rotate") {
          throw usageError("Say which pages with --pages");
        }
        if (p.action === "rotate") {
          if (![90, 180, 270, -90].includes(p.degrees as number)) {
            throw usageError("--degrees must be 90, 180, 270 or -90");
          }
          engine.rotatePages(chosen, p.degrees as RotationDelta);
        } else if (p.action === "delete") {
          engine.deletePages(chosen);
        } else {
          const to = onePage(p.to, info.pageCount - chosen.length + 1, "--to");
          engine.movePages(chosen, to);
        }
        return { result: { pages: chosen.map((i) => i + 1) } };
      });
    case "extract":
      return extractOrSplit(ctx, schema, p);
    case "split":
      return extractOrSplit(ctx, schema, p);
    default:
      throw usageError("pages needs rotate, delete, move, extract, split or merge");
  }
}

function merge(ctx: Ctx, engine: PdfEngine, p: PagesParams) {
  if (!p.more?.length) {
    throw usageError("merge needs at least two files");
  }
  // Same password as the main file, whether it came inline or from --password-file.
  const password = readPassword(ctx, p) ?? undefined;
  const sources = p.more.map((file) => ({ bytes: readSource(ctx, file), password }));
  try {
    const result = engine.insertPdfs(engine.pageCount, sources);
    return { result: { merged: p.more.length + 1, page_count: result.info.pageCount } };
  } catch (err) {
    if (err instanceof PasswordRequiredError) {
      throw passwordError("One of the files needs a password. All files must share the one given.");
    }
    throw err;
  }
}

/** extract and split make new files and leave the original alone. */
function extractOrSplit(ctx: Ctx, schema: string, p: PagesParams) {
  if (p.in_place) {
    throw usageError(`${p.action} makes new files; it can't work in place`);
  }
  if (!p.output) {
    throw usageError(
      p.action === "split" ? "Say the folder to write to: --output <dir>" : "Say --output <file>",
    );
  }
  const out = ctx.confine.forWrite(p.output);
  chooseTarget(ctx, p.file, { output: p.output });
  const inputReal = ctx.confine.existing(p.file);
  /** An output must never be the input, whatever it is linked to. */
  const checkedOutput = (path: string) => {
    const real = ctx.confine.forWrite(path);
    if (real === inputReal || isSameFile(real, inputReal)) {
      throw usageError(`${path} is the input file. Pick another folder or name for the output`);
    }
    return real;
  };
  return withPdf(ctx, p.file, p, ({ engine, info }) => {
    const base = { schema, ok: true, file: p.file, dry_run: !!p.dry_run, save_mode: "rewrite" };
    if (p.action === "extract") {
      const chosen = selectPages(p.pages, info.pageCount, true);
      if (p.pages === undefined) {
        throw usageError("Say which pages with --pages");
      }
      const bytes = engine.extractPages(chosen);
      if (!p.dry_run) {
        writeNew(out, bytes, p.force);
      }
      return {
        ...base,
        output: out,
        written: !p.dry_run,
        pages: chosen.map((i) => i + 1),
        bytes: bytes.byteLength,
      };
    }
    let groups: number[][];
    if (p.ranges) {
      groups = pageGroups(p.ranges, info.pageCount);
    } else if (p.every) {
      groups = everyN(p.every, info.pageCount);
    } else {
      throw usageError('split needs --ranges "1-3,4-" or --every <n>');
    }
    const stem = basename(p.file, extname(p.file));
    const used = new Set<string>();
    // Every name is worked out and checked against the input before anything is written.
    const files = groups.map((group, i) => {
      let name = `${stem}-${describePages(group)}.pdf`;
      if (used.has(name)) {
        name = `${stem}-${i + 1}-${describePages(group)}.pdf`;
      }
      used.add(name);
      return { name, path: checkedOutput(join(out, name)), pages: group.map((n) => n + 1) };
    });
    const outputs = files.map((f, i) => ({
      ...f,
      bytes: engine.extractPages(groups[i] as number[]),
    }));
    if (!p.dry_run) {
      mkdirSync(out, { recursive: true });
      // Staged and then moved into place together: a failure never leaves part of the set.
      writeAll(outputs, p.force);
    }
    return {
      ...base,
      output: out,
      written: !p.dry_run,
      bytes: outputs.reduce((n, f) => n + f.bytes.byteLength, 0),
      files: outputs.map((f) => ({ path: f.path, pages: f.pages, bytes: f.bytes.byteLength })),
    };
  });
}

function everyN(n: number, count: number): number[][] {
  if (!Number.isInteger(n) || n < 1) {
    throw usageError("--every must be 1 or more");
  }
  const groups: number[][] = [];
  for (let s = 0; s < count; s += n) {
    groups.push(Array.from({ length: Math.min(n, count - s) }, (_, i) => s + i));
  }
  return groups;
}

// ---------------------------------------------------------------------------------------
// annotate

export interface AnnotateParams extends Edit {
  kind:
    | "highlight"
    | "underline"
    | "strikeout"
    | "note"
    | "rectangle"
    | "ellipse"
    | "line"
    | "arrow"
    | "text";
  page: number;
  /** Text markup: mark every place this text appears on the page… */
  search?: string;
  /** …or the text between two points (selecting it). */
  from?: number[] | string;
  to?: number[] | string;
  /** Shapes and text boxes: [x0,y0,x1,y1]. */
  rect?: number[] | string;
  /** Note: where its icon goes. */
  at?: number[] | string;
  /** Note and text box: what it says. */
  text?: string;
  color?: string | number[];
  width?: number;
  size?: number;
}

export function annotate(ctx: Ctx, p: AnnotateParams) {
  return editPdf(ctx, "pdfoctopus.annotate/1", p.file, p, ({ engine, info }) => {
    const index = onePage(p.page, info.pageCount, "--page");
    const page = index;
    const color = parseColor(p.color, p.kind === "highlight" ? "yellow" : "red");
    const width = p.width ?? 2;
    const specs: AnnotationSpec[] = [];
    switch (p.kind) {
      case "highlight":
      case "underline":
      case "strikeout":
        if (p.search) {
          const found = engine.search(p.search);
          // The engine stops after a fixed number of matches across the whole document, so a
          // cut-off list can't say what is on this page.
          if (found.truncated) {
            throw usageError(
              `"${p.search}" has too many matches in the document to mark them reliably. Use a more specific --search, or --from and --to`,
            );
          }
          const hits = found.hits.filter((h) => h.page === index);
          if (hits.length === 0) {
            throw usageError(`"${p.search}" isn't on page ${p.page}`);
          }
          for (const hit of hits) {
            const first = hit.quads[0] as number[];
            const last = hit.quads.at(-1) as number[];
            // Just inside the first and last letters, halfway up the line.
            specs.push({
              kind: p.kind,
              page,
              color,
              from: [(first[0] as number) + 0.5, ((first[1] as number) + (first[5] as number)) / 2],
              to: [(last[2] as number) - 0.5, ((last[3] as number) + (last[7] as number)) / 2],
            });
          }
        } else {
          specs.push({
            kind: p.kind,
            page,
            color,
            from: point(p.from, "--from"),
            to: point(p.to, "--to"),
          });
        }
        break;
      case "note":
        if (!p.text) {
          throw usageError("A note needs --text");
        }
        specs.push({ kind: "note", page, at: point(p.at, "--at"), text: p.text, color });
        break;
      case "rectangle":
      case "ellipse":
        specs.push({ kind: p.kind, page, rect: rect4(p.rect, "--rect"), color, width });
        break;
      case "line":
      case "arrow":
        specs.push({
          kind: p.kind,
          page,
          from: point(p.from, "--from"),
          to: point(p.to, "--to"),
          color,
          width,
        });
        break;
      case "text":
        if (!p.text) {
          throw usageError("A text box needs --text");
        }
        specs.push({
          kind: "text",
          page,
          rect: rect4(p.rect, "--rect"),
          text: p.text,
          color: parseColor(p.color, "black"),
          size: p.size ?? 12,
        });
        break;
      default:
        throw usageError("Unknown annotation kind");
    }
    for (const spec of specs) {
      engine.addAnnotation(spec);
    }
    return { result: { kind: p.kind, page: p.page, added: specs.length } };
  });
}

// ---------------------------------------------------------------------------------------
// form

export interface FormParams extends Edit {
  action: "list" | "fill";
  /** fill: field name → value ("true"/"false" for a checkbox, the option's value for a radio). */
  values?: Record<string, string | boolean>;
  flatten?: boolean;
}

export const fieldView = (page: number, f: FormField) => ({
  page: page + 1,
  name: f.name,
  label: f.label,
  kind: f.kind,
  value: f.kind === "checkbox" ? f.checked : f.value,
  // Radio buttons share a name, one entry per button: this says which one is selected.
  ...(f.kind === "checkbox" || f.kind === "radio" ? { checked: f.checked } : {}),
  options: f.options.length ? f.options : undefined,
  read_only: f.readOnly,
  required: f.required,
});

function allFields(engine: PdfEngine, pageCount: number) {
  const out: { page: number; field: FormField }[] = [];
  for (let page = 0; page < pageCount; page++) {
    for (const field of engine.listFields(page)) {
      out.push({ page, field });
    }
  }
  return out;
}

export function form(ctx: Ctx, p: FormParams) {
  if (p.action === "list") {
    return withPdf(ctx, p.file, p, ({ engine, info }) => {
      const fields = allFields(engine, info.pageCount).map((e) => fieldView(e.page, e.field));
      return {
        schema: "pdfoctopus.form-list/1",
        ok: true,
        file: p.file,
        xfa: info.form.xfa,
        count: fields.length,
        fields,
      };
    });
  }
  const values = Object.entries(p.values ?? {});
  if (values.length === 0 && !p.flatten) {
    throw usageError("Give at least one name=value, or --flatten");
  }
  return editPdf(ctx, "pdfoctopus.form-fill/1", p.file, p, ({ engine, info }) => {
    const fields = allFields(engine, info.pageCount);
    const filled: { name: string; value: string | boolean }[] = [];
    for (const [name, value] of values) {
      const boxes = fields.filter((e) => e.field.name === name);
      const first = boxes[0];
      if (!first) {
        const names = [...new Set(fields.map((e) => e.field.name))].slice(0, 20).join(", ");
        throw usageError(`There's no field named "${name}". Fields: ${names}`);
      }
      const kind = first.field.kind;
      if (kind === "radio") {
        const box = boxes.find((e) => e.field.value === String(value));
        if (!box) {
          const options = boxes.map((e) => e.field.value).join(", ");
          throw usageError(`"${name}" takes one of: ${options}`);
        }
        engine.setFieldValue(box.page, box.field.id, true);
      } else if (kind === "checkbox") {
        const on = typeof value === "boolean" ? value : /^(true|yes|on|1)$/i.test(value);
        engine.setFieldValue(first.page, first.field.id, on);
      } else {
        engine.setFieldValue(first.page, first.field.id, String(value));
      }
      filled.push({ name, value });
    }
    if (p.flatten) {
      engine.flattenForm();
    }
    return { result: { filled, flattened: !!p.flatten } };
  });
}

// ---------------------------------------------------------------------------------------
// redact

export interface RedactParams extends Edit {
  /** Areas to black out: each [page, x0, y0, x1, y1] (page 1-based). */
  rects?: (number[] | string)[];
  /** Text to find and black out, wherever it appears. */
  search?: string;
}

/** Most search-and-redact rounds before giving up (each handles up to 5000 matches). */
const MAX_REDACT_ROUNDS = 100;

export function redact(ctx: Ctx, p: RedactParams) {
  if (!p.rects?.length && !p.search) {
    throw usageError("Give --rect and/or --search");
  }
  return editPdf(ctx, "pdfoctopus.redact/1", p.file, p, ({ engine, info }) => {
    const before = pageTexts(engine, info.pageCount);
    for (const entry of p.rects ?? []) {
      const [page, ...box] = numbers(entry, 5, "--rect page,x0,y0,x1,y1");
      engine.addAnnotation({
        kind: "redact",
        page: onePage(page, info.pageCount, "the rect's page"),
        rect: box as [number, number, number, number],
      });
    }
    let matches = 0;
    let marked = 0;
    let pagesChanged = 0;
    let annotationsRemoved = 0;
    const apply = () => {
      marked += engine.info().redactionMarks;
      const applied = engine.applyRedactions();
      pagesChanged += applied.pages;
      annotationsRemoved += applied.annotationsRemoved;
    };
    if (p.search) {
      // The engine returns at most MAX_SEARCH_HITS matches at once, so keep going until a
      // fresh search finds nothing. A cap on rounds stops a match that won't go away.
      for (let round = 0; ; round++) {
        const { hits, truncated } = engine.search(p.search);
        if (hits.length === 0) {
          break;
        }
        if (round >= MAX_REDACT_ROUNDS) {
          throw fileError(
            `"${p.search}" still has matches after ${MAX_REDACT_ROUNDS} rounds of redaction. Nothing was written`,
          );
        }
        matches += hits.length;
        engine.markForRedaction(hits);
        apply();
        if (!truncated) {
          break;
        }
      }
    }
    // Area marks (and any left over) are applied too.
    if (engine.info().redactionMarks > 0) {
      apply();
    }
    if (marked === 0) {
      throw usageError(`Nothing to redact: "${p.search}" wasn't found`);
    }
    // The file is rebuilt in full. Read it back as anyone opening the saved file would.
    const saved = engine.save({ incremental: false });
    return {
      result: {
        marks: marked,
        search_matches: matches,
        pages_changed: pagesChanged,
        annotations_removed: annotationsRemoved,
        ...checkRedacted(ctx, saved, before, p),
      },
      bytes: saved,
    };
  });
}

/** Each page's text, or null when the file doesn't allow copying it. */
function pageTexts(engine: PdfEngine, count: number): string[] | null {
  try {
    return Array.from({ length: count }, (_, i) =>
      new TextDecoder().decode(engine.exportPage(i, { format: "text" })),
    );
  } catch {
    return null;
  }
}

/** Open the redacted bytes again and report whether the text is really gone. */
function checkRedacted(ctx: Ctx, saved: Uint8Array, before: string[] | null, p: RedactParams) {
  const engine = new PdfEngine();
  try {
    const opened = engine.open(saved);
    if (opened.needsPassword && !engine.authenticate(readPassword(ctx, p) ?? "")) {
      // An unchecked redaction is not one to publish, least of all over the original.
      throw fileError(
        "Couldn't reopen the redacted result to check that the text is gone (the password didn't unlock it). Nothing was written",
      );
    }
    const after = pageTexts(engine, engine.pageCount);
    const chars = (texts: string[] | null) => texts?.reduce((n, t) => n + t.length, 0) ?? null;
    const was = chars(before);
    const now = chars(after);
    const remaining = p.search ? engine.search(p.search).hits.length : null;
    // Never report success while the text is still readable.
    if (remaining) {
      throw fileError(
        `${remaining} match(es) of "${p.search}" are still readable after redaction. Nothing was written`,
      );
    }
    return {
      characters_before: was,
      characters_after: now,
      text_removed: was !== null && now !== null ? now < was : null,
      ...(remaining === null ? {} : { remaining_matches: remaining, text_gone: remaining === 0 }),
    };
  } finally {
    engine.close();
  }
}

// ---------------------------------------------------------------------------------------
// compress, password, edit-text

export interface CompressParams extends Edit {
  preset?: CompressPreset;
}

export function compress(ctx: Ctx, p: CompressParams) {
  const preset = p.preset ?? "balanced";
  if (!["high", "balanced", "smallest"].includes(preset)) {
    throw usageError("--preset must be high, balanced or smallest");
  }
  return editPdf(ctx, "pdfoctopus.compress/1", p.file, p, ({ engine }) => {
    const copy = engine.compressedCopy(preset);
    return { result: { preset, images_shrunk: copy.images }, bytes: copy.bytes };
  });
}

export interface PasswordCmdParams extends Edit {
  action: "set" | "remove";
  /** set: the new open password (from a file or standard input; not an MCP field). */
  new_password?: string;
  new_password_file?: string;
  /** set: also restrict these: print, copy, edit, annotate, fillForms, assemble. */
  deny?: string[];
  /** set with `deny`: the permissions (owner) password. */
  owner_password?: string;
  owner_password_file?: string;
}

export function password(ctx: Ctx, p: PasswordCmdParams) {
  return editPdf(ctx, `pdfoctopus.password-${p.action}/1`, p.file, p, ({ engine }) => {
    if (p.action === "remove") {
      engine.removePassword();
      return { result: { password: "removed" } };
    }
    const read = (value: string | undefined, file: string | undefined) =>
      value ?? (file ? readFileSync(ctx.confine.existing(file), "utf8").replace(/\r?\n$/, "") : "");
    const open = read(p.new_password, p.new_password_file);
    const owner = read(p.owner_password, p.owner_password_file);
    const permissions = {
      print: true,
      copy: true,
      edit: true,
      annotate: true,
      fillForms: true,
      assemble: true,
    };
    for (const name of p.deny ?? []) {
      if (!(name in permissions)) {
        throw usageError(`Unknown permission "${name}"`);
      }
      permissions[name as keyof typeof permissions] = false;
    }
    engine.setPassword({ openPassword: open, permissionsPassword: owner, permissions });
    return { result: { password: "set", open_password: !!open, denied: p.deny ?? [] } };
  });
}

export interface EditTextParams extends Edit {
  page: number;
  /** The line's id, from `text --lines`. */
  line: number;
  /** The line's current text, so a stale id is caught. */
  expected: string;
  /** What it should say. */
  new_text: string;
}

export function editText(ctx: Ctx, p: EditTextParams) {
  return editPdf(ctx, "pdfoctopus.edit-text/1", p.file, p, ({ engine, info }) => {
    const index = onePage(p.page, info.pageCount, "--page");
    const edit = engine.editTextLine(index, Number(p.line), p.expected, p.new_text);
    const c = edit.check;
    return {
      result: {
        page: p.page,
        line: p.line,
        font: c.font,
        fallback_font: c.fallback,
        missing_characters: c.missing,
        too_wide: c.tooWide,
      },
    };
  });
}
