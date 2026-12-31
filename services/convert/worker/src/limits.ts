// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The exact daily counts and the conversion slots, kept by one Durable Object
 * (`ConvertLimits` in index.ts) so every Cloudflare location sees the same numbers. Written
 * against a small `Store` so it can be tested without the Workers runtime.
 *
 * - Per IP address, per UTC day, at most `dailyPerIp`; everyone together at most
 *   `dailyGlobal`. Both start again at 00:00 UTC.
 * - No IP address is stored: each is kept as a SHA-256 hash with a random salt made for that
 *   day. The salt is deleted with the day's counts, so yesterday's hashes can't be matched to
 *   an address afterwards (not even by trying every IPv4 address). The key the per-minute
 *   limiter counts under (`rateKey`) is made with the same secret salt, so it can't be
 *   matched to an address either; the salt itself never leaves this object.
 * - At most `servers` conversions run at once, one per conversion server. A conversion holds
 *   a slot (a lease) from `reserve` to `finish`; a lease the Worker never finished (it was
 *   ended mid-request) runs out after `LEASE_MS`.
 * - A conversion is counted when its slot is reserved, and handed back by `finish(…, false)`
 *   when the conversion server never ran it. One refused here (a daily limit, busy) is not
 *   counted.
 */

import { dayOf, LIMITS, nextReset } from "@pdfoctopus/convert-api";

/** What the Durable Object's storage offers (a subset of `DurableObjectStorage`). */
export interface Store {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(keys: string[]): Promise<number>;
  list<T>(options: { prefix: string }): Promise<Map<string, T>>;
}

export interface LimitOptions {
  dailyPerIp: number;
  dailyGlobal: number;
  servers: number;
  busyRetrySeconds: number;
}

export const DEFAULT_LIMITS: LimitOptions = {
  dailyPerIp: LIMITS.dailyPerIp,
  dailyGlobal: LIMITS.dailyGlobal,
  servers: LIMITS.servers,
  busyRetrySeconds: LIMITS.busyRetrySeconds,
};

/** How long a slot is held without `finish`: the conversion's own limit, plus the upload. */
export const LEASE_MS = (LIMITS.timeoutSeconds + 45) * 1000;

export interface Counts {
  ipLeft: number;
  globalLeft: number;
  /** ISO time of the next reset. */
  resetsAt: string;
}

export type Reservation =
  | ({ ok: true; lease: string; slot: number } & Counts)
  | ({
      ok: false;
      reason: "daily_ip" | "daily_global" | "busy";
      retryAfterSeconds?: number;
    } & Counts);

interface Lease {
  slot: number;
  expires: number;
  day: string;
  ip: string;
}

const DAY_KEY = "day";
const saltKey = (day: string) => `salt:${day}`;
const ipKey = (day: string, hash: string) => `ip:${day}:${hash}`;
const globalKey = (day: string) => `global:${day}`;
const LEASE_PREFIX = "lease:";

function hex(bytes: ArrayBuffer | Uint8Array): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A day's random salt, 32 bytes as hex. */
export function newSalt(): string {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}

/** The address as it's kept: SHA-256 of the day's salt and the address, as hex. */
export async function hashIp(salt: string, ip: string): Promise<string> {
  const data = new TextEncoder().encode(`${salt}\n${ip}`);
  return hex(await crypto.subtle.digest("SHA-256", data));
}

/**
 * The key the per-minute limiter counts the address under: like `hashIp`, but labelled, so
 * it's never the same as the hash the daily counts are kept under.
 */
export async function rateKeyFor(salt: string, ip: string): Promise<string> {
  return hashIp(salt, `rate\n${ip}`);
}

/** The alarm goes off this long after midnight, so it never runs before the day has changed. */
export const ALARM_DELAY_MS = 60_000;

/** The part of `DurableObjectStorage` that sets the midnight alarm. */
export interface AlarmStore {
  getAlarm(): Promise<number | null>;
  setAlarm(time: number): Promise<void>;
}

/**
 * Makes sure an alarm will go off after the next midnight (UTC), so today's counts and salt
 * are always deleted. An alarm already set for an earlier time (yesterday's, still waiting to
 * go off just after midnight) is moved: by now `rollover` has deleted what it was for.
 */
export async function scheduleReset(alarms: AlarmStore, now: number): Promise<void> {
  const reset = nextReset(now).getTime();
  const current = await alarms.getAlarm();
  if (current !== null && current > reset) {
    return;
  }
  await alarms.setAlarm(reset + ALARM_DELAY_MS);
}

export class LimitBook {
  constructor(
    private readonly store: Store,
    private readonly now: () => number = Date.now,
    private readonly limits: LimitOptions = DEFAULT_LIMITS,
    private readonly salt: () => string = newSalt,
  ) {}

