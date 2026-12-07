#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Checks a built conversion server image (services/convert/server/Dockerfile): starts it,
# converts a PDF to Word and ODT and an RTF and a protected PDF, and checks the answers and
# that nothing was left in the container's temporary folder. Run from the repository root:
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

check "PDF to Word" 200 --data-binary @fixtures/generated/invoice.pdf \
  "http://127.0.0.1:$port/pdf-to-word?format=docx"
head -c 4 "$out/body" | grep -q PK
check "PDF to ODT" 200 --data-binary @fixtures/generated/invoice.pdf \
  "http://127.0.0.1:$port/pdf-to-word?format=odt"
check "RTF to PDF" 200 --data-binary '{\rtf1\ansi Hello from PDFoctopus.\par}' \
  "http://127.0.0.1:$port/office-to-pdf?type=rtf"
head -c 5 "$out/body" | grep -q '%PDF-'
check "protected PDF" 422 --data-binary @fixtures/generated/encrypted-aes256.pdf \
  "http://127.0.0.1:$port/pdf-to-word?format=docx"
grep -q '"detail":"password"' "$out/body"

left="$(docker exec "$name" sh -c 'ls -A /tmp')"
if [ -n "$left" ]; then
  echo "FAIL left in /tmp: $left" >&2
  exit 1
fi
echo "ok   nothing left in /tmp"
