import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkWorkerHealth,
  createWorkerHealthRoute,
  postgresHeartbeatAgeReader,
} from "./health.js";

describe("checkWorkerHealth (R-05)", () => {
  const maxHeartbeatAgeSeconds = 60;

  it("is healthy while the database answers and the heartbeat is fresh", async () => {
    const result = await checkWorkerHealth({
      readHeartbeatAgeSeconds: () => Promise.resolve(14.26),
      maxHeartbeatAgeSeconds,
    });
    expect(result).toEqual({
      httpStatus: 200,
      body: {
        status: "ok",
        heartbeat: { name: "WORKER_PROCESS", ageSeconds: 14.3, maxAgeSeconds: 60 },
        database: "up",
      },
    });
  });

  it("is unhealthy (503, HEARTBEAT_STALE) once the heartbeat is older than the limit", async () => {
    const result = await checkWorkerHealth({
      readHeartbeatAgeSeconds: () => Promise.resolve(61),
      maxHeartbeatAgeSeconds,
    });
    expect(result.httpStatus).toBe(503);
    expect(result.body).toMatchObject({
      status: "unhealthy",
      reason: "HEARTBEAT_STALE",
      database: "up",
      heartbeat: { ageSeconds: 61 },
    });
  });

  it("treats the limit itself as still healthy", async () => {
    const result = await checkWorkerHealth({
      readHeartbeatAgeSeconds: () => Promise.resolve(60),
      maxHeartbeatAgeSeconds,
    });
    expect(result.httpStatus).toBe(200);
  });

  it("is unhealthy (HEARTBEAT_MISSING) before any heartbeat row exists", async () => {
    const result = await checkWorkerHealth({
      readHeartbeatAgeSeconds: () => Promise.resolve(null),
      maxHeartbeatAgeSeconds,
    });
    expect(result.httpStatus).toBe(503);
    expect(result.body).toMatchObject({ reason: "HEARTBEAT_MISSING", database: "up" });
  });

  it("is unhealthy (DATABASE_UNAVAILABLE) when the database cannot be read, without leaking the error", async () => {
    const result = await checkWorkerHealth({
      readHeartbeatAgeSeconds: () =>
        Promise.reject(new Error("connect ECONNREFUSED postgres://u:secret@db:5432/x")),
      maxHeartbeatAgeSeconds,
    });
    expect(result.httpStatus).toBe(503);
    expect(result.body).toMatchObject({ reason: "DATABASE_UNAVAILABLE", database: "down" });
    expect(JSON.stringify(result.body)).not.toContain("secret");
  });
});

describe("checkWorkerHealth owner generation (Phase 9)", () => {
  const fresh = { readHeartbeatAgeSeconds: () => Promise.resolve(5), maxHeartbeatAgeSeconds: 60 };

  it("reports a LIVE generation without changing the healthy verdict", async () => {
    const result = await checkWorkerHealth({ ...fresh, readAuthorityState: () => "LIVE" });
    expect(result.httpStatus).toBe(200);
    expect(result.body).toMatchObject({ status: "ok", authority: "LIVE" });
  });

  it.each(["MISMATCH", "UNKNOWN"] as const)(
    "is unhealthy (AUTHORITY_GENERATION_MISMATCH) while the watchdog reports %s",
    async (authority) => {
      const result = await checkWorkerHealth({ ...fresh, readAuthorityState: () => authority });
      expect(result.httpStatus).toBe(503);
      expect(result.body).toMatchObject({
        status: "unhealthy",
        reason: "AUTHORITY_GENERATION_MISMATCH",
        authority,
        database: "up",
      });
    },
  );

  it("keeps the heartbeat reason when the heartbeat is also stale", async () => {
    const result = await checkWorkerHealth({
      readHeartbeatAgeSeconds: () => Promise.resolve(300),
      maxHeartbeatAgeSeconds: 60,
      readAuthorityState: () => "MISMATCH",
    });
    expect(result.httpStatus).toBe(503);
    expect(result.body).toMatchObject({ reason: "HEARTBEAT_STALE", authority: "MISMATCH" });
  });
});

describe("postgresHeartbeatAgeReader", () => {
  it("reads WORKER_PROCESS with the database clock and returns null for no row", async () => {
    const queries: { text: string; parameters: readonly unknown[] }[] = [];
    const reader = postgresHeartbeatAgeReader({
      query: ((text: string, parameters: readonly unknown[]) => {
        queries.push({ text, parameters });
        return Promise.resolve({ rows: [] });
      }) as never,
    });
    await expect(reader()).resolves.toBeNull();
    expect(queries[0]?.text).toContain("prop_venturas_risk_now()");
    expect(queries[0]?.parameters).toEqual(["WORKER_PROCESS"]);
  });
});

describe("/health route", () => {
  let server: Server | undefined;
  afterEach(async () => {
    await new Promise<void>((resolve) => {
      if (server === undefined) return resolve();
      server.close(() => resolve());
      server.closeAllConnections();
    });
    server = undefined;
  });

  async function serve(readHeartbeatAgeSeconds: () => Promise<number | null>): Promise<string> {
    const route = createWorkerHealthRoute({ readHeartbeatAgeSeconds, maxHeartbeatAgeSeconds: 60 });
    server = createServer((request, response) => void route(request, response));
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  }

  it("answers 200 JSON when healthy and 503 JSON when stale or the database is down", async () => {
    const healthy = await fetch(await serve(() => Promise.resolve(3)));
    expect(healthy.status).toBe(200);
    expect(healthy.headers.get("content-type")).toBe("application/json");
    expect(await healthy.json()).toMatchObject({ status: "ok" });
    await new Promise<void>((resolve) => server!.close(() => resolve()));

    const stale = await fetch(await serve(() => Promise.resolve(300)));
    expect(stale.status).toBe(503);
    expect(await stale.json()).toMatchObject({ reason: "HEARTBEAT_STALE" });
    await new Promise<void>((resolve) => server!.close(() => resolve()));

    const down = await fetch(await serve(() => Promise.reject(new Error("db down"))));
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({ reason: "DATABASE_UNAVAILABLE" });
  });
});