  /**
   * Starts a new day when the date has changed: yesterday's counts and salt are deleted.
   * Called before every count is read, and by the Durable Object's alarm at midnight.
   */
  async rollover(): Promise<string> {
    const today = dayOf(this.now());
    if ((await this.store.get<string>(DAY_KEY)) === today) {
      return today;
    }
    const stale: string[] = [];
    for (const prefix of ["ip:", "global:", "salt:"]) {
      for (const key of (await this.store.list({ prefix })).keys()) {
        if (!key.startsWith(`${prefix}${today}`)) {
          stale.push(key);
        }
      }
    }
    // `delete` takes at most 128 keys at a time.
    for (let i = 0; i < stale.length; i += 128) {
      await this.store.delete(stale.slice(i, i + 128));
    }
    await this.store.put(DAY_KEY, today);
    return today;
  }

  /** Whether any day's counts or salt are stored (which an alarm must then delete). */
  async hasDayData(): Promise<boolean> {
    for (const prefix of ["ip:", "global:", "salt:"]) {
      if ((await this.store.list({ prefix })).size) {
        return true;
      }
    }
    return false;
  }

  private async daySalt(day: string): Promise<string> {
    let salt = await this.store.get<string>(saltKey(day));
    if (!salt) {
      salt = this.salt();
      await this.store.put(saltKey(day), salt);
    }
    return salt;
  }

  private async ipHash(day: string, ip: string): Promise<string> {
    return hashIp(await this.daySalt(day), ip);
  }

  /** The key the per-minute limiter counts `ip` under today (`rateKeyFor`). */
  async rateKey(ip: string): Promise<string> {
    const day = await this.rollover();
    return rateKeyFor(await this.daySalt(day), ip);
  }

  private async counts(day: string, hash: string) {
    const ip = (await this.store.get<number>(ipKey(day, hash))) ?? 0;
    const global = (await this.store.get<number>(globalKey(day))) ?? 0;
    return { ip, global };
  }

  private left(used: { ip: number; global: number }): Counts {
    return {
      ipLeft: Math.max(0, this.limits.dailyPerIp - used.ip),
      globalLeft: Math.max(0, this.limits.dailyGlobal - used.global),
      resetsAt: nextReset(this.now()).toISOString(),
    };
  }

  /** What `ip` has left today, and everyone. Changes nothing but the day. */
  async status(ip: string): Promise<Counts> {
    const day = await this.rollover();
    return this.left(await this.counts(day, await this.ipHash(day, ip)));
  }

  /** The slots held now, without the ones that ran out (which are deleted). */
  private async leases(): Promise<Map<string, Lease>> {
    const all = await this.store.list<Lease>({ prefix: LEASE_PREFIX });
    const expired = [...all].filter(([, lease]) => lease.expires <= this.now()).map(([k]) => k);
    if (expired.length) {
      await this.store.delete(expired);
    }
    for (const key of expired) {
      all.delete(key);
    }
    return all;
  }

  /**
   * Counts a conversion for `ip` and holds a free slot for it, or says why not: the address
   * or everyone has none left today, or every conversion server is busy.
   */
  async reserve(ip: string): Promise<Reservation> {
    const day = await this.rollover();
    const hash = await this.ipHash(day, ip);
    const used = await this.counts(day, hash);
    if (used.ip >= this.limits.dailyPerIp) {
      return { ok: false, reason: "daily_ip", ...this.left(used) };
    }
    if (used.global >= this.limits.dailyGlobal) {
      return { ok: false, reason: "daily_global", ...this.left(used) };
    }
    const held = new Set([...(await this.leases()).values()].map((lease) => lease.slot));
    let slot = -1;
    for (let s = 0; s < this.limits.servers; s++) {
      if (!held.has(s)) {
        slot = s;
        break;
      }
    }
    if (slot < 0) {
      return {
        ok: false,
        reason: "busy",
        retryAfterSeconds: this.limits.busyRetrySeconds,
        ...this.left(used),
      };
    }
    const after = { ip: used.ip + 1, global: used.global + 1 };
    await this.store.put(ipKey(day, hash), after.ip);
    await this.store.put(globalKey(day), after.global);
    const lease = `${LEASE_PREFIX}${hex(crypto.getRandomValues(new Uint8Array(16)))}`;
    await this.store.put<Lease>(lease, { slot, expires: this.now() + LEASE_MS, day, ip: hash });
    return { ok: true, lease, slot, ...this.left(after) };
  }

  /**
   * Frees the slot. `counted` false: the conversion server never ran this conversion (it
   * couldn't be reached), so it's handed back. Returns what the address has left now.
   */
  async finish(lease: string, counted: boolean, ip: string): Promise<Counts> {
    const held = await this.store.get<Lease>(lease);
    if (held) {
      await this.store.delete([lease]);
      // Handed back only on the day it was counted: after midnight there's nothing to undo.
      if (!counted && held.day === dayOf(this.now())) {
        const used = await this.counts(held.day, held.ip);
        await this.store.put(ipKey(held.day, held.ip), Math.max(0, used.ip - 1));
        await this.store.put(globalKey(held.day), Math.max(0, used.global - 1));
      }
    }
    return this.status(ip);
  }
}
