// SPDX-License-Identifier: AGPL-3.0-or-later

import { LIMITS } from "@pdfoctopus/convert-api";
import { describe, expect, test } from "vitest";
import type { LimitOptions, Store } from "./limits";
import { ALARM_DELAY_MS, hashIp, LEASE_MS, LimitBook, rateKeyFor, scheduleReset } from "./limits";

/** The Durable Object's storage, in memory. */
class MemoryStore implements Store {
  readonly data = new Map<string, unknown>();
  async get<T>(key: string) {
    return this.data.get(key) as T | undefined;
  }
  async put<T>(key: string, value: T) {
    this.data.set(key, structuredClone(value));
  }
  async delete(keys: string[]) {
    let n = 0;
    for (const key of keys) {
      if (this.data.delete(key)) {
        n++;
      }
    }
    return n;
  }
  async list<T>({ prefix }: { prefix: string }) {
    const out = new Map<string, T>();
    for (const [key, value] of [...this.data].sort(([a], [b]) => a.localeCompare(b))) {
      if (key.startsWith(prefix)) {
        out.set(key, value as T);
      }
    }
    return out;
  }
}

const SMALL: LimitOptions = { dailyPerIp: 3, dailyGlobal: 5, servers: 2, busyRetrySeconds: 15 };

function setup(limits: LimitOptions = SMALL, start = "2026-12-07T10:00:00Z") {
  const store = new MemoryStore();
  const clock = { now: Date.parse(start) };
  let salts = 0;
  const book = new LimitBook(
    store,
    () => clock.now,
    limits,
    () => `salt-${++salts}`,
  );
  return { store, clock, book };
}

