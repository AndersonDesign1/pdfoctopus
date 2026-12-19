// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PdfEngine } from "@pdfoctopus/core/engine";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type Io, run } from "./cli";
import { fieldView } from "./editOps";
import { replaceFile } from "./session";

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
    const names = mk.json().files.map((f: { path: string }) => f.path.split("/").pop());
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
