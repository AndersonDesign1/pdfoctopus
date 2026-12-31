// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The changelog page's reading of CHANGELOG.md.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { summarize } from "./changelog.ts";

test("lists each release with its date and the names of its changes", () => {
  const releases = summarize(`# Changelog

Some words about the format.

## [Unreleased]

### Added

- **Printing:** print the open file,
  or some of its pages.

## [1.2.0] - 2026-01-02

### Added

- A change without a name, in \`code\`.

### Fixed

- **A [linked](https://example.com) name** and more.
- **Second.** Also fixed.
`);
  assert.deepEqual(releases, [
    {
      name: "Unreleased",
      date: undefined,
      groups: [{ kind: "Added", items: ["Printing"] }],
    },
    {
      name: "1.2.0",
      date: "2026-01-02",
      groups: [
        { kind: "Added", items: ["A change without a name, in <code>code</code>."] },
        { kind: "Fixed", items: ["A linked name", "Second."] },
      ],
    },
  ]);
});

test("leaves out an empty Unreleased section", () => {
  const releases = summarize("## [Unreleased]\n\n## [1.0.0] - 2026-01-01\n\n### Fixed\n\n- One.\n");
  assert.deepEqual(
    releases.map((r) => r.name),
    ["1.0.0"],
  );
});

test("leaves out headings with nothing under them", () => {
  const releases = summarize(
    "## [Unreleased]\n\n### Added\n\n### Fixed\n\n## [1.0.0]\n\n### Added\n\n### Fixed\n\n- One.\n",
  );
  assert.deepEqual(releases, [
    { name: "1.0.0", date: undefined, groups: [{ kind: "Fixed", items: ["One."] }] },
  ]);
});

test("reads the real changelog", () => {
  const file = new URL("../../../../CHANGELOG.md", import.meta.url);
  const releases = summarize(readFileSync(file, "utf8"));
  assert.ok(releases.some((r) => r.name === "0.1.0"));
  for (const release of releases) {
    assert.ok(release.groups.length > 0, release.name);
    assert.ok(release.groups.every((g) => g.items.length > 0 && g.items.every(Boolean)));
  }
});
