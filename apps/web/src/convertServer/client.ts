// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The web app's side of PDFoctopus's conversion server (services/convert): Office files to
 * PDF, and PDF to Word, which the browser can't do itself. Nothing here runs unless the user
 * has agreed, for that file, in the consent dialog (ConsentDialog.tsx); `status()` sends no
 * file and is only asked once the user has chosen a conversion. Both are sent without
 * cookies or other credentials (`credentials: "omit"`): only the file's bytes and its kind
 * (its extension, or the Word format) leave with it. Its name is never sent.
 */

import {
  type ErrorBody,
  type FailedDetail,
  HEADERS,
  isReason,
  LIMITS,
  leftToday,
  type Reason,
  ROUTES,
  type Status,
} from "@pdfoctopus/convert-api";

export type ServerJob = { kind: "office"; type: string } | { kind: "word"; format: "docx" | "odt" };

/** Why a conversion on the server didn't give a file: the API's reasons, or ours. */
export type ServerErrorCode = Reason | "offline" | "cancelled";

export class ServerConvertError extends Error {
  constructor(
    readonly code: ServerErrorCode,
    message: string,
    readonly detail?: FailedDetail,
  ) {
    super(message);
    this.name = "ServerConvertError";
  }
}

type Fetch = typeof fetch;

/** The limits and what's left today, for the consent dialog. Throws a ServerConvertError. */
export async function status(fetchFn: Fetch = fetch): Promise<Status> {
  let answer: Response;
  try {
    answer = await fetchFn(ROUTES.status, { cache: "no-store", credentials: "omit" });
  } catch {
    throw offline();
  }
  if (!answer.ok) throw new ServerConvertError("failed", serverDown());
  let body: Status;
  try {
    body = (await answer.json()) as Status;
  } catch {
    // Not the API's answer (a proxy's page, say).
    throw new ServerConvertError("failed", serverDown());
  }
  if (typeof body?.enabled !== "boolean") throw new ServerConvertError("failed", serverDown());
  return body;
}

/** What the server says is left after a conversion. */
export interface Converted {
  bytes: Uint8Array;
  /** Conversions left today for this person (the lower of theirs and everyone's). */
  left: number | null;
}

/**
 * Sends `file` to the server and returns the converted file. Throws a ServerConvertError
 * (code "cancelled" once `signal` aborts). Files over the limit are refused here, unsent.
 */
export async function convertOnServer(
  job: ServerJob,
  file: Uint8Array,
  signal?: AbortSignal,
  fetchFn: Fetch = fetch,
): Promise<Converted> {
  if (file.byteLength > LIMITS.maxFileBytes) {
    throw new ServerConvertError("too_large", tooLargeMessage());
  }
  if (signal?.aborted) throw cancelled();
  const url =
    job.kind === "office"
      ? `${ROUTES.officeToPdf}?type=${encodeURIComponent(job.type)}`
      : `${ROUTES.pdfToWord}?format=${job.format}`;
  let answer: Response;
  try {
    answer = await fetchFn(url, {
      method: "POST",
      body: file as BodyInit,
      headers: { "Content-Type": "application/octet-stream" },
      cache: "no-store",
      credentials: "omit",
      signal,
    });
  } catch {
    throw signal?.aborted ? cancelled() : offline();
  }
  if (answer.ok) {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await answer.arrayBuffer());
    } catch {
      throw signal?.aborted ? cancelled() : offline();
    }
    if (signal?.aborted) throw cancelled();
    return { bytes, left: leftFrom(answer.headers) };
  }
  let body: Partial<ErrorBody> = {};
  try {
    body = (await answer.json()) as Partial<ErrorBody>;
  } catch {
    if (signal?.aborted) throw cancelled();
    // Not the API's answer (a proxy's error page, say): said as "failed" below.
  }
  if (signal?.aborted) throw cancelled();
  const reason: Reason = isReason(body.reason) ? body.reason : "failed";
  throw new ServerConvertError(reason, refusalMessage(reason, body), body.detail);
}

