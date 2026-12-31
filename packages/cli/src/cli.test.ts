// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { PdfEngine } from "@pdfoctopus/core/engine";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Io } from "./cli";
import { run } from "./cli";
import { createConfiner } from "./confine";
import { fieldView } from "./editOps";
import { human } from "./format";
import { openPdf, replaceFile, writeAll, writeNew } from "./session";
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

const fixtures = join(import.meta.dirname, "..", "..", "..", "fixtures");
const invoice = join(fixtures, "generated", "invoice.pdf");
const encrypted = join(fixtures, "generated", "encrypted-aes256.pdf");
const w9 = join(fixtures, "public-domain", "irs-form-w9.pdf");

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pdfoctopus-cli-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Run a command in process. */
async function cli(args: string[], stdin = "") {
  let stdout = "";
  let stderr = "";
  const io: Io = {
    stdout: (t) => {
      stdout += t;
    },
    stderr: (t) => {
      stderr += t;
    },
    readStdin: async () => stdin,
    serveMcp: async () => {},
  };
  const code = await run(args, io);
  return { code, stdout, stderr, json: () => JSON.parse(stdout) };
}

const out = (name: string) => join(dir, name);
const bytes = (path: string) => new Uint8Array(readFileSync(path));

describe("reading", () => {
  it("info --json has a stable schema", async () => {
    const r = await cli(["info", invoice, "--json"]);
    expect(r.code).toBe(0);
    const j = r.json();
    expect(j.schema).toBe("pdfoctopus.info/1");
    expect(j).toMatchObject({ page_count: 1, encrypted: false, form: { fields: 0 } });
  });

  it("text and search find the same words", async () => {
    const text = (await cli(["text", invoice, "--json"])).json();
    expect(text.pages[0].text).toContain("Northwind Paper Co.");
    const found = (await cli(["search", invoice, "Northwind", "--json"])).json();
    expect(found).toMatchObject({ schema: "pdfoctopus.search/1", count: 3 });
    expect(found.hits[0].page).toBe(1);
  });

  it("render writes a PNG and refuses to overwrite it", async () => {
    const png = out("page.png");
    expect((await cli(["render", invoice, "--page", "1", "--scale", "0.5", "-o", png])).code).toBe(
      0,
    );
    expect(Buffer.from(bytes(png).slice(1, 4)).toString()).toBe("PNG");
    expect((await cli(["render", invoice, "--page", "1", "-o", png])).code).toBe(1);
  });
});

describe("exit codes and passwords", () => {
  it("1 for usage, 2 for a bad file, 3 for a missing or wrong password", async () => {
    expect((await cli(["nonsense"])).code).toBe(1);
    expect((await cli(["info"])).code).toBe(1);
    const bad = out("bad.pdf");
    writeFileSync(bad, "not a pdf");
    expect((await cli(["info", bad])).code).toBe(2);
    expect((await cli(["info", encrypted])).code).toBe(3);
    expect((await cli(["info", encrypted, "--password-stdin"], "wrong\n")).code).toBe(3);
  });

  it("opens a protected file with --password-file or --password-stdin", async () => {
    const pw = out("pw.txt");
    writeFileSync(pw, "open-sesame\n");
    expect((await cli(["info", encrypted, "--password-file", pw])).code).toBe(0);
    const r = await cli(["info", encrypted, "--password-stdin", "--json"], "open-sesame\n");
    expect(r.json().encrypted).toBe(true);
  });

  it("errors are JSON with --json", async () => {
    const r = await cli(["info", encrypted, "--json"]);
    expect(r.json()).toMatchObject({ schema: "pdfoctopus.error/1", ok: false, exit_code: 3 });
  });
});

