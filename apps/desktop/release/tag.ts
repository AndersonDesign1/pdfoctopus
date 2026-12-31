// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Decides whether a push to main starts a release (.github/workflows/tag-release.yml): it does
// when the version in apps/desktop/package.json has no tag yet. Only reads; the workflow makes
// the tag. No dependencies.

import { spawnSync } from "node:child_process";
import { isReleaseVersion, releaseNotes } from "./release";

export interface TagState {
  /** The checked-out commit, which is the one that was pushed. */
  commit: string;
  /** Whether that commit is on origin/main. */
  onMain: boolean;
  /** The remote's tags, each with the commit it points at. */
  tags: Map<string, string>;
}

export interface TagPlan {
  /**
   * "tag": make the tag and start the release. "check": this commit already has the tag, so
   * this is a rerun; start the release only if it never started. "none": nothing to release.
   */
  action: "tag" | "check" | "none";
  tag: string;
  message: string;
}

/** Runs git in `cwd` and returns its exit code and output; throws if it can't be run. */
function git(cwd: string, args: string[]): { status: number | null; stdout: string } {
  const { status, stdout, stderr, error } = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (error) {
    throw error;
  }
  if (status !== 0 && stderr) {
    process.stderr.write(stderr);
  }
  return { status, stdout };
}

function gitOutput(cwd: string, args: string[]): string {
  const { status, stdout } = git(cwd, args);
  if (status !== 0) {
    throw new Error(`git ${args.join(" ")} failed (exit code ${status}).`);
  }
  return stdout;
}

/** The tags in the output of `git ls-remote --tags`, each with its commit. */
export function parseRemoteTags(output: string): Map<string, string> {
  const tags = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const [, id, name, peeled] = /^([0-9a-f]+)\trefs\/tags\/(.+?)(\^\{\})?$/.exec(line) ?? [];
    // An annotated tag has two lines: the tag object, then "name^{}" with the commit.
    if (id && name && (peeled || !tags.has(name))) {
      tags.set(name, id);
    }
  }
  return tags;
}

/** Reads the state from a clone: its commit and origin/main, and the tags the remote has now. */
export function readTagState(cwd: string): TagState {
  const commit = gitOutput(cwd, ["rev-parse", "HEAD"]).trim();
  const { status } = git(cwd, ["merge-base", "--is-ancestor", commit, "refs/remotes/origin/main"]);
  // 0 is yes and 1 is no; anything else means it couldn't be checked.
  if (status !== 0 && status !== 1) {
    throw new Error("Couldn't check that the commit is on origin/main.");
  }
  const tags = parseRemoteTags(gitOutput(cwd, ["ls-remote", "--tags", "origin"]));
  return { commit, onMain: status === 0, tags };
}

function compareVersions(a: string, b: string): number {
  const [left, right] = [a, b].map((version) => version.split(".").map(Number));
  for (let i = 0; i < 3; i++) {
    const difference = (left?.[i] ?? 0) - (right?.[i] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}

/** What to do for the version at the checked-out commit. Throws if it can't be released. */
export function planTag(version: string, changelog: string, state: TagState): TagPlan {
  if (!isReleaseVersion(version)) {
    throw new Error(
      `Nothing was tagged: apps/desktop/package.json has version "${version}"; a release needs ` +
        "three numbers, like 1.2.3.",
    );
  }
  const tag = `v${version}`;
  const tagged = state.tags.get(tag);
  if (tagged === state.commit) {
    return { action: "check", tag, message: `${tag} is already on this commit.` };
  }
  if (tagged) {
    return {
      action: "none",
      tag,
      message: `${tag} already exists, so there's nothing to release.`,
    };
  }
  if (!state.onMain) {
    throw new Error(`Nothing was tagged: commit ${state.commit} isn't on main.`);
  }
  const newest = [...state.tags.keys()]
    .filter((name) => name.startsWith("v") && isReleaseVersion(name.slice(1)))
    .map((name) => name.slice(1))
    .sort(compareVersions)
    .at(-1);
  if (newest && compareVersions(version, newest) < 0) {
    throw new Error(
      `Nothing was tagged: version ${version} is older than v${newest}, which already has a tag. ` +
        "Set a newer version in apps/desktop/package.json.",
    );
  }
  try {
    releaseNotes(changelog, version);
  } catch (err) {
    throw new Error(`Nothing was tagged: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { action: "tag", tag, message: `${tag} is new, so this commit is released as ${tag}.` };
}
