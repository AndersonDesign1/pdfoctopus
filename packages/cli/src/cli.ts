// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The command line: parse arguments, call the matching operation, print the result.

import type { Parsed } from "./args";
import { bool, checkOptions, num, parseArgs, str, wantsJson } from "./args";
import { createConfiner } from "./confine";
import type { AnnotateParams } from "./editOps";
import { annotate, compress, editText, form, pages, password, redact } from "./editOps";
import { asCliError, EXIT, usageError } from "./errors";
import { HELP, human } from "./format";
import { info, render, search, text } from "./readOps";
import type { Ctx, OutputParams, PasswordParams } from "./session";

export interface Io {
  stdout(text: string): void;
  stderr(text: string): void;
  /** All of standard input. */
  readStdin(): Promise<string>;
  /** Run the MCP server until the client goes away. */
  serveMcp(roots: string[]): Promise<void>;
}

type Result = Record<string, unknown>;

/** Run one command line and return the exit code. */
export async function run(argv: readonly string[], io: Io): Promise<number> {
  const json = wantsJson(argv.slice(1));
  try {
    const result = await dispatch(argv, io);
    if (result === null) {
      return EXIT.ok;
    }
    io.stdout(json ? `${JSON.stringify(result)}\n` : `${human(result)}\n`);
    return EXIT.ok;
  } catch (err) {
    const error = asCliError(err);
    if (json) {
      io.stdout(
        `${JSON.stringify({ schema: "pdfoctopus.error/1", ok: false, exit_code: error.exitCode, error: error.message })}\n`,
      );
    } else {
      io.stderr(`pdfoctopus: ${error.message}\n`);
      if (error.exitCode === EXIT.usage && !argv.length) {
        io.stderr(HELP);
      }
    }
    return error.exitCode;
  }
}

