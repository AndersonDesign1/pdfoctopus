# SPDX-License-Identifier: AGPL-3.0-or-later
#
# The conversion server's container image (services/convert/README.md). Built from the
# repository root, which wrangler.jsonc sets as the build context; Dockerfile.dockerignore
# (next to this file) keeps the context to the two crates it needs:
#
#   docker build -f services/convert/server/Dockerfile -t pdfoctopus-convert .
#
# Cloudflare Containers run linux/amd64 images.

# --- Build: the server and MuPDF (built from the source the mupdf crate bundles) ----------
FROM rust:1.97-trixie AS build
# MuPDF's build needs make and a C compiler (in the image already), and bindgen needs libclang.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libclang-dev pkg-config \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY crates/convert crates/convert
COPY services/convert/server services/convert/server
RUN cargo build --release --locked --manifest-path services/convert/server/Cargo.toml \
 && cp services/convert/server/target/release/pdfoctopus-convert-server /usr/local/bin/

# --- Run: headless LibreOffice and the server -------------------------------------------
FROM debian:trixie-slim
# The -nogui packages: no X11 or desktop libraries. Fonts metric-compatible with Office's own
# (Liberation for Arial, Times New Roman and Courier New; Carlito for Calibri; Caladea for
# Cambria), so pages break where they do in Office, plus DejaVu and Noto for other scripts.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      tini \
      libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui \
      fonts-liberation fonts-crosextra-carlito fonts-crosextra-caladea \
      fonts-dejavu-core fonts-noto-core \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10001 --home-dir /nonexistent --shell /usr/sbin/nologin convert
COPY --from=build /usr/local/bin/pdfoctopus-convert-server /usr/local/bin/
# Each conversion uses a folder of its own under TMPDIR, with its own LibreOffice profile.
ENV PORT=8080 SOFFICE=/usr/bin/soffice TMPDIR=/tmp
USER convert
EXPOSE 8080
# tini is PID 1: it reaps the processes LibreOffice leaves behind once their parent is gone
# (the server ends each conversion's whole process group), so no zombies pile up.
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/pdfoctopus-convert-server"]
