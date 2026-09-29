import { ServiceUnavailableException } from "@nestjs/common";
import type { DatabaseClient } from "@propfirm/database";
import { describe, expect, it, vi } from "vitest";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { HealthService } from "./health.service.js";

function harness(input?: { database?: Error; redis?: Error }) {
  const database = {
    query:
      input?.database === undefined
        ? vi.fn().mockResolvedValue({ rows: [{ healthy: 1 }], rowCount: 1 })
        : vi.fn().mockRejectedValue(input.database),
  } as unknown as DatabaseClient;
  const redis = {
    ping:
      input?.redis === undefined
        ? vi.fn().mockResolvedValue("PONG")
        : vi.fn().mockRejectedValue(input.redis),
  };
  return new HealthService({ database, redis } as unknown as RuntimeClients, 25);
}

describe("HealthService", () => {
  it("reports liveness without touching dependencies", () => {
    expect(harness().live()).toEqual({ status: "alive" });
  });

  it("reports readiness only when PostgreSQL and Redis respond", async () => {
    await expect(harness().ready()).resolves.toEqual({ status: "ready" });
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
});
