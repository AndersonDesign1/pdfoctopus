// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the command line prints when it isn't asked for JSON.

export const HELP = `pdfoctopus: work with PDFs from the command line. Everything runs on this computer.

Reading:
  info <file>                       pages, metadata, password, form and signatures
  text <file> [--pages 1-3,5] [--lines]
  search <file> <query>
  render <file> --page N [--scale 2] -o page.png

Changing (write with -o <file> or --in-place; add --dry-run to see what would happen):
  pages rotate <file> [--pages 1-3] --degrees 90
  pages delete <file> --pages 2,4-
  pages move <file> --pages 3 --to 1
  pages extract <file> --pages 1-3,5 -o part.pdf
  pages split <file> --ranges 1-3,4- -o <folder>     (or --every N)
  pages merge <file> <more.pdf>... -o merged.pdf
  annotate highlight|underline|strikeout <file> --page N --search "text" [--color yellow]
  annotate note <file> --page N --at x,y --text "..."
  annotate rectangle|ellipse <file> --page N --rect x0,y0,x1,y1
  annotate line|arrow <file> --page N --from x,y --to x,y
  annotate text <file> --page N --rect x0,y0,x1,y1 --text "..." [--size 12]
  form list <file>
  form fill <file> name=value... [--flatten]
  redact <file> --rect page,x0,y0,x1,y1 ... | --search "text"   (rewrites the whole file)
  compress <file> [--preset high|balanced|smallest]            (rewrites the whole file)
  password set <file> --new-password-file F | --new-password-stdin
           [--deny print,copy,edit,annotate,fillForms,assemble --owner-password-file F]
  password remove <file>
  edit-text <file> --page N --line ID --expected "old" --text "new"

Serving AI agents:
  mcp [--root <folder>]...          MCP server on standard input and output

Options for every command:
  --json                  machine-readable output ({"schema":"pdfoctopus.<name>/1", ...})
  --password-file <path>  the file's password, first line of a file
  --password-stdin        the file's password, from standard input
  --force                 let -o replace an existing file
  --rewrite               agree to rebuild the whole file when it can't be saved incrementally

Rects are x0,y0,x1,y1 in PDF points from the page's top-left corner, as the page is shown.
Pages are 1-based and can be ranges: 1-3,5  4-  all.
Exit codes: 0 ok, 1 usage, 2 bad or unsupported file, 3 wrong or missing password.
`;

type Result = Record<string, unknown>;

/** A readable version of a result. Scripts should use --json instead. */
export function human(r: Result): string {
  switch (r.schema) {
    case "pdfoctopus.info/1":
      return info(r);
    case "pdfoctopus.text/1": {
      const pages = r.pages as {
        page: number;
        text: string;
        lines?: { id: number; text: string }[];
      }[];
      return pages
        .map((p) => {
          const body = p.lines ? p.lines.map((l) => `${l.id}\t${l.text}`).join("\n") : p.text;
          return pages.length > 1 || p.lines ? `--- page ${p.page} ---\n${body}` : body;
        })
        .join("\n");
    }
    case "pdfoctopus.search/1": {
      const hits = r.hits as { page: number; rect: number[] }[];
      const lines = hits.map((h) => `page ${h.page}\t${h.rect.join(", ")}`);
      return [
        `${r.count} match${r.count === 1 ? "" : "es"}${r.truncated ? " (more not shown)" : ""}`,
        ...lines,
      ].join("\n");
    }
    case "pdfoctopus.form-list/1": {
      const fields = r.fields as {
        page: number;
        name: string;
        kind: string;
        value: unknown;
        checked?: boolean;
      }[];
      // A radio group has one entry per button, all with a value: "checked" says which is on.
      const mark = (f: (typeof fields)[number]) =>
        f.kind === "radio" ? (f.checked ? " (selected)" : " (not selected)") : "";
      return fields.length
        ? fields
            .map((f) => `p${f.page}\t${f.kind}\t${f.name} = ${JSON.stringify(f.value)}${mark(f)}`)
            .join("\n")
        : "No form fields";
    }
    case "pdfoctopus.render/1":
      return r.dry_run
        ? `Dry run: would write ${r.output ?? "(nowhere: no output given)"} (${r.width} x ${r.height})`
        : `Wrote ${r.output} (${r.width} x ${r.height})`;
  }
  return saved(r);
}

function info(r: Result): string {
  const meta = r.metadata as Record<string, string | undefined>;
  const sigs = r.signatures as { fields: number; signed: number };
  const form = r.form as { fields: number; xfa: string };
  const lines = [
    `${r.file}: ${r.page_count} page${r.page_count === 1 ? "" : "s"}${r.format ? `, ${r.format}` : ""}`,
    ...Object.entries(meta)
      .filter(([, v]) => v)
      .map(([k, v]) => `  ${k}: ${v}`),
    `  password: ${r.encrypted ? r.encryption : "none"}`,
    `  form fields: ${form.fields}${form.xfa !== "none" ? ` (XFA ${form.xfa})` : ""}`,
    `  signatures: ${sigs.signed} signed of ${sigs.fields} fields`,
  ];
  return lines.join("\n");
}

function saved(r: Result): string {
  const extra = Object.entries(r)
    .filter(
      ([k]) =>
        ![
          "schema",
          "ok",
          "file",
          "output",
          "in_place",
          "dry_run",
          "written",
          "save_mode",
          "bytes",
        ].includes(k),
    )
    .map(([k, v]) => `  ${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`);
  const where = r.output ?? "(nowhere: no output given)";
  const head = r.dry_run
    ? `Dry run: would write ${where} (${r.save_mode} save, ${r.bytes} bytes)`
    : `Wrote ${where} (${r.save_mode} save, ${r.bytes} bytes)`;
  return [head, ...extra].join("\n");
}
