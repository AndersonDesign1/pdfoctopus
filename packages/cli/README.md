<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# PDFoctopus command line and MCP server

The editor's engine without the window: read, change and save PDFs from a terminal, a script or
an AI agent. Everything runs on your computer. Nothing is sent anywhere.

## Run it

You need [Bun](https://bun.sh) 1.3+. From the repository root:

```bash
bun install
bun run cli -- info invoice.pdf
# or: bun packages/cli/src/main.ts info invoice.pdf
```

## Commands

Pages are 1-based and take ranges: `1-3,5`, `4-`, `all`. Rects are `x0,y0,x1,y1` in PDF points
from the page's top-left corner, as the page is shown.

| Command                                                                 | Does                                               |
| ----------------------------------------------------------------------- | -------------------------------------------------- |
| `info <file>`                                                           | Pages, metadata, password, form, signatures        |
| `text <file> [--pages 1-3] [--lines]`                                   | Page text; `--lines` adds line ids for `edit-text` |
| `search <file> <query>`                                                 | Matches with page and rect                         |
| `render <file> --page N [--scale 2] -o page.png`                        | A page as a PNG                                    |
| `pages rotate\|delete\|move\|extract\|split\|merge <file> ...`          | Page operations (`--help` shows the options)       |
| `annotate highlight\|underline\|strikeout\|note\|rectangle\|... <file>` | Markup                                             |
| `form list <file>` / `form fill <file> name=value... [--flatten]`       | Read and fill form fields                          |
| `redact <file> --rect page,x0,y0,x1,y1 \| --search text`                | Remove text for good, then checks it is gone       |
| `compress <file> --preset high\|balanced\|smallest`                     | A smaller copy                                     |
| `password set\|remove <file>`                                           | Add or remove a password                           |
| `edit-text <file> --page N --line ID --expected "old" --text "new"`     | Replace one line of text                           |

Commands that change a file need `-o <new file>` or `--in-place`. They never replace an existing
file unless you add `--force`, and `--dry-run` writes nothing and says what would happen.

**Saving.** Changes are appended to the file, so the original bytes stay as they were and
signatures stay valid (`save_mode: "incremental"`). Redaction, compression and passwords have to
rebuild the whole file (`"rewrite"`). If a file can't be saved incrementally, the command stops
and asks you to pass `--rewrite`.

**Passwords** never go on the command line, where `ps` would show them: use
`--password-file <path>` or `--password-stdin`. For `password set`, the new password comes from
`--new-password-file` or `--new-password-stdin`.

**Machine output.** `--json` prints one object with `"schema": "pdfoctopus.<name>/1"`. Errors
are `{"schema":"pdfoctopus.error/1","ok":false,"exit_code":N,"error":"..."}`.

**Exit codes:** 0 ok, 1 usage (or an output that would overwrite something), 2 bad or
unsupported file, 3 wrong or missing password.

## MCP server

`pdfoctopus mcp [--root <folder>]...` speaks the
[Model Context Protocol](https://modelcontextprotocol.io) over standard input and output. Tools:
`info`, `text`, `search`, `render` (returns a PNG image), `pages`, `annotate`, `form`, `redact`,
`compress`, `edit_text`.

- Changes go to `output`, or to the file itself only with `in_place: true`. `dry_run: true`
  writes nothing. An `output` that exists is refused.
- With `--root`, every path a tool reads or writes must resolve (symlinks followed) inside a
  root, or the call is refused. Give each folder the agent may use. Without `--root` there is no
  limit, so give it one.
- Passwords only through `password_file`.

Add it to an agent client (for example Claude Desktop's or Claude Code's MCP settings):

```json
{
  "mcpServers": {
    "pdfoctopus": {
      "command": "bun",
      "args": [
        "/path/to/pdfoctopus/packages/cli/src/main.ts",
        "mcp",
        "--root",
        "/path/to/pdfs"
      ]
    }
  }
}
```

## Not done yet

Acting on the document open in the running app (each call as one undo step), and a single-file
program made with `bun build --compile`.
