// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * What the web app and the conversion server's Worker (services/convert/worker) agree on: the
 * routes, the limits, the reasons a conversion is refused or fails, and the headers that carry
 * how many conversions are left. One place, so the numbers the user is told are the numbers
 * the server enforces.
 */

/** The limits, as agreed with the owner (PHASES.md, Phase 4, "Conversion server"). */
export const LIMITS = {
  /** The biggest file accepted, checked in the browser before uploading and in the Worker. */
  maxFileBytes: 25 * 1024 * 1024,
  /** Conversions per IP address per minute (approximate: counted per Cloudflare location). */
  perMinute: 3,
  /** Conversions per IP address per day (UTC). */
  dailyPerIp: 20,
  /** Conversions for everyone together per day (UTC). */
  dailyGlobal: 300,
  /** How long one conversion may run before it's stopped. */
  timeoutSeconds: 60,
  /** Conversion servers (containers), each converting one file at a time. */
  servers: 3,
  /** What a "busy" answer suggests waiting. */
  busyRetrySeconds: 15,
  /** What a "3 a minute" refusal suggests waiting (the limiter doesn't say exactly). */
  minuteRetrySeconds: 60,
} as const;

/** "Only N left today" is said once this many or fewer are left. */
export const LOW_LEFT = 3;

export const ROUTES = {
  status: "/api/convert/status",
  officeToPdf: "/api/convert/office-to-pdf",
  pdfToWord: "/api/convert/pdf-to-word",
} as const;

/** Every reason the API gives for not returning a converted file. */
export const REASONS = [
  "too_large",
  "rate_minute",
  "daily_ip",
  "daily_global",
  "busy",
  "disabled",
  "timeout",
  "failed",
  "unsupported",
] as const;

export type Reason = (typeof REASONS)[number];

export function isReason(value: unknown): value is Reason {
  return typeof value === "string" && (REASONS as readonly string[]).includes(value);
}

/**
 * More about a `failed` answer: the file is protected with a password, couldn't be read, has
 * no pages, would unpack or convert to too much, or the conversion server had a problem of
 * its own (couldn't be reached, or failed itself: either way not counted).
 */
export type FailedDetail =
  | "password"
  | "corrupt"
  | "no_pages"
  | "output_too_large"
  | "unpacks_too_large"
  | "server";

/** The body of every error answer. */
export interface ErrorBody {
  reason: Reason;
  /** A plain message, for anyone reading the API directly. The web app writes its own. */
  message: string;
  /** For `rate_minute` and `busy`: how long to wait. Also sent as `Retry-After`. */
  retryAfterSeconds?: number;
  /** For `daily_ip` and `daily_global`: when the daily limits reset (ISO time, UTC). */
  resetsAt?: string;
  /** For `too_large`: the limit, in bytes. */
  maxFileBytes?: number;
  detail?: FailedDetail;
}

/** `GET /api/convert/status`: everything the consent dialog shows, without uploading. */
export interface Status {
  /** False when the owner has turned conversions off (`CONVERSIONS_ENABLED`). */
  enabled: boolean;
  maxFileBytes: number;
  perMinute: number;
  dailyPerIp: number;
  dailyGlobal: number;
  timeoutSeconds: number;
  /** Conversions this IP address has left today; null when conversions are off. */
  ipLeft: number | null;
  /** Conversions everyone together has left today; null when conversions are off. */
  globalLeft: number | null;
  /** When the daily limits reset: the next midnight, UTC (ISO time). */
  resetsAt: string;
}

/** Headers on a converted file's answer: what's left after this conversion. */
export const HEADERS = {
  ipLeft: "X-Conversions-Left",
  globalLeft: "X-Conversions-Left-Global",
  resetsAt: "X-Conversions-Reset",
} as const;

/**
 * Office files the server converts to PDF, by extension: the same list the desktop app
 * converts (apps/web/src/office/convert.ts, OFFICE_EXTENSIONS) and the conversion server
 * accepts (services/convert/server/src/office.rs, OFFICE_TYPES). A test in
 * apps/web/src/office/convert.test.ts keeps all three equal.
 */
export const OFFICE_TYPES: readonly string[] = [
  "doc",
  "docx",
  "docm",
  "rtf",
  "odt",
  "xls",
  "xlsx",
  "xlsm",
  "xlsb",
  "ods",
  "ppt",
  "pptx",
  "pptm",
  "pps",
  "ppsx",
  "odp",
];

export type WordFormat = "docx" | "odt";

export function isOfficeType(ext: string): boolean {
  return OFFICE_TYPES.includes(ext);
}

/** The next midnight, UTC, after `now`: when the daily counts start again. */
export function nextReset(now: number): Date {
  const date = new Date(now);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1));
}

/** The UTC day `now` falls on, as "2026-12-07": what the daily counts are kept under. */
export function dayOf(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** Conversions left today for one person: whichever of their own and everyone's is lower. */
export function leftToday(status: Pick<Status, "ipLeft" | "globalLeft">): number | null {
  if (status.ipLeft === null || status.globalLeft === null) return null;
  return Math.max(0, Math.min(status.ipLeft, status.globalLeft));
}
