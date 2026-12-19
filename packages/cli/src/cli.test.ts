// SPDX-License-Identifier: AGPL-3.0-or-later

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Io, run } from "./cli";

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
