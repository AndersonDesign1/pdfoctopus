// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Helpers for the release workflow (.github/workflows/release.yml, RELEASING.md): the
// version, the release notes from CHANGELOG.md, and the updater's latest.json. No
// dependencies, so the workflow can run them with Bun before `bun install`.

/** A release version: three numbers, no pre-release or build suffix ("1.2.3"). */
const RELEASE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function isReleaseVersion(version: string): boolean {
  return RELEASE_VERSION.test(version);
}

/**
 * The version a tag releases ("v1.2.3" → "1.2.3"), which must be the app's version
 * (apps/desktop/package.json), so the installer, the app and the release agree.
 */
export function versionForTag(tag: string, appVersion: string): string {
  if (!isReleaseVersion(appVersion)) {
    throw new Error(
      `apps/desktop/package.json has version "${appVersion}"; a release needs three numbers, ` +
        `like 1.2.3 (no "-beta" or other suffix).`,
    );
  }
  if (tag !== `v${appVersion}`) {
    throw new Error(
      `The tag "${tag}" doesn't match the app's version ${appVersion} ` +
        `(apps/desktop/package.json). Tag v${appVersion}, or change the version first.`,
    );
  }
  return appVersion;
}

/**
 * The text of one section of a Keep a Changelog file: under "## [1.2.3]" (with or without a
 * date after it) or "## [Unreleased]", up to the next "## " heading or the link definitions
 * at the end. Null if there's no such section or it's empty.
 */
export function changelogSection(changelog: string, name: string): string | null {
  const lines = changelog.replace(/\r\n?/g, "\n").split("\n");
  const wanted = `## [${name.toLowerCase()}]`;
  const start = lines.findIndex((line) => line.trim().toLowerCase().startsWith(wanted));
  if (start < 0) return null;
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^## /.test(line) || /^\[[^\]]+\]:\s/.test(line)) break;
    body.push(line);
  }
  const text = body.join("\n").trim();
  return text === "" ? null : text;
}

/**
 * The notes for a release: its own section of CHANGELOG.md. A dry run (`dryRun`) may fall
 * back to the Unreleased section, since its version usually hasn't got one yet.
 */
export function releaseNotes(changelog: string, version: string, dryRun = false): string {
  const own = changelogSection(changelog, version);
  if (own) return own;
  if (dryRun) {
    const unreleased = changelogSection(changelog, "Unreleased");
    if (unreleased) return `Dry run: these are the Unreleased notes.\n\n${unreleased}`;
  }
  throw new Error(
    `CHANGELOG.md has no "## [${version}]" section with notes. Move the Unreleased notes ` +
      `under a "## [${version}] - YYYY-MM-DD" heading first (RELEASING.md).`,
  );
}

/** The Windows installer's file name, as Tauri's NSIS bundler names it. */
export function installerName(version: string): string {
  return `PDFoctopus_${version}_x64-setup.exe`;
}

/** The Linux AppImage's file name, as Tauri's AppImage bundler names it. */
export function appImageName(version: string): string {
  return `PDFoctopus_${version}_amd64.AppImage`;
}

export interface ManifestInput {
  version: string;
  notes: string;
  /** When the release was made (RFC 3339). */
  pubDate: string;
  /** "owner/name" on GitHub. */
  repository: string;
  tag: string;
  /** The installer's updater signature: the whole .sig file Tauri writes. */
  signature: string;
  /**
   * The AppImage's updater signature (its .sig file), if a Linux build was made. Left out, the
   * manifest has no Linux entry and Linux copies aren't offered this version.
   */
  linuxSignature?: string;
}

/**
 * The updater's latest.json (Tauri's static update manifest). The app reads it from the
 * newest published release; a draft release isn't seen. "windows-x86_64-nsis" is what an
 * installed copy normally looks up; "windows-x86_64" is the fallback, used by copies whose
 * bundle type is unknown (built without Tauri's binary patching, as release.yml does so the
 * signed app isn't changed afterwards). Both are the same installer.
 */
export function updateManifest(input: ManifestInput): string {
  if (!isReleaseVersion(input.version)) throw new Error(`Not a release version: ${input.version}`);
  const signature = input.signature.trim();
  if (!signature) throw new Error("The installer's updater signature is empty.");
  const url =
    `https://github.com/${input.repository}/releases/download/` +
    `${encodeURIComponent(input.tag)}/${installerName(input.version)}`;
  const target = { signature, url };
  const release = `https://github.com/${input.repository}/releases/download/${encodeURIComponent(input.tag)}`;
  const linuxSignature = input.linuxSignature?.trim();
  if (input.linuxSignature !== undefined && !linuxSignature) {
    throw new Error("The AppImage's updater signature is empty.");
  }
  // Only the AppImage can update itself. A .deb or .rpm copy looks up its own bundle type
  // ("linux-x86_64-deb") and then plain "linux-x86_64"; neither is here on purpose, so those
  // copies aren't offered an AppImage to install over a package. They update with the package
  // manager or by installing the new file.
  const linux = linuxSignature
    ? {
        "linux-x86_64-appimage": {
          signature: linuxSignature,
          url: `${release}/${appImageName(input.version)}`,
        },
      }
    : {};
  return `${JSON.stringify(
    {
      version: input.version,
      notes: input.notes,
      pub_date: input.pubDate,
      platforms: { "windows-x86_64-nsis": target, "windows-x86_64": target, ...linux },
    },
    null,
    2,
  )}\n`;
}
