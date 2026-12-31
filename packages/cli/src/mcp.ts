// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The MCP server: the same operations as the command line, as tools for an AI agent, over
// standard input and output. Nothing here touches the network. With --root, every path a tool
// reads or writes must resolve inside one of the roots (confine.ts).

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import type { Confiner } from "./confine";
import { createConfiner } from "./confine";
import type { PagesParams } from "./editOps";
import { annotate, compress, editText, form, pages, redact } from "./editOps";
import { asCliError } from "./errors";
import { info, render, search, text } from "./readOps";
import type { Ctx } from "./session";

const NOTE =
  "Pages are 1-based. Rects are [x0,y0,x1,y1] in PDF points, measured from the page's top-left corner as the page is shown.";

const file = z.string().describe("Path to the PDF");
const passwordFile = z
  .string()
  .optional()
  .describe("Path to a file holding the PDF's password (first line)");
const pageSpec = z.string().optional().describe('Pages like "1-3,5", "4-" or "all"');

/** Fields every tool that changes a file takes. */
const writes = {
  output: z.string().optional().describe("Where to write the result. Must not exist yet"),
  in_place: z.boolean().optional().describe("Change the file itself instead of writing output"),
  dry_run: z.boolean().optional().describe("Write nothing; report what would change"),
  rewrite: z
    .boolean()
    .optional()
    .describe("Allow rebuilding the whole file if it can't be saved incrementally"),
};

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
interface ToolResult {
  [key: string]: unknown;
  content: Content[];
  isError?: boolean;
}

const ok = (result: unknown, extra: Content[] = []): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(result) }, ...extra],
});

/** Run an operation; its failure becomes a tool error the agent can read, not a crash. */
function guard(fn: () => ToolResult): ToolResult {
  try {
    return fn();
  } catch (err) {
    const message =
      err instanceof Error && err.name === "ConfinementError"
        ? err.message
        : asCliError(err).message;
    return { isError: true, content: [{ type: "text", text: message }] };
  }
}

