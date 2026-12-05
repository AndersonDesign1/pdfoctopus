// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A small static server for the offline tests, serving a build the way the live site does
// (Cloudflare Workers static assets, wrangler.jsonc): the headers in its `_headers` file, and
// single-page-app fallback, so any path that isn't a file gets index.html with status 200.
// A test can switch it to another build (a new deploy), make paths fail or hang, and stop it.

import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { Socket } from "node:net";
import { extname, join, normalize } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
};

/** What a path does instead of being served normally. */
export type Fault = "error" | "hang";

export interface TestServer {
  /** The origin, e.g. http://127.0.0.1:43123 */
  url: string;
  /** Serve another build from now on (a new deploy). */
  setRoot(root: string): void;
  /** Make a path (e.g. "/") fail with a 500 or never answer; undefined serves it again. */
  setFault(path: string, fault: Fault | undefined): void;
  stop(): Promise<void>;
}

/** The rules in a `_headers` file: a path pattern (a trailing * matches the rest), then headers. */
function readHeaders(root: string): { pattern: string; headers: [string, string][] }[] {
  const file = join(root, "_headers");
  if (!existsSync(file)) return [];
  const rules: { pattern: string; headers: [string, string][] }[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      rules.push({ pattern: line.trim(), headers: [] });
      continue;
    }
    const colon = line.indexOf(":");
    if (colon > 0) {
      rules.at(-1)?.headers.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
    }
  }
  return rules;
}

function matches(pattern: string, path: string): boolean {
  return pattern.endsWith("*") ? path.startsWith(pattern.slice(0, -1)) : pattern === path;
}

export async function serve(initialRoot: string): Promise<TestServer> {
  let root = initialRoot;
  const faults = new Map<string, Fault>();
  const sockets = new Set<Socket>();
  const server: Server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    const fault = faults.get(path);
    if (fault === "hang") return;
    if (fault === "error") {
      res.writeHead(500, { "Content-Type": "text/plain" }).end("Server error");
      return;
    }
    let file = normalize(join(root, path));
    const isFile = file.startsWith(root) && existsSync(file) && statSync(file).isFile();
    const hidden = path === "/_headers";
    if (!isFile || hidden) file = join(root, "index.html");
    const headers: Record<string, string> = {
      "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
    };
    if (isFile && !hidden) {
      for (const rule of readHeaders(root)) {
        if (matches(rule.pattern, path)) for (const [k, v] of rule.headers) headers[k] = v;
      }
    }
    res.writeHead(200, headers).end(req.method === "HEAD" ? undefined : readFileSync(file));
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The test server has no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    setRoot(next) {
      root = next;
    },
    setFault(path, fault) {
      if (fault) faults.set(path, fault);
      else faults.delete(path);
    },
    stop() {
      for (const socket of sockets) socket.destroy();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