describe("writing", () => {
  it("an incremental save keeps the original bytes as a prefix", async () => {
    const dest = out("note.pdf");
    const r = await cli([
      "annotate",
      "note",
      invoice,
      "--page",
      "1",
      "--at",
      "100,100",
      "--text",
      "hi",
      "-o",
      dest,
      "--json",
    ]);
    expect(r.json()).toMatchObject({ save_mode: "incremental", written: true });
    const original = bytes(invoice);
    expect(bytes(dest).slice(0, original.length)).toEqual(original);
    expect(bytes(dest).length).toBeGreaterThan(original.length);
  });

  it("highlights search results", async () => {
    const dest = out("highlight.pdf");
    const r = await cli([
      "annotate",
      "highlight",
      invoice,
      "--page",
      "1",
      "--search",
      "Northwind",
      "-o",
      dest,
      "--json",
    ]);
    expect(r.json().added).toBe(3);
  });

  it("never overwrites silently, needs a destination, and --dry-run writes nothing", async () => {
    const dest = out("exists.pdf");
    writeFileSync(dest, "keep me");
    const args = ["pages", "rotate", invoice, "--degrees", "90"];
    expect((await cli([...args, "-o", dest])).code).toBe(1);
    expect(readFileSync(dest, "utf8")).toBe("keep me");
    expect((await cli(args)).code).toBe(1);
    expect((await cli([...args, "-o", invoice])).code).toBe(1);
    const dry = out("dry.pdf");
    const r = await cli([...args, "-o", dry, "--dry-run", "--json"]);
    expect(r.json()).toMatchObject({ dry_run: true, written: false });
    expect(existsSync(dry)).toBe(false);
    expect((await cli([...args, "-o", dest, "--force"])).code).toBe(0);
  });

  it("--in-place changes the file itself", async () => {
    const copy = out("inplace.pdf");
    writeFileSync(copy, bytes(invoice));
    expect((await cli(["pages", "rotate", copy, "--degrees", "90", "--in-place"])).code).toBe(0);
    expect(bytes(copy).length).toBeGreaterThan(bytes(invoice).length);
  });

  it("merge, extract, split, delete and move", async () => {
    const merged = out("merged.pdf");
    await cli(["pages", "merge", invoice, invoice, "-o", merged]);
    expect((await cli(["info", merged, "--json"])).json().page_count).toBe(2);
    const moved = await cli([
      "pages",
      "move",
      merged,
      "--pages",
      "2",
      "--to",
      "1",
      "-o",
      out("moved.pdf"),
      "--json",
    ]);
    expect(moved.json().ok).toBe(true);
    const deleted = out("deleted.pdf");
    await cli(["pages", "delete", merged, "--pages", "2-", "-o", deleted]);
    expect((await cli(["info", deleted, "--json"])).json().page_count).toBe(1);
    const part = out("part.pdf");
    expect((await cli(["pages", "extract", merged, "--pages", "2", "-o", part])).code).toBe(0);
    const folder = out("split");
    const split = await cli(["pages", "split", merged, "--every", "1", "-o", folder, "--json"]);
    expect(split.json().files).toHaveLength(2);
    expect(readdirSync(folder)).toHaveLength(2);
  });

  it("fills and flattens a form", async () => {
    const field = "topmostSubform[0].Page1[0].f1_01[0]";
    const list = (await cli(["form", "list", w9, "--json"])).json();
    expect(list.count).toBeGreaterThan(10);
    const dest = out("filled.pdf");
    const r = await cli(["form", "fill", w9, `${field}=Jane Doe`, "-o", dest, "--json"]);
    expect(r.json().filled[0].value).toBe("Jane Doe");
    const check = (await cli(["form", "list", dest, "--json"])).json();
    expect(check.fields.find((f: { name: string }) => f.name === field).value).toBe("Jane Doe");
    expect((await cli(["form", "fill", w9, "nope=1", "-o", out("never.pdf")])).code).toBe(1);
    expect(existsSync(out("never.pdf"))).toBe(false);
  });

  it("redacting removes the text, rewrites the file, and says so", async () => {
    const dest = out("redacted.pdf");
    const r = await cli(["redact", invoice, "--search", "Contoso", "-o", dest, "--json"]);
    expect(r.json()).toMatchObject({ save_mode: "rewrite", text_gone: true, remaining_matches: 0 });
    expect((await cli(["search", dest, "Contoso", "--json"])).json().count).toBe(0);
    expect(Buffer.from(bytes(dest)).includes("Contoso")).toBe(false);
    const area = await cli([
      "redact",
      invoice,
      "--rect",
      "1,50,50,300,85",
      "-o",
      out("area.pdf"),
      "--json",
    ]);
    expect(area.json().text_removed).toBe(true);
  });

  it("compress, and passwords set and remove", async () => {
    const small = out("small.pdf");
    expect((await cli(["compress", invoice, "--preset", "smallest", "-o", small])).code).toBe(0);
    const locked = out("locked.pdf");
    const set = await cli(
      ["password", "set", invoice, "--new-password-stdin", "-o", locked, "--json"],
      "s3cret\n",
    );
    expect(set.json().save_mode).toBe("rewrite");
    expect((await cli(["info", locked])).code).toBe(3);
    const pw = out("s3cret.txt");
    writeFileSync(pw, "s3cret\n");
    const open = out("unlocked.pdf");
    expect(
      (await cli(["password", "remove", locked, "--password-file", pw, "-o", open])).code,
    ).toBe(0);
    expect((await cli(["info", open])).code).toBe(0);
  });

  it("edit-text changes a line and checks the expected text", async () => {
    const dest = out("edited.pdf");
    const r = await cli([
      "edit-text",
      invoice,
      "--page",
      "1",
      "--line",
      "0",
      "--expected",
      "Northwind Paper Co.",
      "--text",
      "Westwind Paper Co.",
      "-o",
      dest,
    ]);
    expect(r.code).toBe(0);
    expect((await cli(["text", dest, "--json"])).json().pages[0].text).toContain(
      "Westwind Paper Co.",
    );
    const stale = await cli([
      "edit-text",
      invoice,
      "--page",
      "1",
      "--line",
      "0",
      "--expected",
      "Something else",
      "--text",
      "x",
      "-o",
      out("stale.pdf"),
    ]);
    expect(stale.code).toBe(2);
  });
});

