// SPDX-License-Identifier: AGPL-3.0-or-later

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "./mcp";

const invoice = join(import.meta.dirname, "..", "..", "..", "fixtures", "generated", "invoice.pdf");

let base: string;
let root: string;
beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "pdfoctopus-mcp-")));
  root = join(base, "root");
  mkdirSync(root);
  copyFileSync(invoice, join(root, "invoice.pdf"));
  copyFileSync(invoice, join(base, "outside.pdf"));
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

async function connect(roots: string[]) {
  const server = createServer(roots);
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const textOf = (r: unknown) =>
  ((r as { content: { type: string; text?: string }[] }).content[0] as { text: string }).text;

describe("MCP server", () => {
  it("initializes, lists tools, and calls one", async () => {
    const client = await connect([root]);
    expect(client.getServerVersion()?.name).toBe("pdfoctopus");
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const name of [
      "info",
      "text",
      "search",
      "render",
      "pages",
      "annotate",
      "form",
      "redact",
      "compress",
      "edit_text",
    ]) {
      expect(names).toContain(name);
    }
    const result = await client.callTool({
      name: "info",
      arguments: { file: join(root, "invoice.pdf") },
    });
    expect(JSON.parse(textOf(result))).toMatchObject({
      schema: "pdfoctopus.info/1",
      page_count: 1,
    });
    await client.close();
  });

  it("render returns PNG image content", async () => {
    const client = await connect([root]);
    const result = (await client.callTool({
      name: "render",
      arguments: { file: join(root, "invoice.pdf"), page: 1, scale: 0.5 },
    })) as { content: { type: string; mimeType?: string; data?: string }[] };
    const image = result.content.find((c) => c.type === "image");
    expect(image?.mimeType).toBe("image/png");
    expect(
      Buffer.from(image?.data ?? "", "base64")
        .subarray(1, 4)
        .toString(),
    ).toBe("PNG");
    await client.close();
  });

  it("changes only go to output, or in place when asked, and dry_run writes nothing", async () => {
    const client = await connect([root]);
    const file = join(root, "invoice.pdf");
    const args = { file, action: "rotate", degrees: 90 };
    const refused = await client.callTool({ name: "pages", arguments: args });
    expect(refused.isError).toBe(true);
    const output = join(root, "rotated.pdf");
    await client.callTool({ name: "pages", arguments: { ...args, output, dry_run: true } });
    expect(existsSync(output)).toBe(false);
    const done = await client.callTool({ name: "pages", arguments: { ...args, output } });
    expect(done.isError).toBeFalsy();
    expect(existsSync(output)).toBe(true);
    await client.close();
  });

  it("refuses paths outside the roots", async () => {
    const client = await connect([root]);
    const outside = join(base, "outside.pdf");
    const read = await client.callTool({ name: "info", arguments: { file: outside } });
    expect(read.isError).toBe(true);
    expect(textOf(read)).toContain("outside the folders");
    const write = await client.callTool({
      name: "pages",
      arguments: {
        action: "rotate",
        degrees: 90,
        file: join(root, "invoice.pdf"),
        output: join(base, "x.pdf"),
      },
    });
    expect(write.isError).toBe(true);
    expect(existsSync(join(base, "x.pdf"))).toBe(false);
    await client.close();
  });
});
