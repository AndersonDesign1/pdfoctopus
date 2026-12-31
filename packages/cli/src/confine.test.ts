// SPDX-License-Identifier: AGPL-3.0-or-later

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse, sep } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConfinementError, createConfiner } from "./confine";
import { fileLinks } from "./testLinks";

const linkFolder = (target: string, path: string) => symlinkSync(target, path, "junction");

let base: string;
let root: string;
let outside: string;

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "pdfoctopus-confine-")));
  root = join(base, "root");
  outside = join(base, "outside");
  mkdirSync(join(root, "sub"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(root, "a.pdf"), "x");
  writeFileSync(join(outside, "secret.pdf"), "x");
  linkFolder(outside, join(root, "link-to-outside"));
  if (!fileLinks) {
    return;
  }
  symlinkSync(join(outside, "secret.pdf"), join(root, "file-link.pdf"));
  symlinkSync(join(outside, "not-there.pdf"), join(root, "dangling.pdf"));
  symlinkSync(join(root, "a.pdf"), join(root, "inside-link.pdf"));
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("createConfiner", () => {
  it("allows files inside a root, relative or absolute", () => {
    const c = createConfiner([root]);
    expect(c.existing(join(root, "a.pdf"))).toBe(join(root, "a.pdf"));
    expect(c.existing(join(root, "sub", "..", "a.pdf"))).toBe(join(root, "a.pdf"));
    expect(createConfiner([root], root).existing("a.pdf")).toBe(join(root, "a.pdf"));
  });

  it.skipIf(!fileLinks)("follows a file symlink that stays inside", () => {
    const c = createConfiner([root]);
    expect(c.existing(join(root, "inside-link.pdf"))).toBe(join(root, "a.pdf"));
  });

  it("refuses .. escapes, for reading and writing", () => {
    const c = createConfiner([root]);
    expect(() => c.existing(join(root, "..", "outside", "secret.pdf"))).toThrow(ConfinementError);
    expect(() => c.forWrite(join(root, "..", "new.pdf"))).toThrow(ConfinementError);
    expect(() => c.forWrite(join(root, "missing", "..", "..", "new.pdf"))).toThrow(
      ConfinementError,
    );
  });

  it("refuses folder links that lead out, for reading and writing", () => {
    const c = createConfiner([root]);
    expect(() => c.existing(join(root, "link-to-outside", "secret.pdf"))).toThrow(ConfinementError);
    expect(() => c.forWrite(join(root, "link-to-outside", "new.pdf"))).toThrow(ConfinementError);
  });

  it.skipIf(!fileLinks)("refuses file symlinks that lead out, for reading and writing", () => {
    const c = createConfiner([root]);
    expect(() => c.existing(join(root, "file-link.pdf"))).toThrow(ConfinementError);
    expect(() => c.forWrite(join(root, "dangling.pdf"))).toThrow(ConfinementError);
  });

  it("refuses a sibling folder whose name starts like the root", () => {
    mkdirSync(join(base, "root-evil"), { recursive: true });
    writeFileSync(join(base, "root-evil", "x.pdf"), "x");
    expect(() => createConfiner([root]).existing(join(base, "root-evil", "x.pdf"))).toThrow(
      ConfinementError,
    );
  });

  it("allows new files inside a root, and accepts more than one root", () => {
    const c = createConfiner([root, outside]);
    expect(c.forWrite(join(root, "sub", "new", "out.pdf"))).toBe(
      join(root, "sub", "new", "out.pdf"),
    );
    expect(c.existing(join(outside, "secret.pdf"))).toBe(join(outside, "secret.pdf"));
  });

  it("limits nothing without roots, and rejects a root that doesn't exist", () => {
    expect(createConfiner([]).existing(join(outside, "secret.pdf"))).toBe(
      join(outside, "secret.pdf"),
    );
    expect(() => createConfiner([join(base, "nope")])).toThrow(ConfinementError);
  });

  it("handles a root that already ends with a separator", () => {
    expect(createConfiner([parse(root).root]).existing(join(root, "a.pdf"))).toBe(
      join(root, "a.pdf"),
    );
    const withSlash = createConfiner([root + sep]);
    expect(withSlash.existing(join(root, "a.pdf"))).toBe(join(root, "a.pdf"));
    expect(() => withSlash.existing(join(outside, "secret.pdf"))).toThrow(ConfinementError);
    // A sibling whose name starts with the root's name is still outside.
    mkdirSync(`${root}-other`, { recursive: true });
    writeFileSync(join(`${root}-other`, "b.pdf"), "x");
    expect(() => withSlash.existing(join(`${root}-other`, "b.pdf"))).toThrow(ConfinementError);
  });

  it("applies .. after following a link, as the operating system does", () => {
    mkdirSync(join(outside, "sub"), { recursive: true });
    writeFileSync(join(outside, "x.pdf"), "x");
    writeFileSync(join(root, "x.pdf"), "x");
    linkFolder(join(outside, "sub"), join(root, "link-to-sub"));
    const c = createConfiner([root]);
    // Text-wise this is root/x.pdf; for real it is outside/x.pdf.
    expect(() => c.existing(`${root}/link-to-sub/../x.pdf`)).toThrow(ConfinementError);
    expect(() => c.forWrite(`${root}/link-to-sub/../new.pdf`)).toThrow(ConfinementError);
  });
});
