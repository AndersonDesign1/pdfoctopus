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
      // "--force=false" must not quietly mean "--force".
      if (value !== undefined) {
        throw usageError(`--${name} doesn't take a value`);
      }
      flags.set(name, true);
      continue;
    }
    if (value === undefined) {
      const next = argv[++i];
      if (next === undefined) {
        throw usageError(`--${name} needs a value`);
      }
      value = next;
    }
    if (REPEATABLE.has(name)) {
      repeated.set(name, [...(repeated.get(name) ?? []), value]);
    } else {
      flags.set(name, value);
    }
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
  if (v === undefined) {
    return undefined;
  }
  // Number("") and Number(" ") are 0, which would pass for a real operand.
  const n = v.trim() === "" ? Number.NaN : Number(v);
  if (!Number.isFinite(n)) {
    throw usageError(`--${name} must be a number`);
  }
  return n;
}

const READ = ["json", "help", "password-file", "password-stdin"];
const EDIT = [...READ, "output", "in-place", "dry-run", "force", "rewrite"];

/** The options each command understands. Anything else is a typo and must not be ignored. */
const OPTIONS: Record<string, readonly string[]> = {
  info: READ,
  text: [...READ, "pages", "lines"],
  search: READ,
  render: [...READ, "page", "scale", "output", "force", "dry-run"],
  pages: [...EDIT, "pages", "degrees", "to", "ranges", "every"],
  annotate: [
    ...EDIT,
    "page",
    "search",
    "from",
    "to",
    "rect",
    "at",
    "text",
    "color",
    "width",
    "size",
  ],
  form: [...EDIT, "flatten"],
  redact: [...EDIT, "rect", "search"],
  compress: [...EDIT, "preset"],
  password: [...EDIT, "new-password-stdin", "new-password-file", "owner-password-file", "deny"],
  "edit-text": [...EDIT, "page", "line", "expected", "text"],
  mcp: ["help", "json", "root"],
};

/** Refuse an option the command doesn't have, before anything is opened. */
export function checkOptions(command: string, p: Parsed): void {
  const known = OPTIONS[command];
  if (!known) {
    return;
  }
  const given = [...p.flags.keys(), ...p.repeated.keys()];
  const unknown = given.find((name) => !known.includes(name));
  if (unknown) {
    throw usageError(`${command} has no option --${unknown}`);
  }
}

/** Whether `--json` was given as an option (not as text after `--` or as another option's value). */
export function wantsJson(argv: readonly string[]): boolean {
  try {
    return bool(parseArgs(argv), "json");
  } catch {
    // The arguments don't parse, but errors are still wanted as JSON when "--json" is an
    // option. Walk them the way parseArgs does, skipping what it would reject, so an option's
    // value (even "--" or "--json") is never read as an option, and "--" ends the options.
    let json = false;
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i] as string;
      if (arg === "--") {
        break;
      }
      if (!arg.startsWith("-") || arg === "-") {
        continue;
      }
      if (arg === "-o") {
        i++;
        continue;
      }
      if (!arg.startsWith("--")) {
        continue;
      }
      const body = arg.slice(2);
      const eq = body.indexOf("=");
      const name = eq >= 0 ? body.slice(0, eq) : body;
      if (BOOLEAN.has(name)) {
        if (name === "json" && eq < 0) {
          json = true;
        }
        continue;
      }
      if (eq < 0) {
        i++;
      }
    }
    return json;
  }
}
