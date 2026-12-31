// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Running commands in tests, with a folder for what they write.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll } from "vitest";
import type { Io } from "./cli";
import { run } from "./cli";

export const fixtures = join(import.meta.dirname, "..", "..", "..", "fixtures");
export const invoice = join(fixtures, "generated", "invoice.pdf");
export const encrypted = join(fixtures, "generated", "encrypted-aes256.pdf");
export const w9 = join(fixtures, "public-domain", "irs-form-w9.pdf");

export let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pdfoctopus-cli-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Run a command in process. */
export async function cli(args: string[], stdin = "") {
  let stdout = "";
  let stderr = "";
  const io: Io = {
    stdout: (t) => {
      stdout += t;
    },
    stderr: (t) => {
      stderr += t;
    },
    readStdin: async () => stdin,
    serveMcp: async () => {},
  };
  const code = await run(args, io);
  return { code, stdout, stderr, json: () => JSON.parse(stdout) };
}

export const out = (name: string) => join(dir, name);
export const bytes = (path: string) => new Uint8Array(readFileSync(path));
