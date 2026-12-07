# Conversion server

Used only by the web app (and later as a desktop fallback) for the two jobs that can't run in
the browser yet: **Office → PDF** (LibreOffice) and **PDF → Word** (DOCX or ODT, with the
desktop app's own MuPDF code). Everything runs on Cloudflare, deployed with the web app from
the repository's `wrangler.jsonc`:

```text
browser ──/api/convert/*──▶ Worker (services/convert/worker)
                             │  kill switch, size, file type, rate and daily limits
                             ├──▶ ConvertLimits Durable Object: daily counts, free servers
                             └──▶ ConvertContainer ×3 (services/convert/server, no internet)
```

Every other path is the web app's static files, served without running the Worker.

## What it promises

- **Opt-in.** The web app uploads only after the user agrees, for that file.
- **Nothing kept.** A file is held in memory and in a temporary folder of its own on the
  conversion server, which is deleted as soon as the answer is ready, also after an error or
  a timeout (and any left by a crash are deleted when the server starts). Nothing is logged
  about a file: the server is never told its name, and only the kind of job, how it ended
  and how long it took are logged.
- **Cut off.** The containers have no internet access, and before LibreOffice opens a Word,
  Excel or PowerPoint 2007+ file, its links to other files and websites are cut, exactly as
  the desktop app does before Microsoft Office opens one (`crates/convert`, `ooxml`).
  Clickable hyperlinks are kept: they aren't fetched, and stay links in the PDF.
- **No IP addresses stored.** The daily counts are kept per SHA-256 hash of the address with
  a secret salt made for that day, and the salt is deleted with the day's counts. The
  per-minute limiter's key is made with the same salt (by the Durable Object, which never
  hands the salt out), so it can't be matched to an address either.

## Limits

All in one place, `packages/convert-api` (the web app shows the same numbers):

| Limit                   | Value                         | Where                                 |
| ----------------------- | ----------------------------- | ------------------------------------- |
| File size               | 25 MB                         | browser, Worker and server            |
| Per address             | 3 a minute, 20 a day (UTC)    | Rate Limiting binding, Durable Object |
| Everyone together       | 300 a day (UTC)               | Durable Object                        |
| Time for one conversion | 60 seconds, then it's stopped | server (the whole process group)      |
| At once                 | 3 (one per container)         | Durable Object, and each server       |

The per-minute limit is counted per Cloudflare location, so it's approximate; the daily ones
are exact. A conversion is counted when it starts, and handed back if no server ran it or the
server failed itself (`detail: "server"`, 502). If the browser goes away (Cancel), the Worker
aborts its request to the server (`request.signal`, with the `enable_request_signal`
compatibility flag in `wrangler.jsonc`); that conversion still counts.

## API

- `GET /api/convert/status`: whether conversions are on, the limits, and how many are left
  today for this address and for everyone (for the consent dialog; nothing is uploaded).
- `POST /api/convert/office-to-pdf?type=docx` with the file as the body: the PDF.
- `POST /api/convert/pdf-to-word?format=docx|odt` with the PDF as the body: the document.

A converted file comes with `X-Conversions-Left`, `X-Conversions-Left-Global` and
`X-Conversions-Reset`. Anything else is JSON `{ reason, message, … }`, with `reason` one of
`too_large`, `rate_minute`, `daily_ip`, `daily_global`, `busy`, `disabled`, `timeout`,
`failed` (with a `detail`: `password`, `corrupt`, `no_pages`, `output_too_large`,
`unpacks_too_large`, `server`) or `unsupported`, and `Retry-After` where waiting helps.

## Turning it on and off

Conversions are **off** until the owner sets the variable `CONVERSIONS_ENABLED` to `true` in
the Cloudflare dashboard (Workers & Pages → pdfoctopus → Settings → Variables and Secrets).
Removing it, or setting anything else, is the kill switch: every conversion request is
refused with `disabled` straight away, before anything is uploaded or counted. Cloudflare
Containers need the Workers Paid plan.

## Deploying

Workers Builds deploys `wrangler.jsonc` as before and is expected to build the container
image from `services/convert/server/Dockerfile` (with the repository root as the build
context) and push it to Cloudflare's registry. **Not verified yet:** that happens for the
first time on the first deploy. Check it worked before setting `CONVERSIONS_ENABLED`: the
deploy log should show the image pushed, and the status should answer (`"enabled":false` until
the variable is set):

```bash
curl https://pdfoctopus.app/api/convert/status
```

Once it's set, convert a file for real (this counts against that day's limits):

```bash
curl -H 'Content-Type: application/octet-stream' --data-binary @fixtures/generated/invoice.pdf \
  -o invoice.docx 'https://pdfoctopus.app/api/convert/pdf-to-word?format=docx'
```

By hand, with Docker running:

```bash
bun run deploy
```

The containers are stateless: rebuilding from scratch is a deploy. If one stops, the next
request starts it again (it sleeps after two minutes without a request).

## Running it locally

The server alone (needs LibreOffice for Office files; `SOFFICE` points at it):

```bash
cargo run --manifest-path services/convert/server/Cargo.toml
curl --data-binary @fixtures/generated/invoice.pdf -o invoice.docx \
  'http://localhost:8080/pdf-to-word?format=docx'
```

The image:

```bash
docker build -f services/convert/server/Dockerfile -t pdfoctopus-convert .
docker run --rm -p 127.0.0.1:8080:8080 --read-only --tmpfs /tmp pdfoctopus-convert
```

The local container can reach the network; on Cloudflare it can't (`enableInternet = false`
in the Worker's `ConvertContainer`).

## Tests

- Server: `cargo test --manifest-path services/convert/server/Cargo.toml`. Unit tests for the
  routes, one-at-a-time, the size limit, errors, the time limit (the whole process group is
  ended) and folder clean-up; `tests/server.rs` starts the built server and converts real
  files (Office files only where LibreOffice is installed).
- Image: `services/convert/server/smoke-test.sh <image>` starts it read-only and converts a
  PDF, an RTF and a protected PDF.
- CI (the `convert` job) runs both: the server's tests with LibreOffice installed (required
  there, not skipped), then builds the image and runs the smoke test.
- Worker and API: `bun run test` (with the rest of the repository).
