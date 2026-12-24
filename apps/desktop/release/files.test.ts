// SPDX-License-Identifier: AGPL-3.0-or-later

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { addFixedNames, collectLinuxPackages, FIXED_NAMES } from "./files";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pdfoctopus-files-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Writes a file whose content is its own path, making its folder. */
function put(...path: string[]) {
  const file = join(dir, ...path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, path.join("/"));
}
const text = (...path: string[]) => readFileSync(join(dir, ...path), "utf8");

test("the website links to exactly the fixed names", () => {
  const site = readFileSync(join(import.meta.dirname, "../../site/src/data.ts"), "utf8");
  // By name only: the links may point at an earlier release for a while (RELEASING.md).
  const linked = [...site.matchAll(/\/(PDFoctopus-[^/`"]+)[`"]/g)].map(([, name]) => name);
  expect(linked.sort()).toEqual(Object.values(FIXED_NAMES).sort());
});

describe("collecting the Linux packages", () => {
  const NAMES = [
    "PDFoctopus_1.2.0_amd64.AppImage",
    "PDFoctopus_1.2.0_amd64.deb",
    "PDFoctopus-1.2.0-1.x86_64.rpm",
  ];
  const collect = () => collectLinuxPackages(join(dir, "bundle"), "1.2.0", join(dir, "dist"));

  test("renames whatever the bundlers called them, and ignores their working folders", () => {
    put("bundle", "appimage", "pdfoctopus_1.2.0_amd64.AppImage");
    put("bundle", "appimage", "pdfoctopus.AppDir", "AppRun");
    put("bundle", "deb", "pdfoctopus_1.2.0_amd64.deb");
    put("bundle", "deb", "pdfoctopus_1.2.0_amd64", "control.tar.gz");
    put("bundle", "rpm", "pdfoctopus-1.2.0-1.x86_64.rpm");
    expect(collect()).toEqual(NAMES);
    expect(readdirSync(join(dir, "dist")).sort()).toEqual([...NAMES].sort());
    expect(text("dist", "PDFoctopus_1.2.0_amd64.deb")).toBe(
      "bundle/deb/pdfoctopus_1.2.0_amd64.deb",
    );
  });

  test("works when the names are already right", () => {
    put("bundle", "appimage", "PDFoctopus_1.2.0_amd64.AppImage");
    put("bundle", "deb", "PDFoctopus_1.2.0_amd64.deb");
    put("bundle", "rpm", "PDFoctopus-1.2.0-1.x86_64.rpm");
    expect(collect()).toEqual(NAMES);
  });

  test("stops when a package is missing or there are two", () => {
    put("bundle", "appimage", "a.AppImage");
    put("bundle", "deb", "a.deb");
    expect(collect).toThrow(/exactly one \.rpm file.*found: none/);
    put("bundle", "rpm", "a.rpm");
    put("bundle", "rpm", "b.rpm");
    expect(collect).toThrow(/exactly one \.rpm file.*a\.rpm, b\.rpm/);
  });
});

describe("the copies with fixed names", () => {
  const add = () => addFixedNames(join(dir, "dist"), "1.2.0");

  test("are the same bytes as the versioned files", () => {
    put("dist", "PDFoctopus_1.2.0_x64-setup.exe");
    put("dist", "PDFoctopus_1.2.0_amd64.AppImage");
    put("dist", "PDFoctopus_1.2.0_amd64.deb");
    put("dist", "PDFoctopus-1.2.0-1.x86_64.rpm");
    expect(add()).toEqual([
      "PDFoctopus-windows-x64-setup.exe",
      "PDFoctopus-linux-x86_64.AppImage",
      "PDFoctopus-linux-amd64.deb",
      "PDFoctopus-linux-x86_64.rpm",
    ]);
    expect(text("dist", FIXED_NAMES.installer)).toBe("dist/PDFoctopus_1.2.0_x64-setup.exe");
    expect(text("dist", FIXED_NAMES.appImage)).toBe("dist/PDFoctopus_1.2.0_amd64.AppImage");
    expect(text("dist", FIXED_NAMES.deb)).toBe("dist/PDFoctopus_1.2.0_amd64.deb");
    expect(text("dist", FIXED_NAMES.rpm)).toBe("dist/PDFoctopus-1.2.0-1.x86_64.rpm");
  });

  test("are only the installer's in a Windows-only draft", () => {
    put("dist", "PDFoctopus_1.2.0_x64-setup.exe");
    expect(add()).toEqual(["PDFoctopus-windows-x64-setup.exe"]);
  });

  test("need the installer, and all of the Linux packages or none", () => {
    put("dist", "PDFoctopus_1.2.0_amd64.deb");
    expect(add).toThrow(/no PDFoctopus_1\.2\.0_x64-setup\.exe/);
    put("dist", "PDFoctopus_1.2.0_x64-setup.exe");
    expect(add).toThrow(/missing.*AppImage.*rpm/);
  });
});