function leftFrom(headers: Headers): number | null {
  const ip = headers.get(HEADERS.ipLeft);
  const global = headers.get(HEADERS.globalLeft);
  if (ip === null || global === null) return null;
  const ipLeft = Number(ip);
  const globalLeft = Number(global);
  if (!Number.isFinite(ipLeft) || !Number.isFinite(globalLeft)) return null;
  return leftToday({ ipLeft, globalLeft });
}

const cancelled = () => new ServerConvertError("cancelled", "The conversion was stopped.");

const offline = () =>
  new ServerConvertError(
    "offline",
    "PDFoctopus's conversion server couldn't be reached. Check your internet connection and try again.",
  );

const serverDown = () =>
  "PDFoctopus's conversion server isn't answering properly right now. Try again later.";

const tooLargeMessage = () =>
  `The conversion server takes files up to ${LIMITS.maxFileBytes / (1024 * 1024)} MB. Nothing was sent.`;

/** For tests: the locale and time zone to write times in (the browser's by default). */
export interface TimeOptions {
  locale?: string;
  timeZone?: string;
  now?: number;
}

/** The calendar date of `time` where the user is, as "2026-12-08". */
function localDate(time: number, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(time);
}

/**
 * When the daily limits reset, in the user's own time: "at 1:00 AM", "tomorrow at 1:00 AM",
 * or "on Tue, Dec 8 at 1:00 AM" (a day further away, or one before today, never happens but
 * is said plainly). "at midnight UTC" if the time can't be read.
 */
export function resetPhrase(resetsAt: string | undefined, options: TimeOptions = {}): string {
  const reset = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  if (Number.isNaN(reset)) return "at midnight UTC";
  const { locale, timeZone, now = Date.now() } = options;
  const time = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  }).format(reset);
  const day = localDate(reset, timeZone);
  if (day === localDate(now, timeZone)) return `at ${time}`;
  if (day === localDate(now + 24 * 60 * 60 * 1000, timeZone)) return `tomorrow at ${time}`;
  const date = new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(reset);
  return `on ${date} at ${time}`;
}

function seconds(n: number): string {
  return n === 1 ? "1 second" : `${n} seconds`;
}

const FAILED: Record<FailedDetail, string> = {
  password:
    "The file is protected with a password. Remove the password, then convert a copy without it.",
  corrupt: "The file couldn't be read: it may be damaged, or not what its name says.",
  no_pages: "The file has no pages to convert.",
  output_too_large: "The converted file would be too large.",
  unpacks_too_large:
    "The file unpacks to far more than a document of its size should, so it wasn't converted.",
  server: "Something went wrong on the conversion server. It wasn't counted: try again.",
};

/** What the user is told for each reason (the API's own messages are for API users). */
export function refusalMessage(
  reason: Reason,
  body: Partial<ErrorBody> = {},
  time: TimeOptions = {},
): string {
  switch (reason) {
    case "too_large":
      return tooLargeMessage();
    case "rate_minute":
      return `Up to ${LIMITS.perMinute} conversions a minute. Try again in ${seconds(body.retryAfterSeconds ?? LIMITS.minuteRetrySeconds)}.`;
    case "daily_ip":
      return `You've used today's ${LIMITS.dailyPerIp} conversions. They reset ${resetPhrase(body.resetsAt, time)}.`;
    case "daily_global":
      return `PDFoctopus's conversions for today are used up. They reset ${resetPhrase(body.resetsAt, time)}.`;
    case "busy":
      return `The conversion servers are busy. Try again in ${seconds(body.retryAfterSeconds ?? LIMITS.busyRetrySeconds)}.`;
    case "disabled":
      return "Conversions on PDFoctopus's server are switched off right now. Nothing was sent.";
    case "timeout":
      return `The conversion took longer than ${LIMITS.timeoutSeconds} seconds and was stopped. A smaller file, or fewer pages, may work.`;
    case "unsupported":
      return "The conversion server can't convert this kind of file.";
    case "failed":
      return body.detail && body.detail in FAILED
        ? FAILED[body.detail]
        : "The file couldn't be converted.";
  }
}