export function createServer(
  roots: string[],
  confine: Confiner = createConfiner(roots),
): McpServer {
  const ctx: Ctx = { confine };
  const server = new McpServer({ name: "pdfoctopus", version: "0.0.0" });
  const describe = (first: string) => `${first}\n${NOTE}`;

  server.registerTool(
    "info",
    {
      description: describe("Report a PDF's pages, metadata, password, form and signatures."),
      inputSchema: { file, password_file: passwordFile },
    },
    (a) => guard(() => ok(info(ctx, a))),
  );

  server.registerTool(
    "text",
    {
      description: describe(
        "Read the text of some pages. With lines, also list each line's id (for edit_text).",
      ),
      inputSchema: {
        file,
        pages: pageSpec,
        lines: z.boolean().optional(),
        password_file: passwordFile,
      },
    },
    (a) => guard(() => ok(text(ctx, a))),
  );

  server.registerTool(
    "search",
    {
      description: describe("Find text in a PDF; returns each match's page and rect."),
      inputSchema: { file, query: z.string(), password_file: passwordFile },
    },
    (a) => guard(() => ok(search(ctx, a))),
  );

  server.registerTool(
    "render",
    {
      description: describe("Draw one page as a PNG image."),
      inputSchema: {
        file,
        page: z.number().int().min(1),
        scale: z.number().optional().describe("1 is 72 dpi; default 1.5; at most 8"),
        output: z.string().optional().describe("Also save the PNG here (must not exist yet)"),
        password_file: passwordFile,
      },
    },
    (a) =>
      guard(() => {
        const { result, png } = render(ctx, a);
        return ok(result, [
          { type: "image", data: Buffer.from(png).toString("base64"), mimeType: "image/png" },
        ]);
      }),
  );

  server.registerTool(
    "pages",
    {
      description: describe(
        "Rotate, delete, move, extract, split or merge pages. extract and split make new files.",
      ),
      inputSchema: {
        action: z.enum(["rotate", "delete", "move", "extract", "split", "merge"]),
        file,
        pages: pageSpec,
        degrees: z.number().optional().describe("rotate: 90, 180, 270 or -90 (clockwise)"),
        to: z.number().int().optional().describe("move: the position the first moved page gets"),
        ranges: z.string().optional().describe('split: one new file per range, e.g. "1-3,4-"'),
        every: z.number().int().optional().describe("split: pages per new file"),
        more: z.array(z.string()).optional().describe("merge: files to append after `file`"),
        ...writes,
        password_file: passwordFile,
      },
    },
    (a) => guard(() => ok(pages(ctx, { ...a, force: false } as PagesParams))),
  );

  server.registerTool(
    "annotate",
    {
      description: describe(
        "Add a highlight, underline, strikeout, note, rectangle, ellipse, line, arrow or text box.",
      ),
      inputSchema: {
        kind: z.enum([
          "highlight",
          "underline",
          "strikeout",
          "note",
          "rectangle",
          "ellipse",
          "line",
          "arrow",
          "text",
        ]),
        file,
        page: z.number().int().min(1),
        search: z.string().optional().describe("Text markup: mark every match on the page"),
        from: z.array(z.number()).length(2).optional().describe("[x, y] start"),
        to: z.array(z.number()).length(2).optional().describe("[x, y] end"),
        rect: z.array(z.number()).length(4).optional(),
        at: z.array(z.number()).length(2).optional().describe("note: [x, y] of its icon"),
        text: z.string().optional(),
        color: z.string().optional().describe('A name, "#rrggbb", or "r,g,b" from 0 to 1'),
        width: z.number().optional(),
        size: z.number().optional().describe("text box: font size in points"),
        ...writes,
        password_file: passwordFile,
      },
    },
    (a) => guard(() => ok(annotate(ctx, { ...a, force: false }))),
  );

  server.registerTool(
    "form",
    {
      description: describe("List a PDF's form fields, or fill them in (and optionally flatten)."),
      inputSchema: {
        action: z.enum(["list", "fill"]),
        file,
        values: z
          .record(z.string(), z.union([z.string(), z.boolean()]))
          .optional()
          .describe("fill: field name to value. Checkbox: true/false. Radio: the option's value"),
        flatten: z.boolean().optional().describe("fill: turn the fields into plain page content"),
        ...writes,
        password_file: passwordFile,
      },
    },
    (a) => guard(() => ok(form(ctx, { ...a, force: false }))),
  );

  server.registerTool(
    "redact",
    {
      description: describe(
        "Permanently remove text and images under areas or matches of some text. Rewrites the whole file.",
      ),
      inputSchema: {
        file,
        areas: z
          .array(z.object({ page: z.number().int().min(1), rect: z.array(z.number()).length(4) }))
          .optional(),
        search: z.string().optional().describe("Redact every match of this text"),
        ...writes,
        password_file: passwordFile,
      },
    },
    (a) =>
      guard(() =>
        ok(
          redact(ctx, {
            ...a,
            rects: a.areas?.map((r) => [r.page, ...r.rect]),
            force: false,
          }),
        ),
      ),
  );

  server.registerTool(
    "compress",
    {
      description: describe("Make a smaller copy of a PDF. Rewrites the whole file."),
      inputSchema: {
        file,
        preset: z.enum(["high", "balanced", "smallest"]).optional(),
        ...writes,
        password_file: passwordFile,
      },
    },
    (a) => guard(() => ok(compress(ctx, { ...a, force: false }))),
  );

  server.registerTool(
    "edit_text",
    {
      description: describe(
        "Replace one line of text in place. Get the line id and its text from the text tool with lines.",
      ),
      inputSchema: {
        file,
        page: z.number().int().min(1),
        line: z.number().int().min(0),
        expected: z.string().describe("The line's current text, to catch a stale id"),
        text: z.string().describe("The new text"),
        ...writes,
        password_file: passwordFile,
      },
    },
    ({ text: newText, ...a }) =>
      guard(() => ok(editText(ctx, { ...a, new_text: newText, force: false }))),
  );

  return server;
}

/** Serve on standard input and output until the client disconnects. */
export async function serveStdio(roots: string[]): Promise<void> {
  const server = createServer(roots);
  const closed = new Promise<void>((resolve) => {
    server.server.onclose = resolve;
  });
  await server.connect(new StdioServerTransport());
  // The transport doesn't notice the client closing our input, so end when it does.
  process.stdin.once("end", () => void server.close());
  await closed;
}
