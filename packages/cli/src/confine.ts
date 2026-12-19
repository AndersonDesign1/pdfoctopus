// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Keeps the MCP server inside the folders it was given. Every path a tool reads or writes goes
// through here first: it is resolved the way the operating system would (symlinks followed,
// ".." applied after them) and must end up inside one of the roots. With no roots there is no
// limit, which is the plain command-line tool's behaviour.
//
// This checks at the time of the call. Someone who can change the folder's links between this
// check and the file being opened could still race it; roots are for keeping an agent from
// wandering, not for hostile local users.

import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, sep } from "node:path";

export class ConfinementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfinementError";
  }
}

export interface Confiner {
  /** The real roots (empty when unrestricted). */
  readonly roots: readonly string[];
  /** Resolve a file that must exist. Throws if it's missing or outside the roots. */
  existing(path: string): string;
  /** Resolve a file or folder that may not exist yet. Throws if it would land outside the roots. */
  forWrite(path: string): string;
}

const isInside = (path: string, root: string) => path === root || path.startsWith(root + sep);

/** `path` made absolute without touching ".." (the operating system resolves those later). */
function absolute(path: string, cwd: string): string {
  return isAbsolute(path) ? path : cwd + sep + path;
}

export function createConfiner(rootPaths: readonly string[], cwd = process.cwd()): Confiner {
  const roots = rootPaths.map((root) => {
    try {
      return realpathSync(absolute(root, cwd));
    } catch {
      throw new ConfinementError(`The folder ${root} doesn't exist`);
    }
  });
  const restricted = roots.length > 0;

  const check = (real: string, asked: string): string => {
    if (restricted && !roots.some((root) => isInside(real, root))) {
      throw new ConfinementError(
        `${asked} is outside the folders this server may use (${roots.join(", ")})`,
      );
    }
    return real;
  };

  return {
    roots,
    existing(path) {
      let real: string;
      try {
        real = realpathSync(absolute(path, cwd));
      } catch {
        throw new ConfinementError(`${path} doesn't exist or can't be read`);
      }
      return check(real, path);
    },
    forWrite(path) {
      const raw = absolute(path, cwd);
      // Find the deepest part that exists and resolve that for real; what's left is new names.
      const rest: string[] = [];
      let current = raw;
      for (;;) {
        try {
          const real = realpathSync(current);
          if (rest.includes("..")) {
            throw new ConfinementError(`${path} has ".." after a part that doesn't exist yet`);
          }
          return check(join(real, ...rest), path);
        } catch (err) {
          if (err instanceof ConfinementError) throw err;
          // A link that points nowhere would be followed by the write: refuse it.
          if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
            throw new ConfinementError(`${path} goes through a link that points nowhere`);
          }
          const parent = dirname(current);
          if (parent === current) throw new ConfinementError(`${path} can't be resolved`);
          rest.unshift(basename(current));
          current = parent;
        }
      }
    },
  };
}
