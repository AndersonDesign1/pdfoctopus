// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The conversion API, `/api/convert/*`, with everything from the Workers runtime passed in
 * (`Deps`), so it can be tested with plain objects. index.ts wires it to the real bindings.
 *
 * A conversion request goes through these steps, and stops at the first that refuses it:
 *  1. The kill switch (`CONVERSIONS_ENABLED`): "disabled".
 *  2. The route and what's asked for: "unsupported". A browser request from another site is
 *     refused too, so other pages can't spend PDFoctopus's conversions.
 *  3. The size, from `Content-Length` and while reading: "too_large".
 *  4. Whether the bytes look like that kind of file: "unsupported".
 *  5. 3 a minute per address (the Rate Limiting binding, approximate): "rate_minute".
 *  6. The daily counts and a free conversion server (the `ConvertLimits` Durable Object):
 *     "daily_ip", "daily_global", "busy". Only from here on is the conversion counted.
 *  7. The conversion server: the file, or "timeout", "failed" (with a detail) or
 *     "unsupported". If the server couldn't be reached, or failed itself (`detail: "server"`,
 *     502), the conversion is handed back. If the browser goes away (Cancel), the request to
 *     the conversion server is aborted, and the conversion stays counted: it had started.
 *
 * Nothing about the file is logged: not its name (which is never sent), nor its contents.
 */

import {
  type ErrorBody,
  type FailedDetail,
  HEADERS,
  isReason,
  LIMITS,
  nextReset,
  type Reason,
  ROUTES,
  type Status,
} from "@pdfoctopus/convert-api";
import type { Counts, Reservation } from "./limits";
import {
  checkDeclaredLength,
  type Job,
  jobFor,
  looksRight,
  type Problem,
  readBody,
  tooLarge,
} from "./validate";

export interface Limits {
  status(ip: string): Promise<Counts>;
  /**
   * The key the per-minute limiter counts `ip` under: keyed with the day's secret salt
   * (limits.ts, `LimitBook.rateKey`), so it can't be matched to an address.
   */
  rateKey(ip: string): Promise<string>;
  reserve(ip: string): Promise<Reservation>;
  finish(lease: string, counted: boolean, ip: string): Promise<Counts>;
}

export interface Deps {
  /** `CONVERSIONS_ENABLED === "true"`, and every binding is there. */
  enabled: boolean;
  now(): number;
  /** The Rate Limiting binding: true if this key may go ahead. */
  rateLimit(key: string): Promise<boolean>;
  limits: Limits;
  /**
   * Sends the file to conversion server `slot` and returns its answer: the converted file
   * (200), or a JSON `{ reason, detail? }`. Throws if the server can't be reached.
   */
  convert(slot: number, job: Job, file: Uint8Array, signal: AbortSignal): Promise<Response>;
  /** How long to wait for a conversion server's answer (it stops itself after 60 seconds). */
  answerTimeoutMs?: number;
}

const STATUS_CODES: Record<Reason, number> = {
  too_large: 413,
  rate_minute: 429,
  daily_ip: 429,
  daily_global: 429,
  busy: 503,
  disabled: 503,
  timeout: 504,
  failed: 422,
  unsupported: 415,
};

const NO_STORE = { "Cache-Control": "no-store" };

function json(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...NO_STORE, ...headers },
  });
}

/** An error answer: JSON with a machine-readable reason, and `Retry-After` where it helps. */
export function refuse(
  reason: Reason,
  message: string,
  extra: Omit<ErrorBody, "reason" | "message"> = {},
  status = STATUS_CODES[reason],
): Response {
  const headers: Record<string, string> = {};
  if (extra.retryAfterSeconds !== undefined) {
    headers["Retry-After"] = String(extra.retryAfterSeconds);
  } else if (extra.resetsAt !== undefined) {
    headers["Retry-After"] = new Date(extra.resetsAt).toUTCString();
  }
  return json({ reason, message, ...extra } satisfies ErrorBody, status, headers);
}

function problem(p: Problem): Response {
  return p.reason === "too_large"
    ? refuse("too_large", p.message, { maxFileBytes: LIMITS.maxFileBytes })
    : refuse("unsupported", p.message);
}

function disabled(): Response {
  return refuse("disabled", "Converting files on the server is turned off for now.");
}

