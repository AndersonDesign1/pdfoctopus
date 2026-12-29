#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Builds PDFoctopus's own MuPDF.js into built/ (see README.md): MuPDF's source release, its
# own WebAssembly build (platform/wasm), with only what PDFoctopus uses. Run it after changing
# anything here, and commit built/. CI runs it too and fails if built/ isn't what it makes.
#
#   EMSDK=/path/to/emsdk bash packages/mupdf/build.sh
#
# Needs: an emsdk checkout (https://github.com/emscripten-core/emsdk; this installs the
# version below into it), make, patch, curl, sha256sum, node and npm.
set -euo pipefail

MUPDF_VERSION=1.28.1
MUPDF_SHA256=dc94c60b2537e2ac9a2d379dd3801545f84a3a302d15c9da358362a1270707c3
# The versions MuPDF's own build uses (platform/wasm/tools/build.sh and package.json).
EMSDK_VERSION=4.0.8
TYPESCRIPT_VERSION=5.8.3
TERSER_VERSION=5.39.2

# What's left out, and why (README.md has the details):
# - TOFU, TOFU_CJK: no built-in fallback fonts. The Base 14 fonts stay; the CJK fallback is
#   built/DroidSansFallback.ttf, loaded only for a PDF that needs it (cjk-font.js).
# - Documents other than PDF and HTML (the app makes PDFs from HTML): XPS, SVG, CBZ and
#   pictures as documents, FB2, MOBI, EPUB, Office, plain text and Markdown files.
# - JavaScript in PDFs (mujs), Brotli streams, hyphenation, OCR and barcodes.
# Kept: the Word and OpenDocument writer (extract), for PDF to Word.
DEFINES=(
  -DTOFU -DTOFU_CJK
  -DFZ_ENABLE_HYPHEN=0
  -DFZ_ENABLE_CBZ=0 -DFZ_ENABLE_IMG=0
  -DFZ_ENABLE_FB2=0 -DFZ_ENABLE_MOBI=0 -DFZ_ENABLE_EPUB=0
  -DFZ_ENABLE_OFFICE=0 -DFZ_ENABLE_TXT=0 -DFZ_ENABLE_MD=0
  -DFZ_ENABLE_OCR_OUTPUT=0
)
FEATURES=(brotli=no mujs=no xps=no svg=no)

HERE=$(cd "$(dirname "$0")" && pwd)
WORK="$HERE/.work"
SRC="$WORK/mupdf-$MUPDF_VERSION-source"
: "${EMSDK:?Set EMSDK to an emsdk checkout}"

mkdir -p "$WORK"
TARBALL="$WORK/mupdf-$MUPDF_VERSION-source.tar.gz"
if [ ! -f "$TARBALL" ]; then
  curl -fsSL -o "$TARBALL.part" "https://mupdf.com/downloads/archive/mupdf-$MUPDF_VERSION-source.tar.gz"
  mv "$TARBALL.part" "$TARBALL"
fi
echo "$MUPDF_SHA256  $TARBALL" | sha256sum -c --quiet -
rm -rf "$SRC"
tar xzf "$TARBALL" -C "$WORK"
# Our fixes to MuPDF itself (README.md says what each is for).
for patch in "$HERE"/patches/*.patch; do
  patch -d "$SRC" -p1 --fuzz=0 < "$patch"
done

export EMSDK_QUIET=1
"$EMSDK/emsdk" install "$EMSDK_VERSION" >/dev/null
"$EMSDK/emsdk" activate "$EMSDK_VERSION" >/dev/null
# shellcheck disable=SC1091
source "$EMSDK/emsdk_env.sh"

echo "Compiling MuPDF $MUPDF_VERSION"
# The source's own path is left out of what's built, so the result is the same on any machine.
make --no-print-directory -j "$(nproc)" -C "$SRC" build=small OS=wasm \
  XCFLAGS="${DEFINES[*]} -ffile-prefix-map=$SRC=mupdf" "${FEATURES[@]}" libs

echo "Linking"
OUT="$WORK/out"
rm -rf "$OUT"
mkdir -p "$OUT"
# As MuPDF's build, but -g0: no function names (a quarter of a megabyte only stack traces use).
emcc -o "$OUT/mupdf-wasm.js" \
  -I "$SRC/include" \
  -Os -g0 \
  -ffile-prefix-map="$SRC=mupdf" \
  --no-entry \
  -mno-nontrapping-fptoint \
  -fwasm-exceptions \
  -sSUPPORT_LONGJMP=wasm \
  -sMODULARIZE=1 \
  -sEXPORT_ES6=1 \
  -sEXPORT_NAME='"libmupdf_wasm"' \
  -sALLOW_MEMORY_GROWTH=1 \
  -sTEXTDECODER=2 \
  -sFILESYSTEM=0 \
  -sEXPORTED_RUNTIME_METHODS='["UTF8ToString","lengthBytesUTF8","stringToUTF8","HEAPU8","HEAP32","HEAPU32","HEAPF32"]' \
  "$SRC/platform/wasm/lib/mupdf.c" \
  "$SRC/build/wasm/small/libmupdf.a" \
  "$SRC/build/wasm/small/libmupdf-third.a"
chmod -x "$OUT/mupdf-wasm.wasm"

echo "TypeScript"
WASM="$SRC/platform/wasm"
(
  cd "$WASM"
  sed < lib/mupdf.c '/#include/d' | emcc -E - | node tools/make-wasm-type.js > lib/mupdf-wasm.d.ts
  npm install --no-save --no-audit --no-fund --silent \
    "typescript@$TYPESCRIPT_VERSION" "terser@$TERSER_VERSION" "@types/node@22"
  npx tsc -p . --outDir "$OUT"
  sed -i -e 's/    /\t/g' "$OUT/mupdf.js"
  cp lib/mupdf-wasm.d.ts "$OUT/mupdf-wasm.d.ts"
  npx terser --module -c -m -o "$OUT/mupdf-wasm.js" "$OUT/mupdf-wasm.js"
)

echo "Copying to built/"
BUILT="$HERE/built"
rm -rf "$BUILT"
mkdir -p "$BUILT"
cp "$OUT/mupdf.js" "$OUT/mupdf.d.ts" "$OUT/mupdf-wasm.js" "$OUT/mupdf-wasm.d.ts" \
  "$OUT/mupdf-wasm.wasm" "$BUILT/"
cp "$SRC/resources/fonts/droid/DroidSansFallback.ttf" "$BUILT/"
cp "$SRC/resources/fonts/droid/NOTICE" "$BUILT/DroidSansFallback-NOTICE"
cp "$SRC/COPYING" "$BUILT/COPYING"
(cd "$BUILT" && sha256sum -- * > SHA256SUMS)
ls -l "$BUILT"
