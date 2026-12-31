// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The release's files: finding what the Linux bundlers made, and the copies whose names never
// change. Used by cli.ts, no dependencies.

import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { appImageName, installerName } from "./release";

/** The .deb's file name in a release. */
export function debName(version: string): string {
  return `PDFoctopus_${version}_amd64.deb`;
}

/** The .rpm's file name in a release. */
export function rpmName(version: string): string {
  return `PDFoctopus-${version}-1.x86_64.rpm`;
}

/**
 * Copies the one AppImage, .deb and .rpm in Tauri's bundle folder to `out`, under the names a
 * release uses. The bundlers' own names follow the package's name, which can change, so only
 * the folder and the extension are relied on. Returns the names; throws unless each folder
 * has exactly one such file.
 */
export function collectLinuxPackages(bundles: string, version: string, out: string): string[] {
  const packages = [
    { folder: "appimage", extension: ".AppImage", name: appImageName(version) },
    { folder: "deb", extension: ".deb", name: debName(version) },
    { folder: "rpm", extension: ".rpm", name: rpmName(version) },
  ];
  const copies = packages.map(({ folder, extension, name }) => {
    const path = join(bundles, folder);
    const all = existsSync(path) ? readdirSync(path, { withFileTypes: true }) : [];
    const found = all.filter((entry) => entry.isFile() && entry.name.endsWith(extension));
    const [only] = found;
    if (!only || found.length > 1) {
      const names = found.map((entry) => entry.name).join(", ") || "none";
      throw new Error(`Expected exactly one ${extension} file in ${path}, found: ${names}.`);
    }
    return { from: join(path, only.name), name };
  });
  mkdirSync(out, { recursive: true });
  for (const { from, name } of copies) {
    copyFileSync(from, join(out, name));
  }
  return copies.map(({ name }) => name);
}

/** The names that stay the same in every release, for releases/latest/download/NAME links. */
export const FIXED_NAMES = {
  installer: "PDFoctopus-windows-x64-setup.exe",
  appImage: "PDFoctopus-linux-x86_64.AppImage",
  deb: "PDFoctopus-linux-amd64.deb",
  rpm: "PDFoctopus-linux-x86_64.rpm",
} as const;

/**
 * Adds a copy of each of the release's downloads in `dist` under its fixed name, and returns
 * those names. Without any Linux package (a Windows-only draft) only the installer is copied;
 * with some of them missing it throws, because the site would then link to a missing file.
 */
export function addFixedNames(dist: string, version: string): string[] {
  const has = (name: string) => existsSync(join(dist, name));
  const installer = installerName(version);
  if (!has(installer)) {
    throw new Error(`There's no ${installer} in ${dist}.`);
  }
  const linux: [string, string][] = [
    [appImageName(version), FIXED_NAMES.appImage],
    [debName(version), FIXED_NAMES.deb],
    [rpmName(version), FIXED_NAMES.rpm],
  ];
  const missing = linux.map(([name]) => name).filter((name) => !has(name));
  if (missing.length > 0 && missing.length < linux.length) {
    throw new Error(`Some Linux packages are missing from ${dist}: ${missing.join(", ")}.`);
  }
  const copies: [string, string][] = [
    [installer, FIXED_NAMES.installer],
    ...(missing.length === 0 ? linux : []),
  ];
  for (const [name, fixed] of copies) {
    copyFileSync(join(dist, name), join(dist, fixed));
  }
  return copies.map(([, fixed]) => fixed);
}
