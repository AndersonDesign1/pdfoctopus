// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import type { Command } from "./Commands";
import { matching } from "./Commands";

const command = (name: string, group: string, keywords?: string): Command => ({
  id: name,
  name,
  group,
  keywords,
  run() {},
});

const COMMANDS = [
  command("Rotate pages right", "Pages", "turn"),
  command("Compress", "Pages", "smaller shrink"),
  command("Sign", "Sign", "signature"),
  command("Merge PDFs", "Pages", "combine join"),
  command("Redact", "Protect", "black out hide"),
];

const names = (query: string) => matching(COMMANDS, query).map((c) => c.name);

describe("matching", () => {
  it("lists everything, in order, before anything is typed", () => {
    expect(names("")).toEqual(COMMANDS.map((c) => c.name));
  });

  it("finds by the start of the name, then any word, then other words for it", () => {
    expect(names("rot")).toEqual(["Rotate pages right"]);
    expect(names("pages")[0]).toBe("Rotate pages right");
    expect(names("combine")).toEqual(["Merge PDFs"]);
    expect(names("black")).toEqual(["Redact"]);
  });

  it("needs every word to match", () => {
    expect(names("rotate right")).toEqual(["Rotate pages right"]);
    expect(names("rotate left")).toEqual([]);
  });

  it("puts a name that starts with the word ahead of one that only has it", () => {
    const list = [command("Delete pages", "Pages"), command("Pages", "View")];
    expect(matching(list, "pages").map((c) => c.name)).toEqual(["Pages", "Delete pages"]);
  });
});
