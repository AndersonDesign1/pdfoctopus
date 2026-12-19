// SPDX-License-Identifier: AGPL-3.0-or-later

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConfinementError, createConfiner } from "./confine";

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
  symlinkSync(outside, join(root, "link-to-outside"));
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

  it("refuses symlinks that lead out, for reading and writing", () => {
    const c = createConfiner([root]);
    expect(() => c.existing(join(root, "file-link.pdf"))).toThrow(ConfinementError);
    expect(() => c.existing(join(root, "link-to-outside", "secret.pdf"))).toThrow(ConfinementError);
    expect(() => c.forWrite(join(root, "link-to-outside", "new.pdf"))).toThrow(ConfinementError);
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
});