describe("review fixes", () => {
  afterEach(() => vi.restoreAllMocks());

  it("annotate takes --rect for shapes and text boxes", async () => {
    for (const [kind, extra] of [
      ["rectangle", []],
      ["ellipse", []],
      ["text", ["--text", "Hi"]],
    ] as const) {
      const dest = out(`shape-${kind}.pdf`);
      const r = await cli([
        "annotate",
        kind,
        invoice,
        "--page",
        "1",
        "--rect",
        "50,50,200,120",
        ...extra,
        "-o",
        dest,
        "--json",
      ]);
      expect(r.code, r.stdout).toBe(0);
      expect(r.json().added).toBe(1);
    }
    const twice = await cli([
      "annotate",
      "rectangle",
      invoice,
      "--page",
      "1",
      "--rect",
      "1,1,2,2",
      "--rect",
      "3,3,4,4",
      "-o",
      out("twice.pdf"),
    ]);
    expect(twice.code).toBe(1);
  });

  it("merge passes --password-file to the appended files", async () => {
    const pw = out("merge-pw.txt");
    writeFileSync(pw, "open-sesame\n");
    const dest = out("merged-enc.pdf");
    const r = await cli([
      "pages",
      "merge",
      encrypted,
      encrypted,
      "--password-file",
      pw,
      "-o",
      dest,
      "--json",
    ]);
    expect(r.code, r.stdout).toBe(0);
    expect(r.json().merged).toBe(2);
  });

  it("render --dry-run writes nothing, and never overwrites the input", async () => {
    const png = out("dry.png");
    const r = await cli(["render", invoice, "--scale", "0.5", "-o", png, "--dry-run", "--json"]);
    expect(r.json()).toMatchObject({ dry_run: true, written: false });
    expect(existsSync(png)).toBe(false);

    const copy = out("render-src.pdf");
    writeFileSync(copy, bytes(invoice));
    const before = bytes(copy);
    expect((await cli(["render", copy, "-o", copy, "--force"])).code).toBe(1);
    expect(bytes(copy)).toEqual(before);
  });

  it.skipIf(!fileLinks)("render never overwrites the input through a symlink", async () => {
    const copy = out("render-linked-src.pdf");
    writeFileSync(copy, bytes(invoice));
    const before = bytes(copy);
    const link = out("render-link.pdf");
    symlinkSync(copy, link);
    expect((await cli(["render", copy, "-o", link, "--force"])).code).toBe(1);
    expect(bytes(copy)).toEqual(before);
  });

  it("redact --search keeps going when the engine caps the matches", async () => {
    const original = PdfEngine.prototype.search;
    // Pretend the engine can only hand back one match at a time.
    vi.spyOn(PdfEngine.prototype, "search").mockImplementation(function (
      this: PdfEngine,
      q: string,
    ) {
      const { hits } = original.call(this, q);
      return { hits: hits.slice(0, 1), truncated: hits.length > 1 };
    });
    const dest = out("capped.pdf");
    const r = await cli(["redact", invoice, "--search", "Northwind", "-o", dest, "--json"]);
    expect(r.code, r.stdout).toBe(0);
    expect(r.json()).toMatchObject({ search_matches: 3, text_gone: true, remaining_matches: 0 });
    vi.restoreAllMocks();
    expect((await cli(["search", dest, "Northwind", "--json"])).json().count).toBe(0);
  });

  it("redact refuses to report success while matches remain", async () => {
    const original = PdfEngine.prototype.search;
    let calls = 0;
    // The first search is cut short without saying so; the check on the saved file is honest.
    vi.spyOn(PdfEngine.prototype, "search").mockImplementation(function (
      this: PdfEngine,
      q: string,
    ) {
      const real = original.call(this, q);
      calls++;
      return calls === 1 ? { hits: real.hits.slice(0, 1), truncated: false } : real;
    });
    const dest = out("remaining.pdf");
    const r = await cli(["redact", invoice, "--search", "Northwind", "-o", dest]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("still readable");
    expect(existsSync(dest)).toBe(false);
  });

  it("split checks every output name first and leaves nothing behind", async () => {
    const folder = out("split-clash");
    await cli(["pages", "merge", invoice, invoice, "-o", out("two.pdf")]);
    const two = out("two.pdf");
    // Make the folder with only the second name taken.
    const mk = await cli([
      "pages",
      "split",
      two,
      "--every",
      "1",
      "-o",
      out("split-names"),
      "--json",
    ]);
    const names = mk.json().files.map((f: { path: string }) => basename(f.path));
    expect(names).toHaveLength(2);
    mkdirSync(folder);
    writeFileSync(join(folder, names[1]), "keep me");
    const r = await cli(["pages", "split", two, "--every", "1", "-o", folder]);
    expect(r.code).toBe(1);
    expect(readdirSync(folder)).toEqual([names[1]]);
    expect(readFileSync(join(folder, names[1]), "utf8")).toBe("keep me");
  });

  it("an in-place write uses its own temp name and removes only that", () => {
    const target = out("stale.pdf");
    writeFileSync(target, bytes(invoice));
    const stale = `${target}.pdfoctopus-${process.pid}.tmp`;
    writeFileSync(stale, "someone else's");
    replaceFile(target, bytes(invoice));
    expect(readFileSync(stale, "utf8")).toBe("someone else's");
    // A failed write (the target is a folder) cleans up its own temp file, not the stale one.
    const folder = out("not-a-file");
    mkdirSync(folder);
    const staleToo = `${folder}.pdfoctopus-${process.pid}.tmp`;
    writeFileSync(staleToo, "still here");
    expect(() => replaceFile(folder, bytes(invoice))).toThrow();
    expect(readFileSync(staleToo, "utf8")).toBe("still here");
    expect(readdirSync(dir).filter((n) => n.startsWith("not-a-file.pdfoctopus-"))).toEqual([
      `not-a-file.pdfoctopus-${process.pid}.tmp`,
    ]);
  });

  it("form list says which checkbox or radio button is on", async () => {
    const list = (await cli(["form", "list", w9, "--json"])).json();
    const box = list.fields.find((f: { kind: string }) => f.kind === "checkbox");
    expect(box.checked).toBe(false);
    const dest = out("checked.pdf");
    await cli(["form", "fill", w9, `${box.name}=true`, "-o", dest]);
    const after = (await cli(["form", "list", dest, "--json"])).json();
    expect(after.fields.find((f: { name: string }) => f.name === box.name).checked).toBe(true);
    const radio = (checked: boolean) =>
      fieldView(0, {
        id: 1,
        name: "colour",
        label: "colour",
        kind: "radio",
        rect: [0, 0, 1, 1],
        value: "red",
        checked,
        options: [],
        readOnly: false,
        required: false,
      } as never);
    expect(radio(true)).toMatchObject({ value: "red", checked: true });
    expect(radio(false)).toMatchObject({ value: "red", checked: false });
  });
});

describe("second review fixes", () => {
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

  it("boolean options take no operand", async () => {
    const dest = out("bool-dest.pdf");
    writeFileSync(dest, "keep me");
    const r = await cli([...rotate, invoice, "--degrees", "90", "-o", dest, "--force=false"]);
    expect(r.code).toBe(1);
    expect(readFileSync(dest, "utf8")).toBe("keep me");
    const copy = copyOf("bool-inplace.pdf");
    expect((await cli([...rotate, copy, "--degrees", "90", "--in-place=false"])).code).toBe(1);
    expect(bytes(copy)).toEqual(bytes(invoice));
    expect((await cli([...rotate, copy, "--degrees", "90", "--in-place"])).code).toBe(0);
  });

  it("unknown options are refused before the file is opened", async () => {
    const copy = copyOf("typo.pdf");
    const r = await cli([...rotate, copy, "--degrees", "90", "--dryrun=true", "--in-place"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("--dryrun");
    expect(bytes(copy)).toEqual(bytes(invoice));
    // A missing file would be exit code 2 if it were opened first.
    expect((await cli(["info", out("missing.pdf"), "--bogus"])).code).toBe(1);
    expect((await cli(["info", invoice, "--force"])).code).toBe(1);
  });

  it("empty or blank numbers are refused, 0 and -90 are not", async () => {
    const dest = out("blank.pdf");
    const edit = ["edit-text", invoice, "--page", "1", "--expected", "Northwind Paper Co."];
    for (const blank of ["", "  "]) {
      const r = await cli([...edit, "--line", blank, "--text", "x", "-o", dest]);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("--line must be a number");
    }
    expect(existsSync(dest)).toBe(false);
    expect((await cli([...rotate, invoice, "--degrees", "", "--dry-run"])).code).toBe(1);
    expect((await cli([...rotate, invoice, "--degrees", "-90", "--dry-run"])).code).toBe(0);
    expect((await cli([...edit, "--line", "0", "--text", "x", "--dry-run"])).code).toBe(0);
  });

  it("--json after -- is text, not an option", async () => {
    const r = await cli(["search", invoice, "--", "--json"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("0 matches\n");
    const err = await cli(["info", encrypted, "--json"]);
    expect(err.json().schema).toBe("pdfoctopus.error/1");
    const plain = await cli(["info", encrypted, "--", "--json"]);
    expect(plain.stdout).toBe("");
  });

  it("an option's value is never read as --json, even when the arguments don't parse", async () => {
    const eaten = await cli(["info", invoice, "--password-file", "--json", "-x"]);
    expect(eaten.code).toBe(1);
    expect(eaten.stdout).toBe("");
    expect(eaten.stderr).toContain("Unknown option -x");
    const after = await cli(["info", invoice, "--password-file", "--", "--json", "-x"]);
    expect(after.code).toBe(1);
    expect(after.json().schema).toBe("pdfoctopus.error/1");
  });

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

  it("a form field called __proto__ is kept", async () => {
    const r = await cli(["form", "fill", w9, "__proto__=Jane", "-o", out("proto.pdf")]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('no field named "__proto__"');
  });

  it("edit-text needs --text, but --text '' is a deletion", async () => {
    const dest = out("needs-text.pdf");
    const args = ["edit-text", invoice, "--page", "1", "--line", "0", "--expected"];
    const missing = await cli([...args, "Northwind Paper Co.", "-o", dest]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("--text");
    expect(existsSync(dest)).toBe(false);
    const empty = await cli([...args, "Northwind Paper Co.", "--text", "", "-o", dest]);
    expect(empty.code, empty.stderr).toBe(0);
    const count = async (file: string) =>
      ((await cli(["search", file, "Northwind", "--json"])).json() as { count: number }).count;
    expect(await count(dest)).toBe((await count(invoice)) - 1);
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

  it("redaction that can't be checked is not written", async () => {
    const pw = out("redact-pw.txt");
    writeFileSync(pw, "open-sesame\n");
    const original = PdfEngine.prototype.authenticate;
    let calls = 0;
    // The first unlock (the input) works; the one on the redacted result doesn't.
    vi.spyOn(PdfEngine.prototype, "authenticate").mockImplementation(function (
      this: PdfEngine,
      p: string,
    ) {
      return ++calls === 1 ? original.call(this, p) : null;
    });
    const dest = out("unchecked.pdf");
    const r = await cli([
      "redact",
      encrypted,
      "--rect",
      "1,0,0,50,50",
      "--password-file",
      pw,
      "-o",
      dest,
    ]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("Nothing was written");
    expect(existsSync(dest)).toBe(false);
  });

  it("annotate --search refuses a cut-off search instead of marking some matches", async () => {
    const original = PdfEngine.prototype.search;
    vi.spyOn(PdfEngine.prototype, "search").mockImplementation(function (
      this: PdfEngine,
      q: string,
    ) {
      return { hits: original.call(this, q).hits, truncated: true };
    });
    const dest = out("cutoff.pdf");
    const r = await cli([
      "annotate",
      "highlight",
      invoice,
      "--page",
      "1",
      "--search",
      "Northwind",
      "-o",
      dest,
    ]);
    expect(r.code).toBe(1);
    expect(existsSync(dest)).toBe(false);
  });

  it("the form listing shows which radio button is selected", () => {
    const line = (checked: boolean) =>
      human({
        schema: "pdfoctopus.form-list/1",
        fields: [{ page: 1, name: "colour", kind: "radio", value: "red", checked }],
      });
    expect(line(true)).toContain('"red" (selected)');
    expect(line(false)).toContain('"red" (not selected)');
  });

  it("render --dry-run says it would write", async () => {
    const r = await cli(["render", invoice, "--scale", "0.5", "-o", out("plan.png"), "--dry-run"]);
    expect(r.stdout).toContain("Dry run: would write");
    expect(r.stdout).not.toContain("Wrote");
  });

  it("--password-file uses only its first line", async () => {
    const pw = out("two-lines.txt");
    writeFileSync(pw, "open-sesame\r\nnot part of it\n");
    expect((await cli(["info", encrypted, "--password-file", pw])).code).toBe(0);
  });

  it("an owner password unlocks a file that opens freely but is restricted", async () => {
    const owner = out("owner.txt");
    writeFileSync(owner, "owner-secret\n");
    const restricted = out("owner-only.pdf");
    const set = await cli([
      "password",
      "set",
      invoice,
      "--deny",
      "edit,copy",
      "--owner-password-file",
      owner,
      "-o",
      restricted,
    ]);
    expect(set.code, set.stderr).toBe(0);
    expect((await cli(["info", restricted])).code).toBe(0);
    const plain = await cli(["password", "remove", restricted, "-o", out("no-owner.pdf")]);
    expect(plain.code).not.toBe(0);
    const open = out("owner-removed.pdf");
    const r = await cli(["password", "remove", restricted, "--password-file", owner, "-o", open]);
    expect(r.code, r.stderr).toBe(0);
    expect(existsSync(open)).toBe(true);
  });
});