describe("daily counts", () => {
  test("a fresh address has every conversion left, and the reset is the next UTC midnight", async () => {
    const { book } = setup();
    expect(await book.status("203.0.113.1")).toEqual({
      ipLeft: 3,
      globalLeft: 5,
      resetsAt: "2026-12-08T00:00:00.000Z",
    });
  });

  test("each conversion counts for the address and for everyone", async () => {
    const { book } = setup();
    const r = await book.reserve("203.0.113.1");
    expect(r).toMatchObject({ ok: true, slot: 0, ipLeft: 2, globalLeft: 4 });
    if (!r.ok) {
      throw new Error();
    }
    expect(await book.finish(r.lease, true, "203.0.113.1")).toMatchObject({
      ipLeft: 2,
      globalLeft: 4,
    });
    expect(await book.status("198.51.100.7")).toMatchObject({ ipLeft: 3, globalLeft: 4 });
  });

  test("an address that has used its conversions is refused with daily_ip and the reset", async () => {
    const { book } = setup();
    for (let i = 0; i < 3; i++) {
      const r = await book.reserve("203.0.113.1");
      if (!r.ok) {
        throw new Error("refused too soon");
      }
      await book.finish(r.lease, true, "203.0.113.1");
    }
    expect(await book.reserve("203.0.113.1")).toEqual({
      ok: false,
      reason: "daily_ip",
      ipLeft: 0,
      globalLeft: 2,
      resetsAt: "2026-12-08T00:00:00.000Z",
    });
    // Refusals aren't counted: everyone still has 2.
    expect(await book.status("198.51.100.7")).toMatchObject({ ipLeft: 3, globalLeft: 2 });
  });

  test("when everyone's conversions are used up, every address gets daily_global", async () => {
    const { book } = setup({ ...SMALL, dailyGlobal: 2 });
    for (const ip of ["192.0.2.1", "192.0.2.2"]) {
      const r = await book.reserve(ip);
      if (!r.ok) {
        throw new Error();
      }
      await book.finish(r.lease, true, ip);
    }
    expect(await book.reserve("192.0.2.3")).toMatchObject({
      ok: false,
      reason: "daily_global",
      ipLeft: 3,
      globalLeft: 0,
      resetsAt: "2026-12-08T00:00:00.000Z",
    });
  });

  test("a conversion the server never ran is handed back", async () => {
    const { book } = setup();
    const r = await book.reserve("203.0.113.1");
    if (!r.ok) {
      throw new Error();
    }
    expect(await book.finish(r.lease, false, "203.0.113.1")).toMatchObject({
      ipLeft: 3,
      globalLeft: 5,
    });
    // Finishing twice changes nothing.
    expect(await book.finish(r.lease, false, "203.0.113.1")).toMatchObject({ ipLeft: 3 });
  });

  test("everything starts again at midnight UTC, and yesterday's keys and salt are deleted", async () => {
    const { book, clock, store } = setup();
    for (let i = 0; i < 3; i++) {
      const r = await book.reserve("203.0.113.1");
      if (!r.ok) {
        throw new Error();
      }
      await book.finish(r.lease, true, "203.0.113.1");
    }
    expect(await book.reserve("203.0.113.1")).toMatchObject({ ok: false, reason: "daily_ip" });
    const yesterday = [...store.data.keys()];
    expect(yesterday.some((k) => k.startsWith("ip:2026-12-07:"))).toBe(true);
    expect(yesterday).toContain("salt:2026-12-07");

    clock.now = Date.parse("2026-12-07T23:59:59Z");
    expect(await book.status("203.0.113.1")).toMatchObject({ ipLeft: 0 });
    clock.now = Date.parse("2026-12-08T00:00:00Z");
    expect(await book.status("203.0.113.1")).toEqual({
      ipLeft: 3,
      globalLeft: 5,
      resetsAt: "2026-12-09T00:00:00.000Z",
    });
    const keys = [...store.data.keys()];
    expect(keys.filter((k) => k.includes("2026-12-07"))).toEqual([]);
    expect(keys).toContain("salt:2026-12-08");
    expect(store.data.get("salt:2026-12-08")).toBe("salt-2");
  });

  test("the alarm's rollover alone deletes yesterday's counts", async () => {
    const { book, clock, store } = setup();
    const r = await book.reserve("203.0.113.1");
    if (!r.ok) {
      throw new Error();
    }
    await book.finish(r.lease, true, "203.0.113.1");
    clock.now = Date.parse("2026-12-08T00:01:00Z");
    await book.rollover();
    expect([...store.data.keys()].filter((k) => k.includes("2026-12-07"))).toEqual([]);
  });

  test("a conversion counted yesterday isn't handed back to today", async () => {
    const { book, clock } = setup();
    const r = await book.reserve("203.0.113.1");
    if (!r.ok) {
      throw new Error();
    }
    clock.now = Date.parse("2026-12-08T00:00:05Z");
    expect(await book.finish(r.lease, false, "203.0.113.1")).toMatchObject({
      ipLeft: 3,
      globalLeft: 5,
    });
  });
});

describe("no address is stored", () => {
  test("only salted hashes of addresses are kept", async () => {
    const { book, store } = setup();
    const r = await book.reserve("203.0.113.1");
    if (!r.ok) {
      throw new Error();
    }
    const everything = JSON.stringify([...store.data]);
    expect(everything).not.toContain("203.0.113.1");
    const hash = await hashIp("salt-1", "203.0.113.1");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(store.data.has(`ip:2026-12-07:${hash}`)).toBe(true);
  });

  test("the same address hashes differently with another day's salt", async () => {
    expect(await hashIp("a", "203.0.113.1")).toBe(await hashIp("a", "203.0.113.1"));
    expect(await hashIp("a", "203.0.113.1")).not.toBe(await hashIp("b", "203.0.113.1"));
    expect(await hashIp("a", "203.0.113.1")).not.toBe(await hashIp("a", "203.0.113.2"));
  });

  test("the per-minute key is made with the day's secret salt, and isn't the stored hash", async () => {
    const { book, store, clock } = setup();
    const key = await book.rateKey("203.0.113.1");
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).toBe(await rateKeyFor("salt-1", "203.0.113.1"));
    // Only the salt is stored for it, never the address or the key.
    expect(JSON.stringify([...store.data])).not.toContain("203.0.113.1");
    expect(JSON.stringify([...store.data])).not.toContain(key);
    // The same all day, so the limiter counts the address under one key.
    expect(await book.rateKey("203.0.113.1")).toBe(key);
    expect(await book.rateKey("203.0.113.2")).not.toBe(key);
    expect(key).not.toBe(await hashIp("salt-1", "203.0.113.1"));
    // A new day, a new salt: yesterday's key can't be made again.
    clock.now = Date.parse("2026-12-08T00:00:01Z");
    expect(await book.rateKey("203.0.113.1")).toBe(await rateKeyFor("salt-2", "203.0.113.1"));
    expect(store.data.has("salt:2026-12-07")).toBe(false);
  });

  test("a real salt is 32 random bytes", async () => {
    const { newSalt } = await import("./limits");
    expect(newSalt()).toMatch(/^[0-9a-f]{64}$/);
    expect(newSalt()).not.toBe(newSalt());
  });
});

