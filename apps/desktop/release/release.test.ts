// SPDX-License-Identifier: AGPL-3.0-or-later

import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  appImageName,
  changelogSection,
  installerName,
  isReleaseVersion,
  releaseNotes,
  updateManifest,
  verifyUpdateSignature,
  versionForTag,
} from "./release";

const root = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

/** A capability permission: a name, or a name with a scope. */
type Permission = string | { identifier: string; allow?: unknown[]; deny?: unknown[] };
const permissions = (): Permission[] =>
  JSON.parse(read("apps/desktop/src-tauri/capabilities/default.json")).permissions;
const permissionId = (p: Permission) => (typeof p === "string" ? p : p.identifier);

const CHANGELOG = `# Changelog

All notable changes.

## [Unreleased]

### Added

- Something new.

## [1.2.0] - 2027-01-10

### Fixed

- A bug.
- Another one.

## [1.1.0] - 2026-12-20

- First.

[Unreleased]: https://github.com/o/r/compare/v1.2.0...HEAD
[1.2.0]: https://github.com/o/r/compare/v1.1.0...v1.2.0
`;

describe("versions", () => {
  test("only three plain numbers are release versions", () => {
    expect(isReleaseVersion("1.2.3")).toBe(true);
    expect(isReleaseVersion("0.1.0")).toBe(true);
    expect(isReleaseVersion("1.2")).toBe(false);
    expect(isReleaseVersion("1.2.3-beta.1")).toBe(false);
    expect(isReleaseVersion("01.2.3")).toBe(false);
    expect(isReleaseVersion("v1.2.3")).toBe(false);
  });

  test("the tag must be the app's version with a v", () => {
    expect(versionForTag("v1.2.3", "1.2.3")).toBe("1.2.3");
    expect(() => versionForTag("v1.2.4", "1.2.3")).toThrow(/doesn't match the app's version/);
    expect(() => versionForTag("1.2.3", "1.2.3")).toThrow(/doesn't match/);
    expect(() => versionForTag("v1.2.3-rc.1", "1.2.3-rc.1")).toThrow(/three numbers/);
  });
});

describe("release notes", () => {
  test("are the version's own section, dated or not", () => {
    expect(changelogSection(CHANGELOG, "1.2.0")).toBe("### Fixed\n\n- A bug.\n- Another one.");
    expect(changelogSection(CHANGELOG, "Unreleased")).toBe("### Added\n\n- Something new.");
    expect(changelogSection(CHANGELOG, "unreleased")).toBe("### Added\n\n- Something new.");
  });

  test("stop at the link definitions at the end", () => {
    expect(changelogSection(CHANGELOG, "1.1.0")).toBe("- First.");
  });

  test("don't match a version that only starts the same", () => {
    expect(changelogSection(CHANGELOG, "1.2")).toBeNull();
    expect(changelogSection(CHANGELOG, "2.0.0")).toBeNull();
  });

  test("handle Windows line endings", () => {
    expect(changelogSection(CHANGELOG.replace(/\n/g, "\r\n"), "1.1.0")).toBe("- First.");
  });

  test("a release needs its own section; a dry run may use Unreleased", () => {
    expect(releaseNotes(CHANGELOG, "1.2.0")).toBe("### Fixed\n\n- A bug.\n- Another one.");
    expect(() => releaseNotes(CHANGELOG, "1.3.0")).toThrow(/no "## \[1.3.0\]" section/);
    expect(releaseNotes(CHANGELOG, "1.3.0", true)).toBe(
      "Dry run: these are the Unreleased notes.\n\n### Added\n\n- Something new.",
    );
    expect(() => releaseNotes("# Changelog\n\n## [Unreleased]\n\n", "1.3.0", true)).toThrow();
  });
});

describe("latest.json", () => {
  const input = {
    version: "1.2.0",
    notes: "- A bug.",
    pubDate: "2027-01-10T12:00:00.000Z",
    repository: "AndersonDesign1/pdfoctopus",
    tag: "v1.2.0",
    signature: "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQo=\n",
  };

  test("points both Windows targets at the release's installer, with its signature", () => {
    const manifest = JSON.parse(updateManifest(input));
    const target = {
      signature: "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQo=",
      url: "https://github.com/AndersonDesign1/pdfoctopus/releases/download/v1.2.0/PDFoctopus_1.2.0_x64-setup.exe",
    };
    expect(manifest).toEqual({
      version: "1.2.0",
      notes: "- A bug.",
      pub_date: "2027-01-10T12:00:00.000Z",
      platforms: { "windows-x86_64-nsis": target, "windows-x86_64": target },
    });
  });

  test("adds the AppImage for Linux, and only that", () => {
    const manifest = JSON.parse(updateManifest({ ...input, linuxSignature: "bGludXg=\n" }));
    expect(manifest.platforms["linux-x86_64-appimage"]).toEqual({
      signature: "bGludXg=",
      url: "https://github.com/AndersonDesign1/pdfoctopus/releases/download/v1.2.0/PDFoctopus_1.2.0_amd64.AppImage",
    });
    expect(Object.keys(manifest.platforms)).toEqual([
      "windows-x86_64-nsis",
      "windows-x86_64",
      "linux-x86_64-appimage",
    ]);
    expect(() => updateManifest({ ...input, linuxSignature: " " })).toThrow(/empty/);
  });

  test("refuses an empty signature or a version that isn't a release", () => {
    expect(() => updateManifest({ ...input, signature: " \n" })).toThrow(/empty/);
    expect(() => updateManifest({ ...input, version: "1.2.0-beta" })).toThrow();
  });

  test("names the AppImage as Tauri does", () => {
    expect(appImageName("1.2.0")).toBe("PDFoctopus_1.2.0_amd64.AppImage");
  });

  test("names the installer as Tauri does", () => {
    expect(installerName("1.2.0")).toBe("PDFoctopus_1.2.0_x64-setup.exe");
  });
});

describe("the repository's own files", () => {
  test("the app's version has one source, apps/desktop/package.json", () => {
    const conf = JSON.parse(read("apps/desktop/src-tauri/tauri.conf.json"));
    expect(conf.version).toBe("../package.json");
    const version = JSON.parse(read("apps/desktop/package.json")).version;
    expect(isReleaseVersion(version)).toBe(true);
  });

  test("CHANGELOG.md has a section for the current version", () => {
    // Merging a raised version starts its release (tag-release.yml), which needs these notes,
    // so a pull request that raises it without them fails here.
    const version = JSON.parse(read("apps/desktop/package.json")).version;
    expect(releaseNotes(read("CHANGELOG.md"), version)).toBeTruthy();
  });

  test("updates go only to the project's GitHub releases, verified against a key", () => {
    const updater = JSON.parse(read("apps/desktop/src-tauri/tauri.conf.json")).plugins.updater;
    expect(updater.endpoints).toEqual([
      "https://github.com/AndersonDesign1/pdfoctopus/releases/latest/download/latest.json",
    ]);
    expect(updater.requireSignedVersion).toBe(true);
    expect(updater.dangerousInsecureTransportProtocol).toBeUndefined();
    // The placeholder, or a real minisign public key (base64 of "untrusted comment: …"). The
    // app offers no updates while the placeholder is there (updater_key_is_set in lib.rs).
    expect(
      updater.pubkey === "REPLACE_WITH_THE_UPDATER_PUBLIC_KEY" ||
        updater.pubkey.startsWith("dW50cnVzdGVkIGNvbW1lbnQ6"),
    ).toBe(true);
  });

  test("the app may call exactly the updater functions desktopUpdate.ts uses", () => {
    // Tauri refuses a call its capability doesn't allow, so a missing permission would only
    // show up when someone tries to update.
    const source = read("apps/web/src/desktopUpdate.ts");
    const calls = new Set<string>();
    if (/\bawait check\(/.test(source)) {
      calls.add("check");
    }
    for (const [, name] of source.matchAll(/\bupdate\.(download|install|downloadAndInstall)\(/g)) {
      calls.add(name ?? "");
    }
    const wanted = [...calls]
      .map((name) => `updater:allow-${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`)
      .sort();
    expect(wanted).toEqual([
      "updater:allow-check",
      "updater:allow-download",
      "updater:allow-install",
    ]);
    const granted = permissions()
      .map(permissionId)
      .filter((id) => id.startsWith("updater:"))
      .sort();
    expect(granted).toEqual(wanted);
  });

  test("the app's own commands are each allowed once, and are all the app defines", () => {
    // build.rs lists the commands so each needs a permission; a listed command without one
    // fails only when it's called, and a permission without a command means a stale name.
    const build = read("apps/desktop/src-tauri/build.rs");
    const listed = build.slice(build.indexOf(".commands(&["), build.indexOf("])"));
    const commands = [...listed.matchAll(/"(\w+)"/g)].map(([, name]) => name ?? "").sort();
    expect(commands).toContain("convert_office");
    const allowed = permissions()
      .map(permissionId)
      .filter((id) => /^allow-[a-z-]+$/.test(id))
      .map((id) => id.slice("allow-".length).replaceAll("-", "_"))
      .sort();
    expect(allowed).toEqual(commands);
    const lib = read("apps/desktop/src-tauri/src/lib.rs");
    const handler = lib.slice(
      lib.indexOf("generate_handler!["),
      lib.indexOf("])", lib.indexOf("generate_handler![")),
    );
    // The command's name is the last part of its path (files::recent::recent_list).
    const handled = [...handler.matchAll(/(\w+),?$/gm)].map(([, name]) => name ?? "").sort();
    expect(handled).toEqual(commands);
  });

  test("files dropped on the window reach the web app", () => {
    // On Windows, Tauri's own drag and drop handling would keep dropped files from the page
    // (workspace/useFileDrop.ts opens PDFs and converts Office files).
    const config = JSON.parse(read("apps/desktop/src-tauri/tauri.conf.json"));
    expect(config.app.windows[0].dragDropEnabled).toBe(false);
  });

  test("links can be opened in the browser only to the project's GitHub pages", () => {
    // externalLinks.ts opens the footer's links with the opener plugin. Its permission must be
    // the scoped one only: not opener:default (any http, https, mailto or tel address, and
    // revealing files) nor opening files.
    const opener = permissions().filter((p) => permissionId(p).startsWith("opener:"));
    expect(opener).toEqual([
      {
        identifier: "opener:allow-open-url",
        allow: [
          { url: "https://github.com/AndersonDesign1/pdfoctopus" },
          { url: "https://github.com/AndersonDesign1/pdfoctopus/*" },
        ],
      },
    ]);
    // The footer's links are all inside that scope.
    const footer = read("packages/ui/src/Footer.tsx");
    expect(footer).toContain('SOURCE_CODE_URL = "https://github.com/AndersonDesign1/pdfoctopus"');
    expect(footer).toMatch(/USER_GUIDE_URL = `\$\{SOURCE_CODE_URL\}\//);
    expect(footer).toMatch(/PRIVACY_URL = `\$\{SOURCE_CODE_URL\}\//);
    // The plugin's own click script is off: the web app routes the clicks itself.
    expect(read("apps/desktop/src-tauri/src/lib.rs")).toContain(".open_js_links_on_click(false)");
  });

  test("installs for the current user, shows the licence, and never builds updater files by itself", () => {
    const bundle = JSON.parse(read("apps/desktop/src-tauri/tauri.conf.json")).bundle;
    expect(bundle.targets).toEqual(["nsis"]);
    expect(bundle.windows.nsis.installMode).toBe("currentUser");
    expect(bundle.licenseFile).toBe("../../../LICENSE");
    // release.yml signs the final installer itself (after code signing), so a local build
    // never needs the updater's private key.
    expect(bundle.createUpdaterArtifacts).toBe(false);
  });
});

describe("verifyUpdateSignature", () => {
  const b64 = (data: Uint8Array | string) => Buffer.from(data).toString("base64");

  /** A key pair and its public key in the format of tauri.conf.json's plugins.updater.pubkey. */
  function makeKey(keyId = randomBytes(8)) {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const raw = Buffer.from(publicKey.export({ format: "jwk" }).x as string, "base64url");
    const line = b64(Buffer.concat([Buffer.from("Ed"), keyId, raw]));
    const pubkey = b64(`untrusted comment: minisign public key: ABCDEF\n${line}\n`);
    return { privateKey, pubkey, keyId };
  }

  /** A .sig file the way `tauri signer sign` writes it ("ED" signs the BLAKE2b-512 hash). */
  function makeSig(
    key: ReturnType<typeof makeKey>,
    file: Uint8Array,
    options: { alg?: "ED" | "Ed"; keyId?: Uint8Array; trusted?: string } = {},
  ) {
    const {
      alg = "ED",
      keyId = key.keyId,
      trusted = "timestamp:1\tfile:app\tversion:1.2.3",
    } = options;
    const message = alg === "ED" ? createHash("blake2b512").update(file).digest() : file;
    const signature = sign(null, message, key.privateKey);
    const global = sign(null, Buffer.concat([signature, Buffer.from(trusted)]), key.privateKey);
    const text =
      `untrusted comment: signature from tauri secret key\n${b64(Buffer.concat([Buffer.from(alg), keyId, signature]))}\n` +
      `trusted comment: ${trusted}\n${b64(global)}\n`;
    return b64(text);
  }

  const file = new Uint8Array(randomBytes(300));

  test.each(["ED", "Ed"] as const)("accepts a valid %s signature", (alg) => {
    const key = makeKey();
    expect(() =>
      verifyUpdateSignature(file, makeSig(key, file, { alg }), key.pubkey),
    ).not.toThrow();
  });

  test("tolerates a trailing newline and Windows line endings", () => {
    const key = makeKey();
    const sig = Buffer.from(makeSig(key, file), "base64").toString().replace(/\n/g, "\r\n");
    expect(() => verifyUpdateSignature(file, `${b64(sig)}\n`, key.pubkey)).not.toThrow();
  });

  test.each(["ED", "Ed"] as const)("rejects a changed byte (%s)", (alg) => {
    const key = makeKey();
    const sig = makeSig(key, file, { alg });
    const changed = new Uint8Array(file);
    changed[10] = (changed[10] ?? 0) ^ 1;
    expect(() => verifyUpdateSignature(changed, sig, key.pubkey)).toThrow(/doesn't match the file/);
  });

  test("rejects a signature made with another key", () => {
    const key = makeKey();
    const other = makeKey(key.keyId); // same key id, different key
    expect(() => verifyUpdateSignature(file, makeSig(other, file), key.pubkey)).toThrow(
      /doesn't match the file/,
    );
  });

  test("rejects a mismatched key id", () => {
    const key = makeKey();
    const sig = makeSig(key, file, { keyId: randomBytes(8) });
    expect(() => verifyUpdateSignature(file, sig, key.pubkey)).toThrow(/different key/);
  });

  test("rejects a tampered trusted comment", () => {
    const key = makeKey();
    const text = Buffer.from(makeSig(key, file), "base64").toString();
    const tampered = text.replace("version:1.2.3", "version:9.9.9");
    expect(tampered).not.toBe(text);
    expect(() => verifyUpdateSignature(file, b64(tampered), key.pubkey)).toThrow(/trusted comment/);
  });

  test("rejects garbage", () => {
    const key = makeKey();
    const sig = makeSig(key, file);
    expect(() => verifyUpdateSignature(file, "", key.pubkey)).toThrow();
    expect(() => verifyUpdateSignature(file, "not base64 !!", key.pubkey)).toThrow(/base64/);
    expect(() => verifyUpdateSignature(file, b64("hello\nworld\n"), key.pubkey)).toThrow();
    expect(() => verifyUpdateSignature(file, sig.slice(0, 100), key.pubkey)).toThrow();
    expect(() => verifyUpdateSignature(file, sig, "REPLACE_WITH_THE_UPDATER_PUBLIC_KEY")).toThrow();
    expect(() => verifyUpdateSignature(file, sig, "")).toThrow();
    expect(() => verifyUpdateSignature(file, sig, b64("untrusted comment: x\nAAAA\n"))).toThrow();
  });
});
