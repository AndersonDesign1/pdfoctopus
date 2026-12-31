#!/usr/bin/env bun
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pdfoctopus: the command line and MCP server. Run with Bun: `bun packages/cli/src/main.ts`.

import { run } from "./cli";

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const pending: Promise<void>[] = [];
const write = (stream: NodeJS.WriteStream, text: string) =>
  new Promise<void>((resolve) => void stream.write(text, () => resolve()));

const code = await run(process.argv.slice(2), {
  stdout: (text) => pending.push(write(process.stdout, text)),
  stderr: (text) => pending.push(write(process.stderr, text)),
  readStdin,
  async serveMcp(roots) {
    // Loaded only for `mcp`, so the other commands start faster.
    const { serveStdio } = await import("./mcp");
    await serveStdio(roots);
  },
});
// The MCP server returns only when its client has gone, and then the process should end too.
await Promise.all(pending);
process.exit(code);