describe("conversion servers", () => {
  test("one conversion per server; when all are busy, busy with a wait", async () => {
    const { book } = setup();
    const a = await book.reserve("192.0.2.1");
    const b = await book.reserve("192.0.2.2");
    expect(a).toMatchObject({ ok: true, slot: 0 });
    expect(b).toMatchObject({ ok: true, slot: 1 });
    expect(await book.reserve("192.0.2.3")).toMatchObject({
      ok: false,
      reason: "busy",
      retryAfterSeconds: 15,
      ipLeft: 3,
      globalLeft: 3,
    });
    // Busy refusals aren't counted.
    expect(await book.status("192.0.2.3")).toMatchObject({ ipLeft: 3, globalLeft: 3 });
    if (!a.ok) {
      throw new Error();
    }
    await book.finish(a.lease, true, "192.0.2.1");
    expect(await book.reserve("192.0.2.3")).toMatchObject({ ok: true, slot: 0 });
  });

  test("a slot that was never finished is free again once its lease runs out", async () => {
    const { book, clock } = setup({ ...SMALL, servers: 1 });
    expect(await book.reserve("192.0.2.1")).toMatchObject({ ok: true });
    expect(await book.reserve("192.0.2.2")).toMatchObject({ ok: false, reason: "busy" });
    clock.now += LEASE_MS;
    expect(await book.reserve("192.0.2.2")).toMatchObject({ ok: true, slot: 0 });
  });

  test("the lease covers the conversion's 60 seconds and the upload", () => {
    expect(LEASE_MS).toBeGreaterThanOrEqual(LIMITS.timeoutSeconds * 1000 + 30_000);
  });
});

describe("the midnight alarm", () => {
  function alarms(initial: number | null) {
    const state = { alarm: initial, sets: 0 };
    return {
      state,
      store: {
        async getAlarm() {
          return state.alarm;
        },
        async setAlarm(time: number) {
          state.alarm = time;
          state.sets++;
        },
      },
    };
  }
  const at = (iso: string) => Date.parse(iso);

  test("is set for just after the next midnight when there's none", async () => {
    const { state, store } = alarms(null);
    await scheduleReset(store, at("2026-12-07T10:00:00Z"));
    expect(state.alarm).toBe(at("2026-12-08T00:00:00Z") + ALARM_DELAY_MS);
  });

  test("yesterday's alarm, still waiting just after midnight, is moved to tonight", async () => {
    // Set yesterday for 00:01 today; a conversion at 00:00:30 makes today's counts.
    const { state, store } = alarms(at("2026-12-08T00:01:00Z"));
    await scheduleReset(store, at("2026-12-08T00:00:30Z"));
    expect(state.alarm).toBe(at("2026-12-09T00:01:00Z"));
  });

  test("an alarm already after the next midnight is left alone", async () => {
    const { state, store } = alarms(at("2026-12-08T00:01:00Z"));
    await scheduleReset(store, at("2026-12-07T23:59:00Z"));
    expect(state.sets).toBe(0);
  });

  test("the alarm knows whether there is anything left to delete", async () => {
    const { book, clock } = setup();
    expect(await book.hasDayData()).toBe(false);
    await book.status("203.0.113.1");
    // Even a status check stores the day's salt.
    expect(await book.hasDayData()).toBe(true);
    clock.now = Date.parse("2026-12-08T00:01:00Z");
    await book.rollover();
    expect(await book.hasDayData()).toBe(false);
  });
});
