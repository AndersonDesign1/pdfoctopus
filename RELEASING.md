# Releasing the desktop app

How to make a release of PDFoctopus (the Windows installer and the Linux packages). The web
app doesn't need this: Cloudflare deploys `main` by itself.

Merging a pull request that raises the version starts a release. `tag-release.yml` (in
`.github/workflows`) sees the new version on `main`, makes the tag `vX.Y.Z` on that commit and
starts `release.yml` for it. That runs the same checks as every pull request, waits for your
approval, builds the installer on Windows and the Linux packages on Ubuntu, signs them (when
signing is set up) and creates a **draft** GitHub Release. Nothing reaches anyone until a
person publishes the draft.

`release.yml` only goes on if the tagged commit is on `main`; a tag on any other commit stops
the run before anything is built or signed.

## What a release contains

| File                                  | What it is                                                                   |
| ------------------------------------- | ---------------------------------------------------------------------------- |
| `PDFoctopus_X.Y.Z_x64-setup.exe`      | The installer (NSIS). Installs for the current user, no admin rights.        |
| `PDFoctopus_X.Y.Z_x64-setup.exe.sig`  | Its update signature (only when the updater key is set up).                  |
| `PDFoctopus_X.Y.Z_amd64.AppImage`     | The Linux AppImage (64-bit x86). The only Linux package that updates itself. |
| `PDFoctopus_X.Y.Z_amd64.AppImage.sig` | Its update signature (only when the updater key is set up).                  |
| `PDFoctopus_X.Y.Z_amd64.deb`          | The Linux package for Debian, Ubuntu and Mint.                               |
| `PDFoctopus-X.Y.Z-1.x86_64.rpm`       | The Linux package for Fedora and openSUSE.                                   |
| `PDFoctopus-rpm-signing-key.asc`      | The public key the .rpm is signed with (only when that key is set up).       |
| `latest.json`                         | What installed copies read to find this version (only with the signature).   |
| `SHA256SUMS.txt`                      | SHA-256 checksums of all the other files, the copies below too.              |

Each download is there a second time under a name that never changes, so the website can link
to `https://github.com/AndersonDesign1/pdfoctopus/releases/latest/download/NAME` and always
give the newest version. They're exact copies, with the same checksums:

| Copy                               | Of                                |
| ---------------------------------- | --------------------------------- |
| `PDFoctopus-windows-x64-setup.exe` | `PDFoctopus_X.Y.Z_x64-setup.exe`  |
| `PDFoctopus-linux-x86_64.AppImage` | `PDFoctopus_X.Y.Z_amd64.AppImage` |
| `PDFoctopus-linux-amd64.deb`       | `PDFoctopus_X.Y.Z_amd64.deb`      |
| `PDFoctopus-linux-x86_64.rpm`      | `PDFoctopus-X.Y.Z-1.x86_64.rpm`   |

Don't rename or remove them in a draft: the website's download links would stop working once
it's published. `latest.json` uses the names with the version. (0.1.0 was
made before this; its copies were added by hand and aren't in its `SHA256SUMS.txt`.)

The release notes are the version's section of [CHANGELOG.md](./CHANGELOG.md).

## The version

The app's version is set in one place: `"version"` in `apps/desktop/package.json`.
`tauri.conf.json` reads it from there (`"version": "../package.json"`), so the installer, the
app and Windows' Apps list all show it. The version in `src-tauri/Cargo.toml` isn't used.
Versions are three numbers (`1.2.3`), with no `-beta` or other suffix. The tag is the version
with a `v`: `v1.2.3`. The workflow stops if they don't match.

## Cutting a release

