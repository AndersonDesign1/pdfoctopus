// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A small argument parser: positionals, `--flag`, `--key value`, `--key=value`, and `-o`.

import { usageError } from "./errors";

/** Flags that take no value. Everything else starting with "--" takes one. */
const BOOLEAN = new Set([
  "json",
  "in-place",
  "dry-run",
  "force",
  "rewrite",
  "password-stdin",
  "new-password-stdin",
  "lines",
  "flatten",
  "help",
]);

/** Flags that may be given more than once. */
const REPEATABLE = new Set(["rect"]);

export interface Parsed {
  positional: string[];
  flags: Map<string, string | true>;
  repeated: Map<string, string[]>;
}

export function parseArgs(argv: readonly string[]): Parsed {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  const repeated = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith("-") || arg === "-") {
      positional.push(arg);
      continue;
    }
    let name = arg === "-o" ? "output" : arg.replace(/^--?/, "");
    if (arg.startsWith("-") && !arg.startsWith("--") && arg !== "-o") {
      // A negative number such as -90 is a value, not a flag.
      if (/^-\d/.test(arg)) {
        positional.push(arg);
        continue;
      }
      throw usageError(`Unknown option ${arg}`);
    }
    let value: string | undefined;
    const eq = name.indexOf("=");
    if (eq >= 0) {
      value = name.slice(eq + 1);
      name = name.slice(0, eq);
    }
    if (BOOLEAN.has(name)) {
      flags.set(name, true);
      continue;
    }
    if (value === undefined) {
      const next = argv[++i];
      if (next === undefined) throw usageError(`--${name} needs a value`);
      value = next;
    }
    if (REPEATABLE.has(name)) repeated.set(name, [...(repeated.get(name) ?? []), value]);
    else flags.set(name, value);
  }
  return { positional, flags, repeated };
}

export const str = (p: Parsed, name: string): string | undefined => {
  const v = p.flags.get(name);
  return typeof v === "string" ? v : undefined;
};

export const bool = (p: Parsed, name: string): boolean => p.flags.get(name) === true;

export function num(p: Parsed, name: string): number | undefined {
  const v = str(p, name);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw usageError(`--${name} must be a number`);
  return n;
}