function countHeaders(counts: Counts): Record<string, string> {
  return {
    [HEADERS.ipLeft]: String(counts.ipLeft),
    [HEADERS.globalLeft]: String(counts.globalLeft),
    [HEADERS.resetsAt]: counts.resetsAt,
  };
}

/**
 * Whether a browser sent this from another origin (requests without `Origin` aren't): the
 * scheme and port must match too, so `http://pdfoctopus.app` is another origin.
 */
export function crossSite(request: Request): boolean {
  const origin = request.headers.get("Origin");
  if (origin === null) return false;
  try {
    return new URL(origin).origin !== new URL(request.url).origin;
  } catch {
    return true;
  }
}

async function status(ip: string, deps: Deps): Promise<Response> {
  const base = {
    maxFileBytes: LIMITS.maxFileBytes,
    perMinute: LIMITS.perMinute,
    dailyPerIp: LIMITS.dailyPerIp,
    dailyGlobal: LIMITS.dailyGlobal,
    timeoutSeconds: LIMITS.timeoutSeconds,
  };
  if (!deps.enabled) {
    const off: Status = {
      enabled: false,
      ...base,
      ipLeft: null,
      globalLeft: null,
      resetsAt: nextReset(deps.now()).toISOString(),
    };
    return json(off, 200);
  }
  const counts = await deps.limits.status(ip);
  const on: Status = { enabled: true, ...base, ...counts };
  return json(on, 200);
}

/** What the conversion server's error answer says, safely read. */
async function serverError(response: Response): Promise<{ reason: Reason; detail?: FailedDetail }> {
  try {
    const body = (await response.json()) as { reason?: unknown; detail?: unknown };
    const reason = isReason(body.reason) ? body.reason : "failed";
    const detail = typeof body.detail === "string" ? (body.detail as FailedDetail) : undefined;
    return detail ? { reason, detail } : { reason };
  } catch {
    return { reason: "failed" };
  }
}

const FAILED_MESSAGES: Record<FailedDetail, string> = {
  password: "The file is protected with a password, so it can't be converted.",
  corrupt: "The file couldn't be read. It may be damaged.",
  no_pages: "The file has no pages to convert.",
  output_too_large: "The converted file would be too large.",
  unpacks_too_large: "The file unpacks to far more than its size suggests.",
  server: "The conversion server had a problem. This conversion wasn't counted.",
};

