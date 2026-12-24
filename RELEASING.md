# Releasing the desktop app

How to make a release of PDFoctopus (the Windows installer and the Linux packages). The web app doesn't need this: Cloudflare
deploys `main` by itself.

A release is made by `.github/workflows/release.yml` when a tag `vX.Y.Z` is pushed. It only
goes on if the tagged commit is on `main` (it was merged through a reviewed pull request); a
tag on any other commit stops the run before anything is built or signed. It runs the same
checks as every pull request, builds the installer on Windows and the Linux packages on
Ubuntu, signs them (when signing is set up) and creates a **draft** GitHub Release. Nothing reaches anyone until a
person publishes the draft.

## What a release contains

| File                                  | What it is                                                                   |
| ------------------------------------- | ---------------------------------------------------------------------------- |
| `PDFoctopus_X.Y.Z_x64-setup.exe`      | The installer (NSIS). Installs for the current user, no admin rights.        |
| `PDFoctopus_X.Y.Z_x64-setup.exe.sig`  | Its update signature (only when the updater key is set up).                  |
| `PDFoctopus_X.Y.Z_amd64.AppImage`     | The Linux AppImage (64-bit x86). The only Linux package that updates itself. |
| `PDFoctopus_X.Y.Z_amd64.AppImage.sig` | Its update signature (only when the updater key is set up).                  |
| `PDFoctopus_X.Y.Z_amd64.deb`          | The Linux package for Debian, Ubuntu and Mint.                               |
| `PDFoctopus-X.Y.Z-1.x86_64.rpm`       | The Linux package for Fedora and openSUSE (not GPG-signed).                  |
| `latest.json`                         | What installed copies read to find this version (only with the signature).   |
| `SHA256SUMS.txt`                      | SHA-256 checksums of the files above.                                        |

The release notes are the version's section of [CHANGELOG.md](./CHANGELOG.md).

## The version

The app's version is set in one place: `"version"` in `apps/desktop/package.json`.
`tauri.conf.json` reads it from there (`"version": "../package.json"`), so the installer, the
app and Windows' Apps list all show it. The version in `src-tauri/Cargo.toml` isn't used.
Versions are three numbers (`1.2.3`), with no `-beta` or other suffix. The tag is the version
with a `v`: `v1.2.3`. The workflow stops if they don't match.

## Cutting a release

1. **A release pull request.** On a new branch:
   - set `"version"` in `apps/desktop/package.json` (the first release: `0.1.0`);
   - in `CHANGELOG.md`, move what's under `## [Unreleased]` to a new section
     `## [X.Y.Z] - YYYY-MM-DD` below it, and leave `## [Unreleased]` empty above it;
   - `bun run check`, commit with `git commit -s`, push, and open the pull request.
     Merge it once every CI job is green.
