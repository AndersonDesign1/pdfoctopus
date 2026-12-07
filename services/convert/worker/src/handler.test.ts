// SPDX-License-Identifier: AGPL-3.0-or-later

import { type ErrorBody, HEADERS, LIMITS, type Status } from "@pdfoctopus/convert-api";
import { describe, expect, test, vi } from "vitest";
import { crossSite, type Deps, handleApi } from "./handler";
import type { Counts, Reservation } from "./limits";

const NOW = Date.parse("2026-12-07T10:00:00Z");
const RESET = "2026-12-08T00:00:00.000Z";
const IP = "203.0.113.9";
const PDF = new TextEncoder().encode("%PDF-1.7\n%âãÏÓ\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
const DOCX = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0]);

function counts(ipLeft: number, globalLeft: number): Counts {
  return { ipLeft, globalLeft, resetsAt: RESET };
}

function makeDeps(overrides: Partial<Deps> = {}) {
  const finish = vi.fn(async (_lease: string, counted: boolean) =>
    counted ? counts(16, 250) : counts(17, 251),
  );
  const convert = vi.fn(
    async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { "Content-Type": "application/pdf" },
      }),
  );
  const deps: Deps = {
    enabled: true,
    now: () => NOW,
    rateLimit: vi.fn(async () => true),
    limits: {
      status: vi.fn(async () => counts(17, 251)),
      rateKey: vi.fn(async (ip: string) => `key-for-${ip.length}`),
      reserve: vi.fn(
        async (): Promise<Reservation> => ({
          ok: true,
          lease: "lease:1",
          slot: 2,
          ...counts(16, 250),
        }),
      ),
      finish,
    },
    convert,
    answerTimeoutMs: 1000,
    ...overrides,
  };
  return { deps, finish, convert };
}

function post(path: string, body: Uint8Array, headers: Record<string, string> = {}) {
  return new Request(`https://pdfoctopus.app${path}`, {
    method: "POST",
    body,
    headers: { "Content-Type": "application/octet-stream", ...headers },
  });
}

async function error(response: Response): Promise<ErrorBody> {
  expect(response.headers.get("Content-Type")).toMatch(/^application\/json/);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  return (await response.json()) as ErrorBody;
}

