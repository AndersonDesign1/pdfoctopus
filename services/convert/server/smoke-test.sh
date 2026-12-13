#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Checks a built conversion server image (services/convert/server/Dockerfile): starts it,
# converts an RTF, sends a password-protected Office file and asks for PDF to Word (gone: the
# apps make Word documents on the device), and checks the answers and that nothing was left
# in the container's temporary folder. Run from the repository root:
#
#   services/convert/server/smoke-test.sh pdfoctopus-convert
set -euo pipefail

image="${1:?usage: smoke-test.sh <image>}"
port="${PORT:-18080}"
out="$(mktemp -d)"
name="pdfoctopus-convert-smoke-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$out"' EXIT

docker run -d --rm --name "$name" -p "127.0.0.1:$port:8080" --read-only --tmpfs /tmp "$image" >/dev/null
for _ in $(seq 1 50); do
  curl -fsS "http://127.0.0.1:$port/health" >/dev/null 2>&1 && break
  sleep 0.2
done
test "$(curl -fsS "http://127.0.0.1:$port/health")" = ok

check() { # name, expected status, curl arguments...
  local what="$1" expected="$2"
  shift 2
  local status
  status="$(curl -sS -o "$out/body" -w '%{http_code}' "$@")"
  if [ "$status" != "$expected" ]; then
    echo "FAIL $what: HTTP $status, expected $expected: $(head -c 300 "$out/body")" >&2
    exit 1
  fi
  echo "ok   $what"
}

check "RTF to PDF" 200 --data-binary '{\rtf1\ansi Hello from PDFoctopus.\par}' \
  "http://127.0.0.1:$port/office-to-pdf?type=rtf"
head -c 5 "$out/body" | grep -q '%PDF-' || { echo "FAIL RTF to PDF: the body isn't a PDF" >&2; exit 1; }
# A password-protected 2007+ file: a Compound File with an `EncryptionInfo` stream.
{
  printf '\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1'
  head -c 504 /dev/zero
  printf 'E\0n\0c\0r\0y\0p\0t\0i\0o\0n\0I\0n\0f\0o\0'
} >"$out/protected.docx"
check "protected Word file" 422 --data-binary @"$out/protected.docx" \
  "http://127.0.0.1:$port/office-to-pdf?type=docx"
grep -q '"detail":"password"' "$out/body" ||
  { echo "FAIL protected Word file: no password detail: $(head -c 300 "$out/body")" >&2; exit 1; }
check "PDF to Word is gone" 404 --data-binary @fixtures/generated/invoice.pdf \
  "http://127.0.0.1:$port/pdf-to-word?format=docx"

# No zombies: tini (PID 1) reaps what LibreOffice leaves behind.
zombies="$(docker exec "$name" sh -c 'grep -l "^State:.*Z" /proc/[0-9]*/status 2>/dev/null | wc -l')"
if [ "$zombies" != 0 ]; then
  echo "FAIL $zombies zombie processes left" >&2
  exit 1
fi
echo "ok   no zombie processes"

left="$(docker exec "$name" sh -c 'ls -A /tmp')"
if [ -n "$left" ]; then
  echo "FAIL left in /tmp: $left" >&2
  exit 1
fi
echo "ok   nothing left in /tmp"
