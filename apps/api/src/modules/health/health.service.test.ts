import { ServiceUnavailableException } from "@nestjs/common";
import type { DatabaseClient } from "@propfirm/database";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { HealthService } from "./health.service.js";

/** One row answers both the liveness probe and the owner-generation read (design 3). */
const generationRow = (phase: string, generation: number) => ({
  healthy: 1,
  phase,
  generation,
  version: "7",
});

function harness(input?: {
  database?: unknown;
  redis?: unknown;
  phase?: string;
  generation?: number;
}) {
  const database = {
    query: !Object.hasOwn(input ?? {}, "database")
      ? vi.fn().mockResolvedValue({
          rows: [generationRow(input?.phase ?? "LIVE", input?.generation ?? 1)],
          rowCount: 1,
        })
      : vi.fn().mockRejectedValue(input?.database),
  } as unknown as DatabaseClient;
  const redis = {
    ping: !Object.hasOwn(input ?? {}, "redis")
      ? vi.fn().mockResolvedValue("PONG")
      : vi.fn().mockRejectedValue(input?.redis),
  };
  return new HealthService({ readinessDatabase: database, redis } as unknown as RuntimeClients, 25);
}

describe("HealthService", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  it("reports liveness without touching dependencies", () => {
    expect(harness().live()).toEqual({ status: "alive" });
  });

  it("reports readiness only when PostgreSQL and Redis respond", async () => {
    await expect(harness().ready()).resolves.toEqual({ status: "ready" });
  });

  it.each([
    ["PREPARING", { phase: "PREPARING", generation: 0 }],
    ["FROZEN", { phase: "FROZEN", generation: 0 }],
    ["an unrecognised phase", { phase: "STALE", generation: 1 }],
  ] as const)("is not ready while the owner generation is %s", async (_name, state) => {
    await expect(harness(state).ready()).rejects.toMatchObject({
      response: { code: "SERVICE_NOT_READY", message: "Service is not ready" },
      status: 503,
    });
  });

  it.each([
    ["PostgreSQL", { database: new Error("connect ECONNREFUSED 10.0.0.4:5432") }],
    ["Redis", { redis: new Error("getaddrinfo ENOTFOUND redis.internal") }],
  ] as const)("returns a sanitized 503 when %s is unavailable", async (_name, failure) => {
    try {
      await harness(failure).ready();
      expect.fail("Readiness must fail closed");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      const exception = error as ServiceUnavailableException;
      expect(exception.getStatus()).toBe(503);
      expect(JSON.stringify(exception.getResponse())).toBe(
        JSON.stringify({ code: "SERVICE_NOT_READY", message: "Service is not ready" }),
      );
      expect(JSON.stringify(exception.getResponse())).not.toMatch(
        /10\.0\.0\.4|5432|redis\.internal|ECONNREFUSED|ENOTFOUND/,
      );
    }
  });
  it.each([
    ["Error", new Error("private dependency details")],
    ["string", "private dependency details"],
    ["null", null],
    ["undefined", undefined],
    [
      "object",
      {
        toString: () => {
          throw new Error("Must not stringify rejection");
        },
      },
    ],
  ])("sanitizes a %s rejection and clears the dependency timer", async (_name, rejection) => {
    vi.useFakeTimers();
    const toString =
      typeof rejection === "object" && rejection !== null && !(rejection instanceof Error)
        ? vi.spyOn(rejection, "toString")
        : undefined;
    const error = await harness({ database: rejection })
      .ready()
      .catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    const exception = error as ServiceUnavailableException;
    expect(exception.getStatus()).toBe(503);
    expect(exception.getResponse()).toEqual({
      code: "SERVICE_NOT_READY",
      message: "Service is not ready",
    });
    expect(vi.getTimerCount()).toBe(0);
    if (toString !== undefined) expect(toString).not.toHaveBeenCalled();
  });

  it("times out a pending dependency and handles its eventual settlement", async () => {
    vi.useFakeTimers();
    let resolveDependency!: () => void;
    const operation = new Promise<void>((resolve) => {
      resolveDependency = resolve;
    });
    const service = new HealthService(
      { connect: () => operation } as unknown as RuntimeClients,
      25,
    );
    const readiness = service.ready();
    const assertion = expect(readiness).rejects.toMatchObject({
      response: { code: "SERVICE_NOT_READY", message: "Service is not ready" },
      status: 503,
    });
    await vi.advanceTimersByTimeAsync(25);
    await assertion;
    resolveDependency();
    await operation;
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("R-06C: sends at most one readiness PING while an earlier one is unanswered", async () => {
    vi.useFakeTimers();
    let answer!: (reply: string) => void;
    const ping = vi
      .fn()
      .mockReturnValueOnce(
        new Promise<string>((resolve) => {
          answer = resolve;
        }),
      )
      .mockResolvedValue("PONG");
    const database = {
      query: vi.fn().mockResolvedValue({ rows: [generationRow("LIVE", 1)], rowCount: 1 }),
    } as unknown as DatabaseClient;
    const service = new HealthService(
      { readinessDatabase: database, redis: { ping } } as unknown as RuntimeClients,
      25,
    );
    const notReady = { response: { code: "SERVICE_NOT_READY" }, status: 503 };

    // A frozen Redis never answers the first PING; the probe times out.
    const first = service.ready().catch((failure: unknown) => failure);
    await vi.advanceTimersByTimeAsync(25);
    expect(await first).toMatchObject(notReady);
    // Later probes fail at once instead of stacking another PING on the frozen connection.
    await expect(service.ready()).rejects.toMatchObject(notReady);
    await expect(service.ready()).rejects.toMatchObject(notReady);
    expect(ping).toHaveBeenCalledTimes(1);

    // Once the PING is answered, the next probe sends a new one and the service is ready.
    answer("PONG");
    await vi.advanceTimersByTimeAsync(0);
    await expect(service.ready()).resolves.toEqual({ status: "ready" });
    expect(ping).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("R-06C: lets the next probe PING again after a readiness PING fails", async () => {
    const ping = vi
      .fn()
      .mockRejectedValueOnce(new Error("socket closed"))
      .mockResolvedValue("PONG");
    const database = {
      query: vi.fn().mockResolvedValue({ rows: [generationRow("LIVE", 1)], rowCount: 1 }),
    } as unknown as DatabaseClient;
    const service = new HealthService(
      { readinessDatabase: database, redis: { ping } } as unknown as RuntimeClients,
      25,
    );

    await expect(service.ready()).rejects.toMatchObject({ status: 503 });
    await expect(service.ready()).resolves.toEqual({ status: "ready" });
    expect(ping).toHaveBeenCalledTimes(2);
  });
});
