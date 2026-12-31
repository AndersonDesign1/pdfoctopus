// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Writing files safely: nothing is replaced or left behind that shouldn't be, whatever fails.

import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createConfiner } from "./confine";
import { openPdf, replaceFile, writeAll, writeNew } from "./session";
import { bytes, cli, dir, invoice, out } from "./testCli";
import { fileLinks } from "./testLinks";

// Lets a test make the next write or chown fail, to see what is left behind.
type Write = typeof import("node:fs").writeFileSync;
const hooks = vi.hoisted(() => ({
  write: null as null | ((real: Write, ...args: Parameters<Write>) => void),
  chown: null as null | (() => void),
  link: null as null | ((path: string) => void),
}));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    writeFileSync: (...a: Parameters<Write>) =>
      hooks.write ? hooks.write(actual.writeFileSync, ...a) : actual.writeFileSync(...a),
    fchownSync: (...a: Parameters<typeof actual.fchownSync>) =>
      hooks.chown ? hooks.chown() : actual.fchownSync(...a),
    linkSync: (...a: Parameters<typeof actual.linkSync>) => {
      hooks.link?.(String(a[1]));
      return actual.linkSync(...a);
    },
  };
});

describe("writing files safely", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    hooks.write = null;
    hooks.chown = null;
  });

  const copyOf = (name: string, source = invoice) => {
    const path = out(name);
    writeFileSync(path, bytes(source));
    return path;
  };
  const rotate = ["pages", "rotate"];

  it("a file made while others are written is neither replaced nor removed", () => {
    const folder = out("publish-race");
    mkdirSync(folder);
    const [a, b] = [join(folder, "a.pdf"), join(folder, "b.pdf")];
    const bytes = new TextEncoder().encode("mine");
    // Someone makes b.pdf after the existence check, and swaps a.pdf for their own file.
    hooks.link = (path) => {
      if (path !== b) {
        return;
      }
      writeFileSync(b, "theirs");
      rmSync(a);
      writeFileSync(a, "theirs too");
    };
    try {
      expect(() =>
        writeAll(
          [
            { path: a, bytes },
            { path: b, bytes },
          ],
          false,
        ),
      ).toThrow("already exists");
    } finally {
      hooks.link = null;
    }
    expect(readFileSync(b, "utf8")).toBe("theirs");
    expect(readFileSync(a, "utf8")).toBe("theirs too");
    expect(readdirSync(folder).sort()).toEqual(["a.pdf", "b.pdf"]);
  });

  it("a failed group write removes only the files it made", () => {
    const folder = out("publish-undo");
    mkdirSync(folder);
    const [a, b] = [join(folder, "a.pdf"), join(folder, "b.pdf")];
    hooks.link = (path) => {
      if (path === b) {
        writeFileSync(b, "theirs");
      }
    };
    try {
      expect(() =>
        writeAll(
          [
            { path: a, bytes: new Uint8Array([1]) },
            { path: b, bytes: new Uint8Array([2]) },
          ],
          false,
        ),
      ).toThrow("already exists");
    } finally {
      hooks.link = null;
    }
    expect(existsSync(a)).toBe(false);
    expect(readdirSync(folder)).toEqual(["b.pdf"]);
  });

  it.skipIf(!fileLinks)(
    "a symlink swapped in for a published file isn't removed by the undo",
    () => {
      const folder = out("publish-symlink");
      mkdirSync(folder);
      const [a, b, keep] = ["a.pdf", "b.pdf", "keep.pdf"].map((n) => join(folder, n)) as [
        string,
        string,
        string,
      ];
      // Someone keeps our a.pdf under another name and puts a symlink to it in its place.
      hooks.link = (path) => {
        if (path !== b) {
          return;
        }
        linkSync(a, keep);
        rmSync(a);
        symlinkSync(keep, a);
        writeFileSync(b, "theirs");
      };
      try {
        expect(() =>
          writeAll(
            [
              { path: a, bytes: new Uint8Array([1]) },
              { path: b, bytes: new Uint8Array([2]) },
            ],
            false,
          ),
        ).toThrow("already exists");
      } finally {
        hooks.link = null;
      }
      expect(readdirSync(folder).sort()).toEqual(["a.pdf", "b.pdf", "keep.pdf"]);
    },
  );

  it("without hard links, new files are refused unless --force", () => {
    const folder = out("publish-nolink");
    mkdirSync(folder);
    const file = { path: join(folder, "a.pdf"), bytes: new Uint8Array([1]) };
    hooks.link = () => {
      throw Object.assign(new Error("not supported"), { code: "EPERM" });
    };
    try {
      expect(() => writeAll([file], false)).toThrow("doesn't support hard links");
      expect(readdirSync(folder)).toEqual([]);
      writeAll([file], true);
    } finally {
      hooks.link = null;
    }
    expect(readdirSync(folder)).toEqual(["a.pdf"]);
  });

  it("a hard link to the input is the input", async () => {
    const copy = copyOf("hl-src.pdf");
    const alias = out("hl-alias.pdf");
    linkSync(copy, alias);
    const r = await cli([...rotate, copy, "--degrees", "90", "-o", alias, "--force"]);
    expect(r.code).toBe(1);
    expect(bytes(copy)).toEqual(bytes(invoice));
    expect((await cli(["render", copy, "-o", alias, "--force"])).code).toBe(1);
    expect(bytes(copy)).toEqual(bytes(invoice));
  });

  it("split refuses an output that is a hard link to the input, before writing anything", async () => {
    const src = copyOf("split-src.pdf");
    const folder = out("split-hl");
    const plan = (
      await cli(["pages", "split", src, "--every", "1", "-o", folder, "--dry-run", "--json"])
    ).json();
    mkdirSync(folder);
    linkSync(src, plan.files[0].path);
    const r = await cli(["pages", "split", src, "--every", "1", "-o", folder, "--force"]);
    expect(r.code).toBe(1);
    expect(bytes(src)).toEqual(bytes(invoice));
    expect(readdirSync(folder)).toHaveLength(1);
  });

  it("a failed new file does not stay behind, and a retry works", () => {
    const path = out("partial.pdf");
    hooks.write = (real, fd, data) => {
      real(fd, (data as Uint8Array).slice(0, 10));
      throw new Error("disk full");
    };
    expect(() => writeNew(path, bytes(invoice), false)).toThrow(/Can't write/);
    hooks.write = null;
    expect(existsSync(path)).toBe(false);
    writeNew(path, bytes(invoice), false);
    expect(bytes(path)).toEqual(bytes(invoice));
  });

  it("--force keeps the old file whole when the new one can't be written", () => {
    const path = out("forced.pdf");
    writeFileSync(path, "old contents");
    const before = readdirSync(dir).length;
    hooks.write = (real, fd, data) => {
      real(fd, (data as Uint8Array).slice(0, 10));
      throw new Error("disk full");
    };
    expect(() => writeNew(path, bytes(invoice), true)).toThrow(/Can't write/);
    hooks.write = null;
    expect(readFileSync(path, "utf8")).toBe("old contents");
    expect(readdirSync(dir).length).toBe(before);
    writeNew(path, bytes(invoice), true);
    expect(bytes(path)).toEqual(bytes(invoice));
  });

  it("split writes every file or none", async () => {
    const src = copyOf("split-all.pdf");
    await cli(["pages", "merge", src, src, "-o", out("split-all-2.pdf")]);
    const two = out("split-all-2.pdf");
    const folder = out("split-fail");
    let calls = 0;
    hooks.write = (real, ...a) => {
      // The second file fails part-way; the first was complete.
      if (++calls === 2) {
        throw new Error("disk full");
      }
      real(...a);
    };
    const r = await cli(["pages", "split", two, "--every", "1", "-o", folder]);
    hooks.write = null;
    expect(r.code).toBe(2);
    expect(readdirSync(folder)).toEqual([]);
    expect((await cli(["pages", "split", two, "--every", "1", "-o", folder])).code).toBe(0);
    expect(readdirSync(folder)).toHaveLength(2);
  });

  it("an in-place write refuses a file that changed since it was read", () => {
    const path = copyOf("changed.pdf");
    const ctx = { confine: createConfiner([]) };
    const doc = openPdf(ctx, path, {});
    doc.engine.close();
    const newer = new Uint8Array([...bytes(invoice), 10, 10]);
    writeFileSync(path, newer);
    expect(() => replaceFile(path, bytes(invoice), doc.stamp)).toThrow(/changed while/);
    expect(bytes(path)).toEqual(newer);
    const fresh = openPdf(ctx, path, {});
    fresh.engine.close();
    replaceFile(path, bytes(invoice), fresh.stamp);
    expect(bytes(path)).toEqual(bytes(invoice));
    expect(readdirSync(dir).filter((n) => n.includes("changed.pdf"))).toEqual(["changed.pdf"]);
  });

  const asRoot = process.getuid?.() === 0 ? it : it.skip;

  asRoot("an in-place write keeps the owner and group", async () => {
    const path = copyOf("owned.pdf");
    const { chownSync } = await import("node:fs");
    chownSync(path, 12_345, 23_456);
    expect((await cli([...rotate, path, "--degrees", "90", "--in-place"])).code).toBe(0);
    expect(statSync(path)).toMatchObject({ uid: 12_345, gid: 23_456 });
  });

  asRoot("an in-place write refuses, and changes nothing, if the owner can't be kept", async () => {
    const path = copyOf("owned-fail.pdf");
    const { chownSync } = await import("node:fs");
    chownSync(path, 12_345, 23_456);
    hooks.chown = () => {
      throw new Error("operation not permitted");
    };
    const r = await cli([...rotate, path, "--degrees", "90", "--in-place"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("owner");
    expect(bytes(path)).toEqual(bytes(invoice));
    expect(readdirSync(dir).filter((n) => n.includes("owned-fail.pdf"))).toEqual([
      "owned-fail.pdf",
    ]);
  });
});
