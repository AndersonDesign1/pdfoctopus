<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# Code signing policy

A code signature lets Windows check who published an app and that nobody changed it since.

## Where this stands

PDFoctopus's Windows app and installer are **not code-signed yet**, so Windows SmartScreen may
warn about an unknown publisher. The project plans to apply to the
[SignPath Foundation](https://signpath.org), which signs open-source software for free. It only
accepts projects that have already made a release. This page and the
[changelog](../CHANGELOG.md) will say so when signed releases start.

Once SignPath accepts the project, this will apply to every signed release: Free code signing
provided by [SignPath.io](https://about.signpath.io), certificate by
[SignPath Foundation](https://signpath.org).

## What you can check today

- **Where it came from.** Download the app only from the project's
  [GitHub Releases](https://github.com/AndersonDesign1/pdfoctopus/releases). Every file there is
  built from the public source code by the project's
  [release workflow](https://github.com/AndersonDesign1/pdfoctopus/blob/main/.github/workflows/release.yml),
  not on someone's own computer.
- **Checksums.** Each release has a `SHA256SUMS.txt`. In PowerShell, `Get-FileHash` on the file
  you downloaded should give the same SHA-256.
- **In-app updates** are signed with the project's own update key, and the app refuses an update
  whose signature doesn't match. This is separate from Windows code signing.

## Who does what

- **Authors and reviewers:** the maintainer,
  [AndersonDesign1](https://github.com/AndersonDesign1). Every change goes through a pull request
  and must pass the automated checks before it reaches `main`. Changes from anyone else are
  reviewed by the maintainer.
- **Approver of releases and signing requests:** the maintainer,
  [AndersonDesign1](https://github.com/AndersonDesign1). Only commits on `main` can be released,
  and each release is approved by hand.

## Privacy

What the app sends over the network, and when, is in the [privacy statement](./PRIVACY.md).

## Reporting a problem

If a download looks tampered with, or something published as PDFoctopus shouldn't be, report it
privately through GitHub's
[vulnerability reporting](https://github.com/AndersonDesign1/pdfoctopus/security/advisories/new).
