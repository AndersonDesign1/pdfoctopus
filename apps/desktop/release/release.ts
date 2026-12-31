// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Helpers for the release workflow (.github/workflows/release.yml, RELEASING.md): the
// version, the release notes from CHANGELOG.md, and the updater's latest.json. No
// dependencies (only node:crypto), so the workflow can run them with Bun before `bun install`.

import { createHash, createPublicKey, verify } from "node:crypto";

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
  if (start < 0) {
    return null;
  }
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^## /.test(line) || /^\[[^\]]+\]:\s/.test(line)) {
      break;
    }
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
  if (own) {
    return own;
  }
  if (dryRun) {
    const unreleased = changelogSection(changelog, "Unreleased");
    if (unreleased) {
      return `Dry run: these are the Unreleased notes.\n\n${unreleased}`;
    }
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
  if (!isReleaseVersion(input.version)) {
    throw new Error(`Not a release version: ${input.version}`);
  }
  const signature = input.signature.trim();
  if (!signature) {
    throw new Error("The installer's updater signature is empty.");
  }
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

/** Decodes standard base64 strictly (no stray characters), or throws with `what` in the message. */
function base64Bytes(text: string, what: string): Uint8Array {
  const clean = text.trim();
  if (!clean || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) {
    throw new Error(`${what} isn't base64.`);
  }
  return new Uint8Array(Buffer.from(clean, "base64"));
}

/** The bytes of a minisign file's base64 line, checked to be `length` bytes long. */
function minisignLine(line: string | undefined, what: string, length: number): Uint8Array {
  const bytes = base64Bytes(line ?? "", what);
  if (bytes.length !== length) {
    throw new Error(`${what} has the wrong length.`);
  }
  return bytes;
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/**
 * Checks a Tauri updater signature the way the app will: throws a clear Error unless `sigFile`
 * (the content of the .sig file `tauri signer sign` wrote) is a valid signature of `file` by
 * the key `pubkey` (plugins.updater.pubkey in tauri.conf.json). Both are minisign files, base64
 * encoded once more by Tauri. Run before latest.json is written, so a signature the app would
 * refuse never reaches a release.
 */
export function verifyUpdateSignature(file: Uint8Array, sigFile: string, pubkey: string): void {
  // The public key: 2 bytes "Ed", 8 bytes key id, 32 bytes Ed25519 key, on the 2nd line.
  const keyLines = Buffer.from(base64Bytes(pubkey, "The updater public key"))
    .toString("utf8")
    .split(/\r?\n/);
  const keyBytes = minisignLine(keyLines[1], "The updater public key", 42);
  if (keyBytes[0] !== 0x45 || keyBytes[1] !== 0x64) {
    throw new Error("The updater public key isn't an Ed25519 minisign key.");
  }
  const keyId = keyBytes.subarray(2, 10);
  const key = createPublicKey({
    key: {
      kty: "OKP",
      crv: "Ed25519",
      x: Buffer.from(keyBytes.subarray(10)).toString("base64url"),
    },
    format: "jwk",
  });

  // The signature: comment, then 2 bytes algorithm, 8 bytes key id and 64 bytes signature,
  // then the trusted comment and the global signature over (signature + trusted comment).
  const lines = Buffer.from(base64Bytes(sigFile, "The signature file"))
    .toString("utf8")
    .split(/\r?\n/);
  const sigBytes = minisignLine(lines[1], "The signature", 74);
  const trustedPrefix = "trusted comment: ";
  const trustedLine = lines[2];
  if (!lines[0]?.startsWith("untrusted comment:") || !trustedLine?.startsWith(trustedPrefix)) {
    throw new Error("The signature file isn't a minisign signature (comment lines missing).");
  }
  const globalSignature = minisignLine(lines[3], "The signature's global signature", 64);
  const alg = Buffer.from(sigBytes.subarray(0, 2)).toString("latin1");
  if (alg !== "ED" && alg !== "Ed") {
    throw new Error(`Unknown signature algorithm "${alg}".`);
  }
  if (hex(sigBytes.subarray(2, 10)) !== hex(keyId)) {
    throw new Error("The signature was made with a different key than the updater public key.");
  }
  const signature = sigBytes.subarray(10);
  // "ED" signs the BLAKE2b-512 hash of the file (what Tauri writes), "Ed" the file itself.
  const message = alg === "ED" ? createHash("blake2b512").update(file).digest() : file;
  if (!verify(null, message, key, signature)) {
    throw new Error(
      "The signature doesn't match the file: it was made for different content or with another key.",
    );
  }
  const trusted = Buffer.concat([
    signature,
    Buffer.from(trustedLine.slice(trustedPrefix.length), "utf8"),
  ]);
  if (!verify(null, trusted, key, globalSignature)) {
    throw new Error("The signature's trusted comment (the version it carries) has been changed.");
  }
}
