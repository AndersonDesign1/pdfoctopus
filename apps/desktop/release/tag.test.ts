// SPDX-License-Identifier: AGPL-3.0-or-later

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { TagState } from "./tag";
import { parseRemoteTags, planTag, readTagState } from "./tag";

const CHANGELOG = "# Changelog\n\n## [Unreleased]\n\n## [0.10.0] - 2027-02-01\n\n- Something.\n";
const HERE = "a".repeat(40);
const ELSEWHERE = "b".repeat(40);

function state(tags: Record<string, string> = {}, onMain = true): TagState {
  return { commit: HERE, onMain, tags: new Map(Object.entries(tags)) };
}

describe("what a push to main does", () => {
  test("a new version with notes is tagged", () => {
    const plan = planTag("0.10.0", CHANGELOG, state({ "v0.9.0": ELSEWHERE, "v0.1.0": ELSEWHERE }));
    expect(plan).toMatchObject({ action: "tag", tag: "v0.10.0" });
    expect(planTag("0.10.0", CHANGELOG, state()).action).toBe("tag");
  });

  test("a version that has its tag is left alone, notes or not", () => {
    expect(planTag("0.10.0", CHANGELOG, state({ "v0.10.0": ELSEWHERE })).action).toBe("none");
    expect(planTag("0.9.0", CHANGELOG, state({ "v0.9.0": ELSEWHERE })).action).toBe("none");
  });

  test("a rerun on the tagged commit checks that the release started", () => {
    expect(planTag("0.10.0", CHANGELOG, state({ "v0.10.0": HERE })).action).toBe("check");
  });

  test("an older version is refused, comparing numbers and not text", () => {
    const changelog = "## [0.9.0]\n\n- Old.\n";
    expect(() => planTag("0.9.0", changelog, state({ "v0.10.0": ELSEWHERE }))).toThrow(
      /older than v0\.10\.0/,
    );
  });

  test("tags that aren't release versions don't count", () => {
    const tags = { v9: ELSEWHERE, "v2.0.0-beta": ELSEWHERE, "9.0.0": ELSEWHERE };
    expect(planTag("0.10.0", CHANGELOG, state(tags)).action).toBe("tag");
  });

  test("missing notes, a commit off main and an odd version are refused", () => {
    expect(() => planTag("0.11.0", CHANGELOG, state())).toThrow(
      /Nothing was tagged.*no "## \[0\.11\.0\]" section/,
    );
    expect(() => planTag("0.10.0", CHANGELOG, state({}, false))).toThrow(/isn't on main/);
    expect(() => planTag("0.10.0-rc.1", CHANGELOG, state())).toThrow(/three numbers/);
    expect(() => planTag("1.0.0\naction=tag", CHANGELOG, state())).toThrow(/three numbers/);
  });
});

test("an annotated tag counts as its commit, not as the tag object", () => {
  const output = `${ELSEWHERE}\trefs/tags/v1.0.0\n${HERE}\trefs/tags/v1.0.0^{}\n${HERE}\trefs/tags/light\n`;
  expect(parseRemoteTags(output)).toEqual(
    new Map([
      ["v1.0.0", HERE],
      ["light", HERE],
    ]),
  );
  expect(parseRemoteTags("")).toEqual(new Map());
});

// Each runs git about twenty times, which is slow on Windows while the other tests run.
describe("reading a clone", { timeout: 30_000 }, () => {
  let dir: string;
  let clone: string;
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-C", clone, ...args],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  const commit = () => {
    git("-c", "commit.gpgSign=false", "commit", "--allow-empty", "-m", "Change");
    return git("rev-parse", "HEAD");
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pdfoctopus-tag-"));
    clone = join(dir, "clone");
    execFileSync("git", ["init", "--quiet", "--bare", join(dir, "remote")]);
    execFileSync("git", ["init", "--quiet", "--initial-branch=main", clone]);
    git("remote", "add", "origin", join(dir, "remote"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("sees the remote's tags and whether the commit is on main", () => {
    const first = commit();
    git("push", "origin", "main");
    git("-c", "tag.gpgSign=false", "tag", "-a", "v1.0.0", "-m", "One");
    git("push", "origin", "v1.0.0");
    // Only on this computer, so it doesn't count.
    git("-c", "tag.gpgSign=false", "tag", "-a", "v2.0.0", "-m", "Two");
    expect(readTagState(clone)).toEqual({
      commit: first,
      onMain: true,
      tags: new Map([["v1.0.0", first]]),
    });
    const unpushed = commit();
    expect(readTagState(clone)).toMatchObject({ commit: unpushed, onMain: false });
  });

  test("throws rather than guess when it can't read the remote or main", () => {
    commit();
    expect(() => readTagState(clone)).toThrow(/origin\/main/);
    git("push", "origin", "main");
    git("remote", "set-url", "origin", join(dir, "gone"));
    expect(() => readTagState(clone)).toThrow(/ls-remote/);
  });
});
