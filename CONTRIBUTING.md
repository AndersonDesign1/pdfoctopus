# Contributing to PDFoctopus

Thanks for helping! PDFoctopus is early-stage. Check [PHASES.md](./PHASES.md) to see what is
being worked on.

## Getting started

Requirements: [Bun](https://bun.sh) 1.3+, Node.js 22+, and (for the desktop app only)
[Rust](https://rustup.rs) plus the [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
bun install
```

```bash
bun run dev        # web app at http://localhost:5173
```

```bash
bun run site       # landing page at http://localhost:4321
```

```bash
bun run check      # lint + typecheck + tests (run before every PR)
```

```bash
bun run desktop    # desktop app (needs Rust + Tauri prerequisites)
```

## Developer Certificate of Origin (DCO)

We use the [Developer Certificate of Origin](https://developercertificate.org/). There is no CLA.
Every commit must be signed off, which certifies you wrote it or otherwise have the right to
submit it under the project licence:

```bash
git commit -s -m "Your message"
```

This adds a line like `Signed-off-by: Your Name <you@example.com>` to the commit.

## Licence headers

The project is licensed under **AGPL-3.0-or-later**. Start every new source file with:

```ts
// SPDX-License-Identifier: AGPL-3.0-or-later
```

(Use `#` comments in Rust config / TOML / shell files, `//` in Rust source.)

## Code structure

Lint rules come from [Ultracite](https://www.ultracite.ai)'s presets on Biome (`biome.jsonc`, which
says why a rule is off). [Outtrue](https://interfaces.dev/lint-rules)'s rules for interfaces run on
Oxlint after it (`.oxlintrc.json`, the same way). Rust uses rustfmt and Clippy. Some of the rules below are adapted from
[pstack](https://github.com/cursor/plugins/tree/main/pstack) (MIT).

- **One job per file, 800 lines at most.** The lint enforces it, with no exceptions.
- **Short functions.** The lint stops one that's too complex. Files with older ones are listed in
  `biome.jsonc`: take files off that list by breaking those up, never add one.
- **Each piece of state has one owner.** What belongs to one open document lives with that document,
  not in the app. If two things can change the same state, separate them before adding a lock.
- **Decisions in plain functions, React and Tauri around them.** Work out what to do in a module
  that needs neither, with tests, and keep the component or command thin.
- **Check data where it comes in** (files, storage, the network, Tauri commands), then trust the
  types inside.
- **Shape before code.** For anything bigger than a fix, write down the types and which module owns
  what first. Move code in one commit and change what it does in another.
- **A rule worth repeating becomes a check.** Prefer a lint rule, a type or a test to another
  paragraph here.

## Pull requests

- Every change goes through a pull request. Never push straight to `main`, not even a
  docs-only fix: CI only checks a change before it lands if it's in a PR.
- Keep each PR focused on one change.
- `bun run check` must pass.
- Merge only when every CI job (`web`, `desktop`, `convert`, `signatures`) is green. If `main`
  itself is red, fixing it comes before anything else.
- `bun install` sets up a pre-push hook (`.githooks/pre-push`) that refuses pushes to `main`
  and runs lint and typecheck first. `bun run format` fixes formatting errors.
- If your change completes a task in [PHASES.md](./PHASES.md), tick its box in the same PR.
