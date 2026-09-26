import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@propfirm/config/server", () => ({
  loadApiConfig: () => ({
    internal: {
      engineBaseUrl: "http://engine.internal.test",
      requestTimeoutMilliseconds: 100,
    },
    payment: {
      provider: "mock",
      plisio: {
        apiKey: null,
        callbackUrl: null,
        successUrl: null,
        failureUrl: null,
      },
      reconciliation: { staleAfterSeconds: 120 },
    },
  }),
}));

import type { AdminSystemHealthDatabaseProbe } from "./admin-system-health-database-probe.js";
import { AdminSystemHealthService } from "./admin-system-health.service.js";

const observedAt = new Date("2026-09-23T10:00:00.000Z");

function databaseRow() {
  return {
    database_time: observedAt,
    pending_count: "9007199254740993",
    available_count: "4",
    retrying_count: "2",
    failed_count: "1",
    locked_count: "1",
    oldest_pending_at: new Date("2026-09-23T09:55:00.000Z"),
    oldest_pending_age_seconds: "300.000",
    event_backlog_truncated: false,
    event_backlog: [
      { eventType: "ChallengeActivated", pendingCount: "3" },
      { eventType: "PayoutRequested", pendingCount: "1" },
    ],
    active_payment_count: "0",
    reconciliation_backlog_count: "0",
    reconciliation_failures_24_hours: "0",
    callback_verification_failures_24_hours: "0",
    last_successful_provider_observation_at: null,
    last_invoice_created_at: null,
    last_verified_callback_at: null,
  };
}

function service(query = vi.fn().mockResolvedValue({ rows: [databaseRow()] })) {
  const databaseProbe = { query };
  return {
    health: new AdminSystemHealthService(
      databaseProbe as unknown as AdminSystemHealthDatabaseProbe,
    ),
    query,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminSystemHealthService", () => {
  it("returns exact durable outbox evidence and trusted Engine readiness", async () => {
    const request = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ service: "engine", status: "ready", phase: "READY" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", request);
    const test = service();

    const result = await test.health.read();

    expect(result.overall).toEqual({
      status: "UNKNOWN",
      basis:
        "At least one named dependency has no trusted observation source. Unknown is not healthy.",
    });
    expect(result.outbox).toMatchObject({
      status: "OBSERVED",
      pendingCount: "9007199254740993",
      availableCount: "4",
      oldestPendingAgeSeconds: "300.000",
      eventBacklogLimit: 10,
      eventBacklogTruncated: false,
    });
    if (result.outbox.status !== "OBSERVED") throw new Error("Expected observable outbox");
    expect(result.outbox.eventBacklog).toContainEqual({
      eventType: "ChallengeActivated",
      pendingCount: "3",
    });
    expect(result.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "database", status: "HEALTHY" }),
        expect.objectContaining({ id: "engine", status: "HEALTHY", phase: "READY" }),
        expect.objectContaining({ id: "outbox-publisher", status: "UNKNOWN" }),
        expect.objectContaining({ id: "plisio", status: "UNKNOWN", phase: "MOCK" }),
      ]),
    );
    expect(result.paymentProvider).toMatchObject({
      status: "OBSERVED",
      activeProvider: "MOCK",
      configurationValid: false,
      providerHealth: "UNKNOWN",
      reconciliationBacklogCount: "0",
    });
    expect(request).toHaveBeenCalledWith(
      "http://engine.internal.test/ready",
      expect.objectContaining({ method: "GET" }),
    );
    expect(test.query).toHaveBeenCalledOnce();
  });

  it("reports a valid not-ready authoritative Engine response as unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            service: "engine",
            status: "not-ready",
            phase: "WAITING_FOR_MARKET_DATA",
          }),
          { status: 503, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    const test = service();

    const result = await test.health.read();

    expect(result.overall.status).toBe("UNAVAILABLE");
    expect(result.dependencies.find((check) => check.id === "engine")).toMatchObject({
      status: "UNAVAILABLE",
      phase: "WAITING_FOR_MARKET_DATA",
    });
  });

  it("reports Top-10 event metadata without implying a complete breakdown", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ service: "engine", status: "ready", phase: "READY" }), {
          status: 200,
        }),
      ),
    );
    const row = databaseRow();
    const test = service(
      vi.fn().mockResolvedValue({ rows: [{ ...row, event_backlog_truncated: true }] }),
    );

    const result = await test.health.read();

    expect(result.outbox).toMatchObject({
      status: "OBSERVED",
      eventBacklogLimit: 10,
      eventBacklogTruncated: true,
    });
  });

  it("keeps failed probes and unobservable evidence explicitly unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("connection refused")));
    const test = service(vi.fn().mockRejectedValue(new Error("database refused")));

    const result = await test.health.read();

    expect(result.overall.status).toBe("UNAVAILABLE");
    expect(result.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "database", status: "UNAVAILABLE" }),
        expect.objectContaining({ id: "engine", status: "UNAVAILABLE" }),
      ]),
    );
    expect(result.outbox.status).toBe("UNAVAILABLE");
    expect(result.paymentProvider.status).toBe("UNAVAILABLE");
    if (result.outbox.status !== "UNAVAILABLE") throw new Error("Expected unavailable outbox");
    expect(result.outbox.detail).toContain("database query failed");
  });

  it("rejects a malformed Engine body as unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ service: "engine", status: "ready" }), { status: 200 }),
        ),
    );
    const test = service();

    const result = await test.health.read();

    expect(result.overall.status).toBe("UNAVAILABLE");
    expect(result.dependencies.find((check) => check.id === "engine")).toMatchObject({
      status: "UNAVAILABLE",
      phase: null,
    });
  });
});