async function convert(request: Request, ip: string, deps: Deps): Promise<Response> {
  if (!deps.enabled) return disabled();
  if (crossSite(request)) {
    return refuse(
      "unsupported",
      "Conversions can only be asked for from PDFoctopus itself.",
      {},
      403,
    );
  }
  const job = jobFor(new URL(request.url));
  if ("reason" in job) return problem(job);
  const declared = checkDeclaredLength(request.headers);
  if (declared) return problem(declared);
  const file = await readBody(request.body);
  if (!file) return problem(tooLarge());
  if (file.byteLength === 0 || !looksRight(job, file)) {
    return refuse(
      "unsupported",
      job.kind === "word" ? "That isn't a PDF." : "That isn't a Word, Excel or PowerPoint file.",
    );
  }
  if (!(await deps.rateLimit(await deps.limits.rateKey(ip)))) {
    return refuse("rate_minute", `Up to ${LIMITS.perMinute} conversions a minute.`, {
      retryAfterSeconds: LIMITS.minuteRetrySeconds,
    });
  }
  const reservation = await deps.limits.reserve(ip);
  if (!reservation.ok) {
    const headers = countHeaders(reservation);
    const response =
      reservation.reason === "busy"
        ? refuse("busy", "Every conversion server is busy.", {
            retryAfterSeconds: reservation.retryAfterSeconds ?? LIMITS.busyRetrySeconds,
          })
        : reservation.reason === "daily_ip"
          ? refuse("daily_ip", `Up to ${LIMITS.dailyPerIp} conversions a day.`, {
              resetsAt: reservation.resetsAt,
            })
          : refuse(
              "daily_global",
              `PDFoctopus's ${LIMITS.dailyGlobal} conversions for today are used up.`,
              {
                resetsAt: reservation.resetsAt,
              },
            );
    for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
    return response;
  }

  // Counted from here on, unless the conversion server never ran it.
  const { lease, slot } = reservation;
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let leave = () => {};
  // Not only the signal: a Durable Object's fetch may not stop when it's aborted, so the
  // wait itself ends too, when time is up or the browser has gone away.
  const stopped = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => {
        abort.abort();
        reject(new Error("timeout"));
      },
      deps.answerTimeoutMs ?? (LIMITS.timeoutSeconds + 15) * 1000,
    );
    // The browser went away (Cancel, a closed tab): the request to the conversion server is
    // aborted too. (`request.signal` fires on a disconnect with the `enable_request_signal`
    // compatibility flag, wrangler.jsonc.) Still counted: the conversion had started.
    leave = () => {
      abort.abort();
      reject(new Error("gone"));
    };
  });
  if (request.signal.aborted) leave();
  else request.signal.addEventListener("abort", leave, { once: true });
  let answer: Response;
  try {
    answer = await Promise.race([deps.convert(slot, job, file, abort.signal), stopped]);
  } catch {
    clearTimeout(timer);
    request.signal.removeEventListener("abort", leave);
    if (request.signal.aborted) {
      // Nobody is waiting for this answer.
      const counts = await deps.limits.finish(lease, true, ip);
      return withCounts(refuse("failed", "The conversion was stopped.", {}, 499), counts);
    }
    if (abort.signal.aborted) {
      const counts = await deps.limits.finish(lease, true, ip);
      return withCounts(
        refuse("timeout", `The conversion took longer than ${LIMITS.timeoutSeconds} seconds.`),
        counts,
      );
    }
    const counts = await deps.limits.finish(lease, false, ip);
    return withCounts(refuse("failed", FAILED_MESSAGES.server, { detail: "server" }, 502), counts);
  }
  clearTimeout(timer);
  request.signal.removeEventListener("abort", leave);
  if (answer.ok) {
    const counts = await deps.limits.finish(lease, true, ip);
    return new Response(answer.body, {
      status: 200,
      headers: {
        "Content-Type": answer.headers.get("Content-Type") ?? "application/octet-stream",
        ...NO_STORE,
        ...countHeaders(counts),
      },
    });
  }
  const { reason, detail } = await serverError(answer);
  // The server was busy after all (it converts one file at a time): never ran it.
  if (reason === "busy") {
    const counts = await deps.limits.finish(lease, false, ip);
    return withCounts(
      refuse("busy", "Every conversion server is busy.", {
        retryAfterSeconds: LIMITS.busyRetrySeconds,
      }),
      counts,
    );
  }
  // The server's own failure (LibreOffice or the Word converter didn't start, an internal
  // error) isn't the user's: handed back, as the message says. Anything else is about the
  // file (damaged, protected, too slow), and counts.
  const counted = !(reason === "failed" && detail === "server");
  const counts = await deps.limits.finish(lease, counted, ip);
  const message =
    reason === "timeout"
      ? `The conversion took longer than ${LIMITS.timeoutSeconds} seconds.`
      : reason === "unsupported"
        ? "The converter can't read this kind of file."
        : reason === "too_large"
          ? tooLarge().message
          : detail
            ? (FAILED_MESSAGES[detail] ?? "The file couldn't be converted.")
            : "The file couldn't be converted.";
  const extra = detail ? { detail } : {};
  // The server's own failure is a bad gateway, not a problem with the file (422).
  return withCounts(refuse(reason, message, extra, counted ? undefined : 502), counts);
}

function withCounts(response: Response, counts: Counts): Response {
  for (const [name, value] of Object.entries(countHeaders(counts))) {
    response.headers.set(name, value);
  }
  return response;
}

/** Answers a request under `/api/`. Never throws: anything unexpected is a JSON "failed". */
export async function handleApi(request: Request, ip: string, deps: Deps): Promise<Response> {
  try {
    return await route(request, ip, deps);
  } catch {
    // Logged without details: they could include something about the request.
    console.error("convert API: unexpected error");
    return refuse(
      "failed",
      "Something went wrong on the conversion server.",
      { detail: "server" },
      500,
    );
  }
}

async function route(request: Request, ip: string, deps: Deps): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === ROUTES.status) {
    if (request.method !== "GET") return refuse("unsupported", "Use GET.", {}, 405);
    return status(ip, deps);
  }
  if (pathname === ROUTES.officeToPdf || pathname === ROUTES.pdfToWord) {
    if (request.method !== "POST") return refuse("unsupported", "Use POST.", {}, 405);
    return convert(request, ip, deps);
  }
  return refuse("unsupported", "There's no such API.", {}, 404);
}
