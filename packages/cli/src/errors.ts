// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One error type for everything that should end a command with a message and an exit code.

/** The exit codes a script can rely on. */
export const EXIT = {
  ok: 0,
  /** Wrong arguments, or an output that would overwrite something. */
  usage: 1,
  /** The file is damaged or unsupported, or the engine refused the change. */
  badFile: 2,
  /** The file needs a password and none, or a wrong one, was given. */
  password: 3,
} as const;

export class CliError extends Error {
  constructor(
    readonly exitCode: number,
    message: string,
  ) {
    super(message);
    this.name = "CliError";
  }
}

export const usageError = (message: string) => new CliError(EXIT.usage, message);
export const fileError = (message: string) => new CliError(EXIT.badFile, message);
export const passwordError = (message: string) => new CliError(EXIT.password, message);

/** Anything thrown while working on a document, as a CliError with the right exit code. */
export function asCliError(err: unknown): CliError {
  if (err instanceof CliError) {
    return err;
  }
  if (err instanceof Error && err.name === "PasswordRequiredError") {
    return passwordError("This file needs a password");
  }
  const message =
    err instanceof Error && err.message.trim() ? err.message : "The PDF engine failed on this file";
  return fileError(message);
}
