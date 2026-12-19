// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Run by .github/workflows/release.yml (from the repository root), with Bun:
//   bun apps/desktop/release/cli.ts version [tag]      prints "version=1.2.3"
//   bun apps/desktop/release/cli.ts notes <version> [--dry-run]
//   bun apps/desktop/release/cli.ts manifest <version> <tag> <notes file> <.sig file> [<AppImage .sig file>]
// Errors go to stderr as a GitHub Actions error annotation, with exit code 1.

import { readFileSync } from "node:fs";
import { releaseNotes, updateManifest, versionForTag } from "./release";

function read(path: string): string {
  return readFileSync(path, "utf8");
}

function appVersion(): string {
  const conf = JSON.parse(read("apps/desktop/src-tauri/tauri.conf.json")) as { version?: string };
  // The version must have one source: tauri.conf.json reads it from package.json.
  if (conf.version !== "../package.json") {
    throw new Error(
      'apps/desktop/src-tauri/tauri.conf.json must say "version": "../package.json", so the ' +
        "version is set in apps/desktop/package.json only.",
    );
  }
  return (JSON.parse(read("apps/desktop/package.json")) as { version: string }).version;
}

function main(args: string[]): string {
  const [command, ...rest] = args;
  switch (command) {
    case "version": {
      const version = appVersion();
      const tag = rest[0];
      // A dry run (no tag) still needs a version the installer can carry.
      return `version=${versionForTag(tag ?? `v${version}`, version)}\n`;
    }
    case "notes": {
      const [version, flag] = rest;
      if (!version) throw new Error("notes: which version?");
      return `${releaseNotes(read("CHANGELOG.md"), version, flag === "--dry-run")}\n`;
    }
    case "manifest": {
      const [version, tag, notesFile, sigFile, linuxSigFile] = rest;
      if (!version || !tag || !notesFile || !sigFile) {
        throw new Error("manifest: <version> <tag> <notes file> <.sig file>");
      }
      return updateManifest({
        version,
        tag,
        notes: read(notesFile).trim(),
        signature: read(sigFile),
        linuxSignature: linuxSigFile ? read(linuxSigFile) : undefined,
        pubDate: new Date().toISOString(),
        repository: process.env.GITHUB_REPOSITORY ?? "AndersonDesign1/pdfoctopus",
      });
    }
    default:
      throw new Error(`Unknown command "${command ?? ""}": version, notes or manifest.`);
  }
}

try {
  process.stdout.write(main(process.argv.slice(2)));
} catch (err) {
  process.stderr.write(`::error::${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}