describe("GET /api/convert/status", () => {
  test("says what's left, the limits and the reset, without uploading anything", async () => {
    const { deps } = makeDeps();
    const response = await handleApi(
      new Request("https://pdfoctopus.app/api/convert/status"),
      IP,
      deps,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const status = (await response.json()) as Status;
    expect(status).toEqual({
      enabled: true,
      maxFileBytes: 25 * 1024 * 1024,
      perMinute: 3,
      dailyPerIp: 20,
      dailyGlobal: 300,
      timeoutSeconds: 60,
      ipLeft: 17,
      globalLeft: 251,
      resetsAt: RESET,
    });
    expect(deps.limits.status).toHaveBeenCalledWith(IP);
  });

  test("when turned off, says so, and doesn't count anything", async () => {
    const { deps } = makeDeps({ enabled: false });
    const response = await handleApi(
      new Request("https://pdfoctopus.app/api/convert/status"),
      IP,
      deps,
    );
    const status = (await response.json()) as Status;
    expect(status).toMatchObject({
      enabled: false,
      ipLeft: null,
      globalLeft: null,
      resetsAt: RESET,
    });
    expect(deps.limits.status).not.toHaveBeenCalled();
  });

  test("other methods and paths are JSON errors", async () => {
    const { deps } = makeDeps();
    const wrongMethod = await handleApi(
      new Request("https://pdfoctopus.app/api/convert/status", { method: "POST" }),
      IP,
      deps,
    );
    expect(wrongMethod.status).toBe(405);
    expect((await error(wrongMethod)).reason).toBe("unsupported");
    const nowhere = await handleApi(new Request("https://pdfoctopus.app/api/nope"), IP, deps);
    expect(nowhere.status).toBe(404);
    expect((await error(nowhere)).reason).toBe("unsupported");
    const getConvert = await handleApi(
      new Request("https://pdfoctopus.app/api/convert/pdf-to-word"),
      IP,
      deps,
    );
    expect(getConvert.status).toBe(405);
  });
});

describe("refused before anything is counted", () => {
  test("the kill switch: disabled, 503", async () => {
    const { deps, convert } = makeDeps({ enabled: false });
    const response = await handleApi(post("/api/convert/pdf-to-word", PDF), IP, deps);
    expect(response.status).toBe(503);
    expect((await error(response)).reason).toBe("disabled");
    expect(convert).not.toHaveBeenCalled();
    expect(deps.limits.reserve).not.toHaveBeenCalled();
  });

  test("another site's page: refused", async () => {
    const { deps } = makeDeps();
    const response = await handleApi(
      post("/api/convert/pdf-to-word", PDF, { Origin: "https://elsewhere.example" }),
      IP,
      deps,
    );
    expect(response.status).toBe(403);
    expect((await error(response)).reason).toBe("unsupported");
    expect(deps.limits.reserve).not.toHaveBeenCalled();
    expect(
      crossSite(
        new Request("https://pdfoctopus.app/x", { headers: { Origin: "https://pdfoctopus.app" } }),
      ),
    ).toBe(false);
    expect(crossSite(new Request("https://pdfoctopus.app/x"))).toBe(false);
    expect(
      crossSite(new Request("https://pdfoctopus.app/x", { headers: { Origin: "null" } })),
    ).toBe(true);
    // The same host on another scheme or port is another origin.
    for (const origin of ["http://pdfoctopus.app", "https://pdfoctopus.app:8443"]) {
      expect(
        crossSite(new Request("https://pdfoctopus.app/x", { headers: { Origin: origin } })),
      ).toBe(true);
    }
  });

  test("an unknown type or format: unsupported", async () => {
    const { deps } = makeDeps();
    for (const path of [
      "/api/convert/office-to-pdf?type=exe",
      "/api/convert/office-to-pdf",
      "/api/convert/pdf-to-word?format=rtf",
    ]) {
      const response = await handleApi(post(path, DOCX), IP, deps);
      expect(response.status).toBe(415);
      expect((await error(response)).reason).toBe("unsupported");
    }
    expect(deps.limits.reserve).not.toHaveBeenCalled();
  });

  test("bytes that aren't what they claim: unsupported", async () => {
    const { deps } = makeDeps();
    const notPdf = await handleApi(post("/api/convert/pdf-to-word", DOCX), IP, deps);
    expect((await error(notPdf)).reason).toBe("unsupported");
    const notOffice = await handleApi(post("/api/convert/office-to-pdf?type=docx", PDF), IP, deps);
    expect((await error(notOffice)).reason).toBe("unsupported");
    const empty = await handleApi(
      post("/api/convert/office-to-pdf?type=docx", new Uint8Array()),
      IP,
      deps,
    );
    expect((await error(empty)).reason).toBe("unsupported");
    expect(deps.limits.reserve).not.toHaveBeenCalled();
  });

  test("too large, from Content-Length, before reading", async () => {
    const { deps } = makeDeps();
    const request = new Request("https://pdfoctopus.app/api/convert/pdf-to-word", {
      method: "POST",
      body: PDF,
      headers: { "Content-Length": String(LIMITS.maxFileBytes + 1) },
    });
    const response = await handleApi(request, IP, deps);
    expect(response.status).toBe(413);
    const body = await error(response);
    expect(body).toMatchObject({ reason: "too_large", maxFileBytes: LIMITS.maxFileBytes });
    expect(deps.limits.reserve).not.toHaveBeenCalled();
  });

  test("too large, while reading, whatever Content-Length said", async () => {
    const { deps } = makeDeps();
    const big = new Uint8Array(LIMITS.maxFileBytes + 10);
    big.set(PDF);
    const response = await handleApi(post("/api/convert/pdf-to-word", big), IP, deps);
    expect(response.status).toBe(413);
    expect((await error(response)).reason).toBe("too_large");
  });

  test("3 a minute: rate_minute, with Retry-After", async () => {
    const { deps } = makeDeps({ rateLimit: vi.fn(async () => false) });
    const response = await handleApi(post("/api/convert/pdf-to-word", PDF), IP, deps);
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect(await error(response)).toMatchObject({ reason: "rate_minute", retryAfterSeconds: 60 });
    expect(deps.limits.reserve).not.toHaveBeenCalled();
  });

  test("the minute limiter counts the keyed hash the limits object makes, not the address", async () => {
    const { deps } = makeDeps();
    await handleApi(post("/api/convert/pdf-to-word", PDF), IP, deps);
    expect(deps.limits.rateKey).toHaveBeenCalledWith(IP);
    expect(deps.rateLimit).toHaveBeenCalledWith(`key-for-${IP.length}`);
  });

  test.each([
    ["daily_ip", 0, 120],
    ["daily_global", 5, 0],
  ] as const)("%s: 429 with when it resets", async (reason, ipLeft, globalLeft) => {
    const { deps, convert } = makeDeps();
    vi.mocked(deps.limits.reserve).mockResolvedValue({
      ok: false,
      reason,
      ...counts(ipLeft, globalLeft),
    });
    const response = await handleApi(post("/api/convert/pdf-to-word", PDF), IP, deps);
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("Tue, 08 Dec 2026 00:00:00 GMT");
    expect(response.headers.get(HEADERS.ipLeft)).toBe(String(ipLeft));
    expect(response.headers.get(HEADERS.globalLeft)).toBe(String(globalLeft));
    expect(await error(response)).toMatchObject({ reason, resetsAt: RESET });
    expect(convert).not.toHaveBeenCalled();
  });

  test("every server busy: 503 busy with Retry-After, at once", async () => {
    const { deps, convert } = makeDeps();
    vi.mocked(deps.limits.reserve).mockResolvedValue({
      ok: false,
      reason: "busy",
      retryAfterSeconds: 15,
      ...counts(17, 251),
    });
    const response = await handleApi(post("/api/convert/pdf-to-word", PDF), IP, deps);
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("15");
    expect(await error(response)).toMatchObject({ reason: "busy", retryAfterSeconds: 15 });
    expect(convert).not.toHaveBeenCalled();
  });
});

describe("converting", () => {
  test("the converted file, with what's left in the headers", async () => {
    const { deps, convert, finish } = makeDeps();
    const response = await handleApi(post("/api/convert/office-to-pdf?type=DOCX", DOCX), IP, deps);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get(HEADERS.ipLeft)).toBe("16");
    expect(response.headers.get(HEADERS.globalLeft)).toBe("250");
    expect(response.headers.get(HEADERS.resetsAt)).toBe(RESET);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(convert).toHaveBeenCalledWith(
      2,
      { kind: "office", type: "docx" },
      DOCX,
      expect.any(AbortSignal),
    );
    expect(finish).toHaveBeenCalledWith("lease:1", true, IP);
  });

  test("PDF to Word asks for the chosen format", async () => {
    const { deps, convert } = makeDeps();
    await handleApi(post("/api/convert/pdf-to-word?format=odt", PDF), IP, deps);
    expect((convert.mock.calls[0] as unknown[] | undefined)?.[1]).toEqual({
      kind: "word",
      format: "odt",
    });
  });

  test("a file the converter fails on still counts, with the detail", async () => {
    const { deps, finish } = makeDeps({
      convert: vi.fn(async () =>
        Response.json({ reason: "failed", detail: "password" }, { status: 422 }),
      ),
    });
    const response = await handleApi(post("/api/convert/pdf-to-word", PDF), IP, deps);
    expect(response.status).toBe(422);
    expect(await error(response)).toMatchObject({ reason: "failed", detail: "password" });
    expect(finish).toHaveBeenCalledWith("lease:1", true, IP);
    expect(response.headers.get(HEADERS.ipLeft)).toBe("16");
  });

  test("the conversion server's own failure is handed back, not counted", async () => {
    const { deps, finish } = makeDeps({
      convert: vi.fn(async () =>
        Response.json({ reason: "failed", detail: "server" }, { status: 500 }),
      ),
    });
    const response = await handleApi(post("/api/convert/office-to-pdf?type=docx", DOCX), IP, deps);
    // A bad gateway, not a problem with the file.
    expect(response.status).toBe(502);
    const body = await error(response);
    expect(body).toMatchObject({ reason: "failed", detail: "server" });
    expect(body.message).toBe(
      "The conversion server had a problem. This conversion wasn't counted.",
    );
    expect(finish).toHaveBeenCalledWith("lease:1", false, IP);
  });

  test("the converter's own time limit: timeout, counted", async () => {
    const { deps, finish } = makeDeps({
      convert: vi.fn(async () => Response.json({ reason: "timeout" }, { status: 504 })),
    });
    const response = await handleApi(post("/api/convert/pdf-to-word", PDF), IP, deps);
    expect(response.status).toBe(504);
    expect((await error(response)).reason).toBe("timeout");
    expect(finish).toHaveBeenCalledWith("lease:1", true, IP);
  });

  test("no answer in time: timeout, counted", async () => {
    const { deps, finish } = makeDeps({
      convert: vi.fn(() => new Promise<Response>(() => {})),
      answerTimeoutMs: 20,
    });
    const response = await handleApi(post("/api/convert/pdf-to-word", PDF), IP, deps);
    expect(response.status).toBe(504);
    expect((await error(response)).reason).toBe("timeout");
    expect(finish).toHaveBeenCalledWith("lease:1", true, IP);
  });

  test("a server that can't be reached: failed (server), handed back", async () => {
    const { deps, finish } = makeDeps({
      convert: vi.fn(async () => {
        throw new Error("container didn't start");
      }),
    });
    const response = await handleApi(post("/api/convert/pdf-to-word", PDF), IP, deps);
    expect(response.status).toBe(502);
    expect(await error(response)).toMatchObject({ reason: "failed", detail: "server" });
    expect(finish).toHaveBeenCalledWith("lease:1", false, IP);
    expect(response.headers.get(HEADERS.ipLeft)).toBe("17");
  });

  test("the browser going away aborts the conversion server's request; still counted", async () => {
    let seen: AbortSignal | undefined;
    const { deps, finish } = makeDeps({
      convert: vi.fn((_slot, _job, _file, signal: AbortSignal) => {
        seen = signal;
        // A fetch that never ends by itself, as a Durable Object's might not on abort.
        return new Promise<Response>(() => {});
      }),
      answerTimeoutMs: 60_000,
    });
    const browser = new AbortController();
    const request = new Request("https://pdfoctopus.app/api/convert/pdf-to-word", {
      method: "POST",
      body: PDF,
      signal: browser.signal,
    });
    const answered = handleApi(request, IP, deps);
    await vi.waitFor(() => expect(seen).toBeDefined());
    expect(seen?.aborted).toBe(false);
    browser.abort();
    const response = await answered;
    expect(seen?.aborted).toBe(true);
    expect(finish).toHaveBeenCalledWith("lease:1", true, IP);
    expect(response.status).toBe(499);
  });

  test("a server that was busy after all: busy, handed back", async () => {
    const { deps, finish } = makeDeps({
      convert: vi.fn(async () => Response.json({ reason: "busy" }, { status: 503 })),
    });
    const response = await handleApi(post("/api/convert/pdf-to-word", PDF), IP, deps);
    expect(response.status).toBe(503);
    expect((await error(response)).reason).toBe("busy");
    expect(response.headers.get("Retry-After")).toBe("15");
    expect(finish).toHaveBeenCalledWith("lease:1", false, IP);
  });

  test("an answer that isn't JSON: failed, counted", async () => {
    const { deps, finish } = makeDeps({
      convert: vi.fn(async () => new Response("oops", { status: 500 })),
    });
    const response = await handleApi(post("/api/convert/pdf-to-word", PDF), IP, deps);
    expect((await error(response)).reason).toBe("failed");
    expect(finish).toHaveBeenCalledWith("lease:1", true, IP);
  });

  test("anything unexpected is still a JSON answer", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps } = makeDeps();
    vi.mocked(deps.limits.reserve).mockRejectedValue(new Error("storage down"));
    const response = await handleApi(post("/api/convert/pdf-to-word", PDF), IP, deps);
    expect(response.status).toBe(500);
    expect(await error(response)).toMatchObject({ reason: "failed", detail: "server" });
    // Nothing about the request in the log.
    expect(JSON.stringify(quiet.mock.calls)).not.toContain(IP);
    quiet.mockRestore();
  });
});
