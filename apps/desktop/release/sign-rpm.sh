#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Signs the .rpm with our GPG key, checks the signature and writes the public key next to it
# for people to import. Used by release.yml; how the key is made: RELEASING.md.
#
#   RPM_GPG_PRIVATE_KEY=... RPM_GPG_PASSPHRASE=... sign-rpm.sh FILE.rpm PUBLIC-KEY.asc
set -euo pipefail

package="$1"
public_key="$2"

# A keyring of its own, deleted at the end, so the key isn't left on the machine.
work="$(mktemp -d)"
export GNUPGHOME="$work/gnupg"
trap 'gpgconf --kill all || true; rm -rf "$work"' EXIT
mkdir -m 700 "$GNUPGHOME"
(umask 077 && printf '%s' "$RPM_GPG_PASSPHRASE" > "$work/passphrase")

printf '%s\n' "$RPM_GPG_PRIVATE_KEY" | gpg --batch --quiet --import
fingerprint="$(gpg --batch --list-secret-keys --with-colons | awk -F: '$1 == "fpr" { print $10; exit }')"
gpg --batch --armor --export "$fingerprint" > "$public_key"

rpmsign --addsign \
  --define "_gpg_name $fingerprint" \
  --define "_gpg_sign_cmd_extra_args --batch --pinentry-mode loopback --passphrase-file $work/passphrase" \
  "$package"

# As someone who has imported only the public key. rpm also succeeds for an unsigned package,
# just without the word "signatures", so what it says counts.
rpm --dbpath "$work/rpmdb" --initdb
rpm --dbpath "$work/rpmdb" --import "$public_key"
result="$(LC_ALL=C rpm --dbpath "$work/rpmdb" --checksig "$package")"
echo "$result"
if [[ "$result" != *"signatures OK" ]]; then
  echo "The package's signature isn't valid." >&2
  exit 1
fi
echo "Signed with $fingerprint"