2. **A dry run (recommended).** In GitHub: Actions → Release → Run workflow, on `main` (it
   refuses any other branch). It does everything but publish, and keeps the result as the `release-dry-run` artifact of
   that run. Download it and install the app on a Windows PC (TESTING.md, "Phase 7: desktop
   release").
3. **The tag**, on the merged commit of `main`:

   ```bash
   git switch main && git pull
   git tag -a vX.Y.Z -m "PDFoctopus X.Y.Z"
   git push origin vX.Y.Z
   ```

   Pushing a tag doesn't change `main`. The workflow starts by itself (Actions → Release).
4. **Signing requests.** With SignPath set up, SignPath may ask you to approve two signing
   requests (the app, then the installer) on signpath.io. The workflow waits up to 30 minutes
   for each.
5. **Check the draft** (Releases → the draft): the files above are there (without the
   updater key there are no `.sig` files or `latest.json`, and the run shows a warning
   saying so), and the notes are right. Download the installer, compare `Get-FileHash` with
   `SHA256SUMS.txt`, install it.

   **Linux.** The run's summary says if the Linux build failed: the draft then has no
   AppImage, .deb or .rpm and is Windows-only. Fix the Linux build and make a new version, or
   publish the Windows-only draft knowingly. If the Linux files are there: download the
   AppImage on an x86-64 Linux machine, `chmod +x` it and run it. If `latest.json` has a
   `linux-x86_64-appimage` entry, also run an older AppImage with update checks on and
   confirm it offers this version. (The workflow already checked that every signature in
   `latest.json` matches the public key in `tauri.conf.json`, and stops if one doesn't.)
6. **Publish** it, as a normal release (not "pre-release"; installed copies only look at the
   newest normal release). If the updater key is set up (so the draft has `latest.json`),
   copies of the app with update checks on are offered this version the next time they
   start. Without it, people install the new version by hand.

### If something goes wrong

- **The workflow fails before the draft exists:** fix the problem in a pull request, then
  move the tag to the fixed commit: `git push --delete origin vX.Y.Z`,
  `git tag -d vX.Y.Z`, and tag again.
- **The draft is wrong:** delete the draft release, then the tag as above, and start again.
- **It was already published:** never move or reuse its tag (people may have the installer).
  Fix it in a new version, `X.Y.Z+1`.

## One-time setup (repository owner)

Both kinds of signing are optional: without them the workflow still makes a release, with a
warning saying what's missing.

### The `release` environment and the tag ruleset (do these first)

The signing secrets below only protect anything if nobody else can make the workflow use
them. Two settings do that:

1. **An environment.** Settings → Environments → New environment, named exactly `release`
   (the build job uses it). In it:
   - **Deployment branches and tags:** "Selected branches and tags", add the branch `main`
     and the tag pattern `v*`;
   - **Required reviewers:** yourself (and any other maintainer), so every run, the dry run
     too, waits for a click before it can see a secret;
   - put the secrets and variables from the two sections below **in this environment**
     ("Environment secrets", "Environment variables"), not in the repository's secrets.
2. **A tag ruleset.** Settings → Rules → Rulesets → New ruleset → New tag ruleset: name it
   `release tags`, enforcement **Active**, target tags matching `v*`, rules **Restrict
   creations**, **Restrict updates** and **Restrict deletions**, and under bypass list add
   only **Repository admin**. Then only admins can create, move or delete a release tag.

The workflow also checks by itself that a tag (or a dry run's branch) is on `main` before
anything that uses a secret runs, so a tag pushed on an unreviewed commit is refused even
without these settings.

### The updater key (needed for in-app updates)

Updates are signed with a key of our own (Tauri's updater uses minisign), separate from code
signing. The app only installs updates signed with it, and, until its public key is in
`tauri.conf.json`, offers no updates at all. Make it once, on your own computer, never in CI:

1. In the repository, run:

   ```bash
   bun run --cwd apps/desktop tauri signer generate -w ~/.tauri/pdfoctopus-updater.key
   ```

   Choose a long password when it asks. It writes two files: the private key
   `~/.tauri/pdfoctopus-updater.key` and the public key `~/.tauri/pdfoctopus-updater.key.pub`.
2. **Back up both files and the password** somewhere safe (a password manager). If the key or
   its password is lost, installed copies can never be updated again; everyone would have to
   install a new version by hand. Never commit the private key, and never paste it anywhere
   but the secret below.
3. In GitHub: Settings → Environments → `release` → **Add environment secret** (see above):
   - `TAURI_SIGNING_PRIVATE_KEY`: the whole content of `pdfoctopus-updater.key`;
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: its password.
4. In a pull request, replace `REPLACE_WITH_THE_UPDATER_PUBLIC_KEY` in
   `apps/desktop/src-tauri/tauri.conf.json` (`plugins.updater.pubkey`) with the whole content
   of `pdfoctopus-updater.key.pub` (one line starting `dW50cnVzdGVk`). The public key isn't
   secret. From that build on, the app asks at first start whether to look for updates.

Do step 4 before the next release: with the secrets set, the workflow checks every update
signature against the key in `tauri.conf.json` and stops while it's still the placeholder.

The first release with the key can't update itself from an earlier build (earlier builds have
no key); it's installed by hand, and updates from then on.

### Code signing (so Windows trusts the installer)

Without it, Windows SmartScreen warns about the installer ("Windows protected your PC") and
some antivirus programs are suspicious of it. Two options:

**SignPath Foundation (free for open source; the workflow is built for it).**

0. Make an unsigned release first: SignPath only accepts projects that are already released in
   the form to be signed. It also asks for multi-factor login on GitHub and SignPath, a
   [code signing policy](./docs/CODE-SIGNING.md) linked from the home and download pages, and some
   public reputation. Once accepted, add its required credit line to that policy: "Free code
   signing provided by SignPath.io, certificate by SignPath Foundation".
1. Apply at <https://signpath.org> for the free open-source programme, with the repository's
   address. It needs an OSI licence (AGPL is one) and releases built in CI from this
   repository, which `release.yml` does. Approval can take a while.
2. Once accepted, in SignPath (app.signpath.io):
   - the organisation's **ID** is under Settings;
   - create a **project** (or use the one SignPath sets up) and note its **slug**, for
     example `pdfoctopus`;
   - in the project, add this GitHub repository as a **trusted build system** ("GitHub.com"),
     so SignPath only signs what this repository's workflows built;
   - give the project an **artifact configuration** (set as default) that signs the one
     `.exe` in the uploaded zip:

     ```xml
     <?xml version="1.0" encoding="utf-8"?>
     <artifact-configuration xmlns="http://signpath.io/artifact-configuration/v1">
       <zip-file>
         <pe-file path="*.exe">
           <authenticode-sign />
         </pe-file>
       </zip-file>
     </artifact-configuration>
     ```

   - note the **signing policy** slug (usually `release-signing`);
   - create a **CI user**, make it a submitter for that signing policy, and create an **API
     token** for it.
3. In GitHub: Settings → Environments → `release` (see above):
   - environment secret `SIGNPATH_API_TOKEN`: the CI user's API token;
   - environment variables (they aren't secret): `SIGNPATH_ORGANIZATION_ID`,
     `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_SIGNING_POLICY_SLUG`.
4. Do a dry run (above). The run signs the app and the installer, then checks both signatures
   with `Get-AuthenticodeSignature`, and stops if either isn't valid. In the dry run's
   installer: right-click → Properties → Digital Signatures shows the SignPath Foundation
   certificate.

The uninstaller, which the installer writes when installing, isn't signed this way.
SmartScreen doesn't check it when you uninstall from Settings.

**A paid certificate (instead of SignPath).** Since 2023 code signing keys must be kept in
hardware or a cloud service, so this means a cloud signing service (for example Azure
Trusted Signing, or a certificate authority's cloud HSM) rather than a `.pfx` file. Replace
the "Code signing" steps in `release.yml` with that service's signing tool, run on the app
(`$APP`) and then on the installer at the same two places, keeping the
`Get-AuthenticodeSignature` check, with its credentials as secrets. Tauri's own
`bundle.windows.signCommand` isn't used, because the workflow signs the app before it goes
into the installer and the installer after.

### Recommended repository settings

- The `release` environment and the `v*` tag ruleset above.
- Watch the first runs: the workflow has never run on GitHub before this was merged.
