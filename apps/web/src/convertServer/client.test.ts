// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Status } from "@pdfoctopus/convert-api";
import { LIMITS, REASONS } from "@pdfoctopus/convert-api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import type { ConsentState } from "./ConsentDialog";
import { ConsentDialog, statusLine } from "./ConsentDialog";
import { convertOnServer, refusalMessage, resetPhrase, ServerConvertError, status } from "./client";

const PDF = new TextEncoder().encode("%PDF-1.7 test");
const DOCX = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0]);
const OFFICE = { kind: "office", type: "docx" } as const;

function fakeFetch(answer: Response | Error) {
  return vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => {
    if (answer instanceof Error) {
      throw answer;
    }
    return answer;
  });
}

describe("converting on the server", () => {
  test("sends only the bytes, to the job's route, and returns the file and what's left", async () => {
    const fetchFn = fakeFetch(
      new Response(new Uint8Array([0x50, 0x4b, 3, 4]), {
        headers: { "X-Conversions-Left": "7", "X-Conversions-Left-Global": "250" },
      }),
    );
    const result = await convertOnServer(OFFICE, DOCX, undefined, fetchFn);
    expect(Array.from(result.bytes)).toEqual([0x50, 0x4b, 3, 4]);
    expect(result.left).toBe(7);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe("/api/convert/office-to-pdf?type=docx");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(DOCX);
    expect(init?.headers).toEqual({ "Content-Type": "application/octet-stream" });
    // No cookies or other credentials go with the file.
    expect(init?.credentials).toBe("omit");
  });

  test("the Office type is escaped in the URL", async () => {
    const fetchFn = fakeFetch(new Response(PDF));
    await convertOnServer({ kind: "office", type: "x&y" }, PDF, undefined, fetchFn);
    expect(fetchFn.mock.calls[0]?.[0]).toBe("/api/convert/office-to-pdf?type=x%26y");
  });

  test("a file over the limit is refused without sending it", async () => {
    const fetchFn = fakeFetch(new Response(PDF));
    const big = new Uint8Array(LIMITS.maxFileBytes + 1);
    await expect(convertOnServer(OFFICE, big, undefined, fetchFn)).rejects.toMatchObject({
      code: "too_large",
      message: expect.stringMatching(/Nothing was sent/),
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  test("stopped before or during the upload: cancelled", async () => {
    const before = new AbortController();
    before.abort();
    const fetchFn = fakeFetch(new Response(PDF));
    await expect(convertOnServer(OFFICE, DOCX, before.signal, fetchFn)).rejects.toMatchObject({
      code: "cancelled",
    });
    expect(fetchFn).not.toHaveBeenCalled();

    const during = new AbortController();
    const aborting = vi.fn(async () => {
      during.abort();
      throw new DOMException("aborted", "AbortError");
    });
    await expect(convertOnServer(OFFICE, DOCX, during.signal, aborting)).rejects.toMatchObject({
      code: "cancelled",
    });
  });

  test("stopped while the error answer is read: cancelled, not failed", async () => {
    const stop = new AbortController();
    const answer = new Response("{}", { status: 422 });
    vi.spyOn(answer, "json").mockImplementation(async () => {
      stop.abort();
      throw new DOMException("aborted", "AbortError");
    });
    await expect(
      convertOnServer(OFFICE, DOCX, stop.signal, fakeFetch(answer)),
    ).rejects.toMatchObject({ code: "cancelled" });
  });

  test("no connection: offline", async () => {
    const fetchFn = fakeFetch(new TypeError("Failed to fetch"));
    await expect(convertOnServer(OFFICE, DOCX, undefined, fetchFn)).rejects.toMatchObject({
      code: "offline",
    });
  });

  test("the server's reason and detail become the error", async () => {
    const fetchFn = fakeFetch(
      Response.json({ reason: "failed", detail: "password", message: "x" }, { status: 422 }),
    );
    const error = await convertOnServer(
      { kind: "office", type: "docx" },
      PDF,
      undefined,
      fetchFn,
    ).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ServerConvertError);
    expect(error).toMatchObject({ code: "failed", detail: "password" });
    expect((error as Error).message).toMatch(/password/);
  });

  test("an answer that isn't the API's is a plain failure", async () => {
    const fetchFn = fakeFetch(new Response("<html>Bad gateway</html>", { status: 502 }));
    await expect(convertOnServer(OFFICE, DOCX, undefined, fetchFn)).rejects.toMatchObject({
      code: "failed",
      message: "The file couldn't be converted.",
    });
  });

  test("every reason has its own message", () => {
    const messages = REASONS.map((reason) => refusalMessage(reason));
    expect(new Set(messages).size).toBe(REASONS.length);
    const berlin = {
      locale: "en-US",
      timeZone: "Europe/Berlin",
      now: Date.parse("2026-12-07T15:00:00Z"),
    };
    expect(refusalMessage("daily_ip", { resetsAt: "2026-12-08T00:00:00Z" }, berlin)).toBe(
      "You've used today's 20 conversions. They reset tomorrow at 1:00 AM.",
    );
    expect(refusalMessage("daily_global", { resetsAt: "2026-12-08T00:00:00Z" }, berlin)).toMatch(
      /used up\. They reset tomorrow at 1:00 AM\.$/,
    );
    expect(refusalMessage("rate_minute", { retryAfterSeconds: 42 })).toMatch(/in 42 seconds\.$/);
    expect(refusalMessage("rate_minute")).toMatch(/in 60 seconds\.$/);
    expect(refusalMessage("busy", { retryAfterSeconds: 15 })).toMatch(/in 15 seconds\.$/);
  });
});

describe("when the limits reset, in the user's own time", () => {
  const RESET = "2026-12-08T00:00:00.000Z";
  const en = (timeZone: string, now: string) => ({
    locale: "en-US",
    timeZone,
    now: Date.parse(now),
  });

  test("ahead of UTC, the reset is tomorrow morning", () => {
    expect(resetPhrase(RESET, en("Europe/Berlin", "2026-12-07T15:00:00Z"))).toBe(
      "tomorrow at 1:00 AM",
    );
    expect(resetPhrase(RESET, en("Asia/Kolkata", "2026-12-07T15:00:00Z"))).toBe(
      "tomorrow at 5:30 AM",
    );
  });

  test("behind UTC, the reset is this evening", () => {
    expect(resetPhrase(RESET, en("America/Los_Angeles", "2026-12-07T15:00:00Z"))).toBe(
      "at 4:00 PM",
    );
  });

  test("in UTC, midnight tomorrow; further away, the date", () => {
    expect(resetPhrase(RESET, en("UTC", "2026-12-07T15:00:00Z"))).toBe("tomorrow at 12:00 AM");
    expect(resetPhrase(RESET, en("UTC", "2026-12-05T15:00:00Z"))).toBe("on Tue, Dec 8 at 12:00 AM");
  });

  test("other locales write the time their way", () => {
    expect(
      resetPhrase(RESET, {
        locale: "de-DE",
        timeZone: "Europe/Berlin",
        now: Date.parse("2026-12-07T15:00:00Z"),
      }),
    ).toBe("tomorrow at 1:00");
  });

  test("an unreadable time falls back to UTC midnight", () => {
    expect(resetPhrase(undefined)).toBe("at midnight UTC");
    expect(resetPhrase("soon")).toBe("at midnight UTC");
  });

  test("the consent dialog says it with what's left, and when none are left", () => {
    const time = en("Europe/Berlin", "2026-12-07T15:00:00Z");
    const ready = { kind: "ready", status: statusOf({ ipLeft: 17 }) } as const;
    expect(statusLine(ready, 17, time)).toBe(
      '17 of 20 left today, resets tomorrow at 1:00 AM. Files up to 25 MB. Nothing is sent until you press "Send and convert".',
    );
    expect(statusLine(ready, 0, time)).toBe(
      "No conversions are left today; the limit resets tomorrow at 1:00 AM. Nothing was sent.",
    );
  });
});

describe("the status", () => {
  test("is read from the server", async () => {
    const body = statusOf({});
    const fetchFn = fakeFetch(Response.json(body));
    expect(await status(fetchFn)).toEqual(body);
    expect(fetchFn.mock.calls[0]?.[0]).toBe("/api/convert/status");
  });

  test("is asked for without cookies", async () => {
    const fetchFn = fakeFetch(Response.json(statusOf({})));
    await status(fetchFn);
    expect(fetchFn.mock.calls[0]?.[1]).toMatchObject({ credentials: "omit" });
  });

  test("a broken answer or no connection is an error", async () => {
    await expect(status(fakeFetch(new Response("nope", { status: 500 })))).rejects.toMatchObject({
      code: "failed",
    });
    // A 200 that isn't the API's (a captive portal's page, say): the same error, not a crash.
    const page = status(fakeFetch(new Response("<html>Welcome</html>", { status: 200 })));
    await expect(page).rejects.toBeInstanceOf(ServerConvertError);
    await expect(page).rejects.toMatchObject({
      code: "failed",
      message: expect.stringMatching(/isn't answering properly/),
    });
    await expect(status(fakeFetch(new TypeError("offline")))).rejects.toMatchObject({
      code: "offline",
    });
  });
});

function statusOf(overrides: Partial<Status>): Status {
  return {
    enabled: true,
    maxFileBytes: LIMITS.maxFileBytes,
    perMinute: LIMITS.perMinute,
    dailyPerIp: LIMITS.dailyPerIp,
    dailyGlobal: LIMITS.dailyGlobal,
    timeoutSeconds: LIMITS.timeoutSeconds,
    ipLeft: 18,
    globalLeft: 290,
    resetsAt: "2026-12-08T00:00:00.000Z",
    ...overrides,
  };
}

describe("the consent dialog", () => {
  const render = (initial: ConsentState) =>
    renderToStaticMarkup(
      createElement(ConsentDialog, {
        request: { what: "Budget.xlsx (an Excel workbook)", result: "a PDF" },
        onAccept() {},
        onCancel() {},
        loadStatus: () => new Promise<Status>(() => {}),
        initial,
      }),
    );

  test("says what is sent and what happens to it, and offers to send", () => {
    const html = render({ kind: "ready", status: statusOf({}) });
    expect(html).toContain("Budget.xlsx (an Excel workbook)");
    expect(html).toContain("not its name");
    expect(html).toContain("deleted from the server");
    expect(html).toContain("no internet access");
    expect(html).toContain("18 of 20 left today, resets ");
    expect(html).toContain("Send and convert");
    expect(html).toContain("Cancel");
  });

  test("says when only a few are left", () => {
    expect(render({ kind: "ready", status: statusOf({ ipLeft: 2 }) })).toContain(
      "Only 2 of 20 left today",
    );
  });

  test("says when it's everyone's conversions that are running out", () => {
    const time = {
      locale: "en-US",
      timeZone: "Europe/Berlin",
      now: Date.parse("2026-12-07T15:00:00Z"),
    };
    const line = (ipLeft: number, globalLeft: number) =>
      statusLine(
        { kind: "ready", status: statusOf({ ipLeft, globalLeft }) },
        Math.min(ipLeft, globalLeft),
        time,
      );
    expect(line(18, 2)).toBe(
      'Only 2 conversions left today for everyone, resets tomorrow at 1:00 AM. Files up to 25 MB. Nothing is sent until you press "Send and convert".',
    );
    expect(line(18, 1)).toMatch(/^Only 1 conversion left today for everyone,/);
    expect(line(18, 10)).toMatch(/^10 conversions left today for everyone,/);
    // The same number for both: it's this person's own limit that's said.
    expect(line(2, 2)).toMatch(/^Only 2 of 20 left today,/);
    expect(line(18, 0)).toBe(
      "PDFoctopus's conversions for today are used up; they reset tomorrow at 1:00 AM. Nothing was sent.",
    );
    expect(render({ kind: "ready", status: statusOf({ globalLeft: 2 }) })).toContain(
      "Only 2 conversions left today for everyone",
    );
  });

  test("can't send while checking, when switched off, when none are left, or on an error", () => {
    for (const state of [
      { kind: "loading" },
      { kind: "ready", status: statusOf({ enabled: false, ipLeft: null, globalLeft: null }) },
      { kind: "ready", status: statusOf({ ipLeft: 0 }) },
      { kind: "error", message: "No connection." },
    ] as ConsentState[]) {
      const html = render(state);
      expect(html).not.toContain("Send and convert");
      expect(html).toContain("Cancel");
    }
    expect(render({ kind: "ready", status: statusOf({ enabled: false }) })).toContain(
      "switched off",
    );
  });
});