async function dispatch(argv: readonly string[], io: Io): Promise<Result | null> {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "help" || command === "-h") {
    io.stdout(HELP);
    return null;
  }
  const args = parseArgs(rest);
  if (bool(args, "help")) {
    io.stdout(HELP);
    return null;
  }
  checkOptions(command, args);
  if (command === "mcp") {
    await io.serveMcp(rootsFrom(rest));
    return null;
  }
  const ctx: Ctx = { confine: createConfiner([]) };
  const needFile = (n = 1) => {
    const files = args.positional.slice(0, n);
    if (files.length < n) {
      throw usageError(`${command} needs a file`);
    }
    return files;
  };
  const pw = await passwords(args, io);
  const out = outputParams(args);

  switch (command) {
    case "info":
      return info(ctx, { file: needFile()[0] as string, ...pw });
    case "text":
      return text(ctx, {
        file: needFile()[0] as string,
        pages: str(args, "pages"),
        lines: bool(args, "lines"),
        ...pw,
      });
    case "search": {
      const [file, query] = needFile(2) as [string, string];
      return search(ctx, { file, query, ...pw });
    }
    case "render": {
      const file = needFile()[0] as string;
      if (!out.output) {
        throw usageError("render needs -o <file.png>");
      }
      const { result } = render(ctx, {
        file,
        page: num(args, "page") ?? 1,
        scale: num(args, "scale"),
        output: out.output,
        force: out.force,
        dry_run: out.dry_run,
        ...pw,
      });
      return result;
    }
    case "pages": {
      const [action, file, ...more] = args.positional;
      if (!action || !file) {
        throw usageError("pages needs an action and a file");
      }
      return pages(ctx, {
        action: action as never,
        file,
        more,
        pages: str(args, "pages"),
        degrees: num(args, "degrees"),
        to: num(args, "to"),
        ranges: str(args, "ranges"),
        every: num(args, "every"),
        ...pw,
        ...out,
      });
    }
    case "annotate": {
      const [kind, file] = args.positional;
      if (!kind || !file) {
        throw usageError("annotate needs a kind and a file");
      }
      return annotate(ctx, {
        kind: kind as AnnotateParams["kind"],
        file,
        page: num(args, "page") ?? Number.NaN,
        search: str(args, "search"),
        from: str(args, "from"),
        to: str(args, "to"),
        rect: single(args, "rect"),
        at: str(args, "at"),
        text: str(args, "text"),
        color: str(args, "color"),
        width: num(args, "width"),
        size: num(args, "size"),
        ...pw,
        ...out,
      });
    }
    case "form": {
      const [action, file, ...pairs] = args.positional;
      if ((action !== "list" && action !== "fill") || !file) {
        throw usageError("form needs list or fill, and a file");
      }
      // No prototype, so a field called "__proto__" is stored like any other.
      const values: Record<string, string> = Object.create(null);
      for (const pair of pairs) {
        const eq = pair.indexOf("=");
        if (eq < 1) {
          throw usageError(`"${pair}" isn't name=value`);
        }
        values[pair.slice(0, eq)] = pair.slice(eq + 1);
      }
      return form(ctx, { action, file, values, flatten: bool(args, "flatten"), ...pw, ...out });
    }
    case "redact":
      return redact(ctx, {
        file: needFile()[0] as string,
        rects: args.repeated.get("rect"),
        search: str(args, "search"),
        ...pw,
        ...out,
      });
    case "compress":
      return compress(ctx, {
        file: needFile()[0] as string,
        preset: str(args, "preset") as never,
        ...pw,
        ...out,
      });
    case "password": {
      const [action, file] = args.positional;
      if ((action !== "set" && action !== "remove") || !file) {
        throw usageError("password needs set or remove, and a file");
      }
      let newPassword: string | undefined;
      if (bool(args, "new-password-stdin")) {
        if (bool(args, "password-stdin")) {
          throw usageError("Only one of --password-stdin and --new-password-stdin can use stdin");
        }
        newPassword = (await io.readStdin()).replace(/\r?\n$/, "");
      }
      return password(ctx, {
        action,
        file,
        new_password: newPassword,
        new_password_file: str(args, "new-password-file"),
        owner_password_file: str(args, "owner-password-file"),
        deny: str(args, "deny")
          ?.split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        ...pw,
        ...out,
      });
    }
    case "edit-text": {
      // Without this check a forgotten --text would delete the line.
      const newText = str(args, "text");
      if (newText === undefined) {
        throw usageError('edit-text needs --text (use --text "" to delete the line)');
      }
      return editText(ctx, {
        file: needFile()[0] as string,
        page: num(args, "page") ?? Number.NaN,
        line: num(args, "line") ?? Number.NaN,
        expected: str(args, "expected") ?? "",
        new_text: newText,
        ...pw,
        ...out,
      });
    }
    default:
      throw usageError(`Unknown command "${command}". Run pdfoctopus --help`);
  }
}

/** A flag the parser keeps as a list, where the command wants exactly one. */
function single(args: Parsed, name: string): string | undefined {
  const all = args.repeated.get(name) ?? [];
  if (all.length > 1) {
    throw usageError(`--${name} can be given only once here`);
  }
  return all[0];
}

/** Every `--root` in the arguments (the parser only keeps the last). */
function rootsFrom(argv: readonly string[]): string[] {
  const roots: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--root") {
      const v = argv[++i];
      if (v === undefined) {
        throw usageError("--root needs a folder");
      }
      roots.push(v);
    } else if (a.startsWith("--root=")) {
      roots.push(a.slice(7));
    }
  }
  return roots;
}

async function passwords(args: Parsed, io: Io): Promise<PasswordParams> {
  const file = str(args, "password-file");
  if (file && bool(args, "password-stdin")) {
    throw usageError("Use either --password-file or --password-stdin, not both");
  }
  if (bool(args, "password-stdin")) {
    return { password: (await io.readStdin()).replace(/\r?\n$/, "") };
  }
  return { password_file: file };
}

function outputParams(args: Parsed): OutputParams {
  return {
    output: str(args, "output"),
    in_place: bool(args, "in-place"),
    dry_run: bool(args, "dry-run"),
    force: bool(args, "force"),
    rewrite: bool(args, "rewrite"),
  };
}