1. **A dry run (recommended).** Do this before the release pull request is merged, because
   merging it starts the real release. Once everything else for the release is on `main`: in
   GitHub, Actions → Release → Run workflow, on `main` (it refuses any other branch), and
   approve it. It does everything but publish, and keeps the result as the `release-dry-run`
   artifact of that run. Download it and install the app on a Windows PC (TESTING.md, "Phase 7:
   desktop release"). It carries the old version number.
2. **The release pull request.** Keep it to the version and the notes, so the dry run covered
   everything else. On a new branch:
   - set `"version"` in `apps/desktop/package.json`;
   - in `CHANGELOG.md`, move what's under `## [Unreleased]` to a new section
     `## [X.Y.Z] - YYYY-MM-DD` below it, and leave `## [Unreleased]` empty above it (the tests
     fail if the version has no section);
   - `bun run check`, commit with `git commit -s`, push, and open the pull request.

   Something worth showing people? Before the dry run, rewrite the list in
   `apps/web/src/welcome/WhatsNew.tsx` and set the version in `news.ts` beside it. "What's new"
   then opens once for everyone who updates. Leave both alone for a release with only fixes.
3. **Merge it** once every CI job is green. The "Tag release" workflow makes the tag and starts
   the release within a minute or so. If GitHub refuses the tag, push it by hand ("Tagging by
   hand").

   The website's [changelog page](https://pdfoctopus.app/changelog/) is built from
   `CHANGELOG.md` on `main`, so it lists the new version as soon as this is merged, while the
   downloads stay on the version before until step 6. That gap is fine if it's short: merge when
   you have time to finish the steps below the same day. If you give up on the release, move its
   notes back under `## [Unreleased]`.
4. **Approve it once.** When the checks have passed, Actions → Release → the run for `vX.Y.Z`
   waits for the `release` environment: Review deployments → `release` → Approve. The Windows
   and Linux builds wait together, so one approval covers both.

   With SignPath set up, SignPath may also ask you to approve two signing requests (the app,
   then the installer) on signpath.io. The workflow waits up to 30 minutes for each.
5. **Check the draft** (Releases → the draft): the files above are there (without the
   updater key there are no `.sig` files or `latest.json`, and the run shows a warning
   saying so), and the notes are right. Download the installer, compare `Get-FileHash` with
   `SHA256SUMS.txt`, install it.

   **Linux.** Download the AppImage on an x86-64 Linux machine, `chmod +x` it and run it. If
   `latest.json` has a `linux-x86_64-appimage` entry, also run an older AppImage with update
   checks on after publishing and confirm it offers this version. (The workflow already checked
   that every signature in `latest.json` matches the public key in `tauri.conf.json`, and stops
   if one doesn't.) If the run says the draft is Windows-only, read the next section first.
6. **Publish** it, as a normal release (not "pre-release"; installed copies and the website's
   download links only look at the latest normal release). If the updater key is set up (so the
   draft has `latest.json`), copies of the app with update checks on are offered this version
   the next time they start. Without it, people install the new version by hand.

### A Windows-only draft

If only the Linux build fails, the draft is still made, without the AppImage, .deb and .rpm,
and the run says so. **Publishing it as the latest release breaks the website's Linux
downloads:** they point at the latest release, which then has no such files, so they give
"Not found". Linux copies aren't offered an update either. The choices, best first:

- **Fix Linux first.** If it was a passing problem (a download that failed, say), delete the
  draft, then in the run choose "Re-run failed jobs". Otherwise delete the draft and follow "The build fails" below.
- **Publish it without "Set as the latest release".** The website and the app's updates stay
  on the version before, so nobody is offered this one; it's only for people you send there.
- **Publish it as the latest anyway**, for an urgent Windows fix. First change the website's
  Linux links to the last release that has the files
  (`releases/download/vX.Y.Z/PDFoctopus-linux-...`), and change them back at the next release.

### Tagging by hand

Only needed if "Tag release" couldn't make the tag. An admin can tag the merged commit of
`main`; pushing the tag starts the same release:

```bash
git switch main && git pull
git tag -a vX.Y.Z -m "PDFoctopus X.Y.Z"
git push origin vX.Y.Z
```

If the tag is there but no release started, use Actions → Release → Run workflow and choose
the tag instead of `main`. A run for a tag is always a release, and a run for `main` is always
a dry run. A second release of the same version stops instead of making a second draft.

### If something goes wrong

- **"Tag release" failed and there's no tag:** its log says why. If the version has no section
  in `CHANGELOG.md`, or is older than the newest release, fix that in a pull request; merging it
  tries again. If GitHub refused the tag, check the tag ruleset (below) and re-run the job, or
  tag by hand.
- **"Tag release" failed after making the tag:** re-run the job. It starts the release only if
  it hasn't started.
- **The build fails for a passing reason** (a download, a busy server): in the run, "Re-run
  failed jobs". The tag stays.
- **The build fails and the code needs a fix:** get the fix ready in a pull request, keeping
  the version. Just before merging it, delete the tag (admins only):
  `git push --delete origin vX.Y.Z`, and `git tag -d vX.Y.Z` if you have it. Merge nothing else in
  between, or that merge gets the tag. Merging the fix then tags
  the fixed commit and starts again. If you merged first, delete the tag and re-run that
  merge's "Tag release" job.
- **The draft is wrong:** delete the draft, then do the same as above.
- **You raised the version by mistake:** don't approve the run; cancel it, delete the tag, and
  put the version back in a pull request. Delete the tag again if another merge made it before that.
- **It was already published:** never move or reuse its tag (people may have the installer).
  Fix it in a new version.

## One-time setup (repository owner)

All three kinds of signing are optional: without them the workflow still makes a release, with a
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
   - put the secrets and variables from the three sections below **in this environment**
     ("Environment secrets", "Environment variables"), not in the repository's secrets.
2. **A tag ruleset.** Settings → Rules → Rulesets → New ruleset → New tag ruleset: name it
   `release tags`, enforcement **Active**, target tags matching `v*`, rules **Restrict
   updates** and **Restrict deletions**, and under bypass list add only **Repository admin**.
   Then only admins can move or delete a release tag; the workflows can add one but never
   change it.

   Leave **Restrict creations** off (it was on until 0.1.1), or "Tag release" can't make the tag
   and an admin has to: GitHub refuses its own Actions app on the bypass list of a repository that
   belongs to a personal account. Without that rule, anyone who can push to this repository can add a `v*` tag, but
   that isn't enough to sign anything: every build still waits for the approval above. Before
   approving, check that the run's tag is one you expect.
3. **Workflow permissions.** Settings → Actions → General → Workflow permissions can stay on
   "Read repository contents". "Tag release" asks for the two it needs itself.

The workflow also checks by itself that a tag (or a dry run's branch) is on `main` before
anything that uses a secret runs. A tag on some other commit runs that commit's copy of the
workflow, though, so the approval is the protection that counts.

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

### The .rpm signing key (so Fedora and openSUSE can check the package)

Without it the .rpm works, but installing it by hand warns that it isn't signed (openSUSE), and
nobody can check that it came from us. The key is a GPG key only for this, separate from the two
kinds above. Make it once, on your own computer (Linux, or Git Bash on Windows), never in CI:

1. Make the key and choose a long passphrase when it asks. The address is public; use one meant
   for the project:

   ```bash
   gpg --quick-generate-key "PDFoctopus packages <ADDRESS>" rsa4096 sign never
   ```

2. Export both halves, using the same address:

   ```bash
   gpg --armor --export-secret-keys ADDRESS > pdfoctopus-rpm.key
   gpg --armor --export ADDRESS > pdfoctopus-rpm.asc
   ```

3. **Back up `pdfoctopus-rpm.key` and the passphrase** in a password manager, then delete the
   file. With a lost key the next releases need a new one, which people have to import again.
4. In GitHub: Settings → Environments → `release` → **Add environment secret**:
   - `RPM_GPG_PRIVATE_KEY`: the whole content of `pdfoctopus-rpm.key`;
   - `RPM_GPG_PASSPHRASE`: its passphrase.
5. Do a dry run. The "Package signing" step must end with `digests signatures OK`, and the
   result has `PDFoctopus-rpm-signing-key.asc`, the same as your `pdfoctopus-rpm.asc`.

If signing fails (a wrong passphrase, say), the Linux build fails and the draft is Windows-only.

To check a downloaded package, people import the key once and look for `signatures OK` (rpm says
`digests OK` for an unsigned package too):

```bash
sudo rpm --import PDFoctopus-rpm-signing-key.asc
rpm -K PDFoctopus-linux-x86_64.rpm
```

### Recommended repository settings

- The `release` environment and the `v*` tag ruleset above.
- Watch the first release that "Tag release" starts: making the tag and starting the release
  from a merge can only be tried on GitHub.
