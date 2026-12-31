// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The PDFoctopus Worker (wrangler.jsonc at the repository root). It serves only `/api/*`
 * (`run_worker_first`); every other path is the web app's static files, served by Cloudflare
 * without running this code, exactly as before.
 *
 * - `ConvertContainer`: the conversion servers (services/convert/server, a Rust server with
 *   LibreOffice), one container per Durable Object. Three of them, `convert-0` to
 *   `convert-2`, each converting one file at a time. No internet access from inside, so a
 *   document can't fetch anything; they're reached only through this Worker.
 * - `ConvertLimits`: one Durable Object (`global`) holding the daily counts and which
 *   conversion servers are busy (limits.ts).
 * - The API itself is handler.ts.
 */

import { DurableObject } from "cloudflare:workers";
import { Container } from "@cloudflare/containers";
import { LIMITS } from "@pdfoctopus/convert-api";
import type { Deps } from "./handler";
import { handleApi } from "./handler";
import type { Counts, Reservation } from "./limits";
import { LimitBook, scheduleReset } from "./limits";

export interface Env {
  ASSETS: Fetcher;
  /** Set to "true" in the Cloudflare dashboard to turn conversions on (the kill switch). */
  CONVERSIONS_ENABLED?: string;
  // Optional: Workers Builds previews of other branches have none of these, and then
  // conversions are simply off.
  CONVERTER?: DurableObjectNamespace<ConvertContainer>;
  LIMITS?: DurableObjectNamespace<ConvertLimits>;
  CONVERT_RATE?: RateLimit;
}

/** A conversion server. Its settings are in wrangler.jsonc (`containers`). */
export class ConvertContainer extends Container<Env> {
  /** The server's port (services/convert/server). */
  defaultPort = 8080;
  /** Stopped after two minutes without a request, so an idle server costs nothing. */
  sleepAfter = "2m";
  /** No internet from inside: a document can't fetch links, pictures or anything else. */
  enableInternet = false;
}

/** The daily counts and the conversion slots (limits.ts), for every location at once. */
export class ConvertLimits extends DurableObject<Env> {
  private readonly book = new LimitBook(this.ctx.storage);

  // Each of these can store today's salt or counts, so each makes sure an alarm after the
  // next midnight will delete them, even if nobody converts then (limits.ts, scheduleReset).
  async status(ip: string): Promise<Counts> {
    const counts = await this.book.status(ip);
    await scheduleReset(this.ctx.storage, Date.now());
    return counts;
  }

  async rateKey(ip: string): Promise<string> {
    const key = await this.book.rateKey(ip);
    await scheduleReset(this.ctx.storage, Date.now());
    return key;
  }

  async reserve(ip: string): Promise<Reservation> {
    const reservation = await this.book.reserve(ip);
    await scheduleReset(this.ctx.storage, Date.now());
    return reservation;
  }

  async finish(lease: string, counted: boolean, ip: string): Promise<Counts> {
    return this.book.finish(lease, counted, ip);
  }

  async alarm(): Promise<void> {
    await this.book.rollover();
    // Today's counts (made just after midnight, before this alarm) get an alarm of their own.
    if (await this.book.hasDayData()) {
      await scheduleReset(this.ctx.storage, Date.now());
    }
  }
}

function deps(env: Env): Deps {
  const { CONVERTER, LIMITS: BOOK, CONVERT_RATE } = env;
  const enabled = env.CONVERSIONS_ENABLED === "true" && !!CONVERTER && !!BOOK && !!CONVERT_RATE;
  const book = () => {
    if (!BOOK) {
      throw new Error("no LIMITS binding");
    }
    return BOOK.getByName("global");
  };
  return {
    enabled,
    now: Date.now,
    async rateLimit(key) {
      if (!CONVERT_RATE) {
        return false;
      }
      return (await CONVERT_RATE.limit({ key })).success;
    },
    limits: {
      status: (ip) => book().status(ip) as Promise<Counts>,
      rateKey: (ip) => book().rateKey(ip) as Promise<string>,
      reserve: (ip) => book().reserve(ip) as Promise<Reservation>,
      finish: (lease, counted, ip) => book().finish(lease, counted, ip) as Promise<Counts>,
    },
    convert(slot, job, file, signal) {
      if (!CONVERTER) {
        throw new Error("no CONVERTER binding");
      }
      const path = `/office-to-pdf?type=${encodeURIComponent(job.type)}`;
      return CONVERTER.getByName(`convert-${slot}`).fetch(
        new Request(`http://convert${path}`, {
          method: "POST",
          body: file,
          headers: { "Content-Type": "application/octet-stream" },
          signal,
        }),
      );
    },
    answerTimeoutMs: (LIMITS.timeoutSeconds + 15) * 1000,
  };
}

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    // Only /api/* runs this Worker (`run_worker_first`); anything else is a static file.
    if (!pathname.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }
    // Only used to count (hashed); never logged or stored as it is.
    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    return handleApi(request, ip, deps(env));
  },
} satisfies ExportedHandler<Env>;
