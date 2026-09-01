import { describe, expect, it } from "vitest";
import type { RedisClientType } from "redis";
import {
  assertRateLimit,
  rateLimitFingerprint,
  RedisSecurityCoordinator,
} from "./redis-security.js";

function redisWithEval(
  evalImplementation: (script: string, options: unknown) => Promise<unknown>,
): RedisClientType {
  return { eval: evalImplementation } as unknown as RedisClientType;
}

describe("Redis security coordination", () => {
  it("uses one atomic script result for new, existing, and TTL-repaired counters", async () => {
    const calls: { script: string; options: unknown }[] = [];
    const results: unknown[] = [
      [1, 60],
      [2, 59],
      [4, 60],
    ];
    const coordinator = new RedisSecurityCoordinator(
      redisWithEval((script, options) => {
        calls.push({ script, options });
        return Promise.resolve(results.shift());
      }),
    );

    await expect(coordinator.increment("rate:key", 60)).resolves.toEqual({
      count: 1,
      ttlSeconds: 60,
    });
    await expect(coordinator.increment("rate:key", 60)).resolves.toEqual({
      count: 2,
      ttlSeconds: 59,
    });
    await expect(coordinator.increment("rate:missing-ttl", 60)).resolves.toEqual({
      count: 4,
      ttlSeconds: 60,
    });
    expect(calls).toHaveLength(3);
    expect(calls[0]?.script).toContain("SET', KEYS[1], 1, 'EX'");
    expect(calls[0]?.script).toContain("TTL");
    expect(calls[0]?.script).toContain("EXPIRE");
  });

  it("cannot fall back to split INCR/EXPIRE calls after an atomic failure", async () => {
    const redis = redisWithEval(() => Promise.reject(new Error("redis unavailable")));
    await expect(
      new RedisSecurityCoordinator(redis).increment("rate:key", 60),
    ).rejects.toMatchObject({ code: "SECURITY_COORDINATION_UNAVAILABLE" });
    expect("incr" in redis).toBe(false);
    expect("expire" in redis).toBe(false);
  });

  it("separates identities behind one IP without exposing PII or secrets", () => {
    const first = rateLimitFingerprint("login", "203.0.113.5", "first@example.test");
    const second = rateLimitFingerprint("login", "203.0.113.5", "second@example.test");
    const repeated = rateLimitFingerprint("login", "203.0.113.5", " FIRST@example.test ");

    expect(first).toHaveLength(64);
    expect(first).not.toContain("first@example.test");
    expect(first).not.toBe(second);
    expect(first).toBe(repeated);
  });

  it("rate-limits the same abusive target and fails closed on Redis outage", async () => {
    let count = 0;
    const coordinator = {
      putOnce: () => Promise.resolve(),
      consume: () => Promise.resolve(null),
      increment: () => Promise.resolve({ count: ++count, ttlSeconds: 60 }),
    };
    await expect(assertRateLimit(coordinator, "admin:login", "fingerprint", 1, 60)).resolves.toBe(
      undefined,
    );
    await expect(
      assertRateLimit(coordinator, "admin:login", "fingerprint", 1, 60),
    ).rejects.toMatchObject({ code: "RATE_LIMITED" });

    const unavailable = new RedisSecurityCoordinator(
      redisWithEval(() => Promise.reject(new Error("redis unavailable"))),
    );
    await expect(
      assertRateLimit(unavailable, "admin:login", "fingerprint", 1, 60),
    ).rejects.toMatchObject({ code: "SECURITY_COORDINATION_UNAVAILABLE" });
  });
});
