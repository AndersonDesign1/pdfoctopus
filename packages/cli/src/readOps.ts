// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The commands that only read a file: info, text, search, render. Each returns a plain object
// whose "schema" field names its shape and version, so scripts and agents can rely on it.

import type { PdfEngine } from "@pdfoctopus/core/engine";
import { usageError } from "./errors";
import { onePage, selectPages } from "./pages";
import type { Ctx, PasswordParams } from "./session";
import { isSameFile, withPdf, writeNew } from "./session";

export interface FileParams extends PasswordParams {
  file: string;
}

const decoder = new TextDecoder();

export function info(ctx: Ctx, p: FileParams) {
  return withPdf(ctx, p.file, p, ({ engine, info: doc }) => {
    const signatures = engine.signatureFields();
    return {
      schema: "pdfoctopus.info/1",
      ok: true,
      file: p.file,
      format: doc.metadata.format ?? null,
      page_count: doc.pageCount,
      pages: doc.pages.map((size, i) => ({
        page: i + 1,
        width: round(size.width),
        height: round(size.height),
        label: doc.labels[i] ?? null,
      })),
      metadata: { ...doc.metadata, format: undefined, encryption: undefined },
      encrypted: doc.security.encrypted,
      encryption: doc.security.method ?? null,
      permissions: doc.security.permissions,
      form: { fields: doc.form.fields, xfa: doc.form.xfa },
      signatures: {
        fields: signatures.length,
        signed: signatures.filter((s) => s.signed).length,
        list: signatures.map((s) => ({ name: s.name, page: s.page + 1, signed: s.signed })),
      },
      redaction_marks: doc.redactionMarks,
    };
  });
}

export interface TextParams extends FileParams {
  /** "1-3,5", "4-" or "all". */
  pages?: string;
  /** Also list each line with its id, box and whether it can be edited (for edit-text). */
  lines?: boolean;
}

export function text(ctx: Ctx, p: TextParams) {
  return withPdf(ctx, p.file, p, ({ engine, info: doc }) => {
    const pages = selectPages(p.pages, doc.pageCount).map((index) => ({
      page: index + 1,
      text: decoder.decode(engine.exportPage(index, { format: "text" })).replace(/\n+$/, ""),
      ...(p.lines ? { lines: lines(engine, index) } : {}),
    }));
    return { schema: "pdfoctopus.text/1", ok: true, file: p.file, pages };
  });
}

function lines(engine: PdfEngine, index: number) {
  return engine.listTextLines(index).lines.map((l) => ({
    id: l.id,
    text: l.text,
    rect: l.rect.map(round),
    editable: l.editable,
    reason: l.reason,
  }));
}

export interface SearchParams extends FileParams {
  query: string;
}

export function search(ctx: Ctx, p: SearchParams) {
  if (!p.query?.trim()) {
    throw usageError("Give some text to search for");
  }
  return withPdf(ctx, p.file, p, ({ engine }) => {
    const { hits, truncated } = engine.search(p.query);
    return {
      schema: "pdfoctopus.search/1",
      ok: true,
      file: p.file,
      query: p.query,
      count: hits.length,
      truncated,
      hits: hits.map((h) => ({ page: h.page + 1, rect: bounds(h.quads) })),
    };
  });
}

export interface RenderParams extends FileParams {
  page: number;
  scale?: number;
  output?: string;
  force?: boolean;
  /** Draw the page but write nothing. */
  dry_run?: boolean;
}

/** Biggest picture made, so a huge page at a high scale can't use all the memory. */
const MAX_PIXELS = 40_000_000;

export function render(ctx: Ctx, p: RenderParams) {
  const scale = p.scale ?? 1.5;
  if (!(scale >= 0.1 && scale <= 8)) {
    throw usageError("--scale must be between 0.1 and 8");
  }
  // Checked before the work, so a refused output doesn't cost a render.
  const target = p.output ? ctx.confine.forWrite(p.output) : null;
  // Never write picture bytes over the PDF being read.
  const inputReal = ctx.confine.existing(p.file);
  if (target && (target === inputReal || isSameFile(target, inputReal))) {
    throw usageError("--output is the input file. Pick another name for the picture");
  }
  return withPdf(ctx, p.file, p, ({ engine, info: doc }) => {
    const index = onePage(p.page, doc.pageCount, "--page");
    const size = doc.pages[index] as { width: number; height: number };
    if (size.width * size.height * scale * scale > MAX_PIXELS) {
      throw usageError("That picture would be too big. Use a smaller --scale");
    }
    const png = engine.renderPagePng(index, scale);
    const written = !!target && !p.dry_run;
    if (target && written) {
      writeNew(target, png, p.force);
    }
    return {
      result: {
        schema: "pdfoctopus.render/1",
        ok: true,
        file: p.file,
        page: index + 1,
        scale,
        width: Math.round(size.width * scale),
        height: Math.round(size.height * scale),
        output: target,
        dry_run: !!p.dry_run,
        written,
        bytes: png.byteLength,
      },
      png,
    };
  });
}

/** The box around quads ([ulx,uly,urx,ury,llx,lly,lrx,lry] each), as [x0, y0, x1, y1]. */
function bounds(quads: readonly (readonly number[])[]): number[] {
  const xs = quads.flatMap((q) => [q[0], q[2], q[4], q[6]] as number[]);
  const ys = quads.flatMap((q) => [q[1], q[3], q[5], q[7]] as number[]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(round);
}

const round = (n: number) => Math.round(n * 100) / 100;
