import { afterEach, describe, expect, it, vi } from "vitest";

const configured = vi.hoisted(() => ({
  payment: {},
}));

function mockPaymentConfig(overrides: {
  provider?: "mock" | "nowpayments";
  pinned?: string | null;
  createEnabled?: boolean;
  credentials?: boolean;
  listing?: boolean;
}) {
  const credentials = overrides.credentials ?? false;
  configured.payment = {
    provider: overrides.provider ?? "mock",
    nowpayments: {
      apiKey: credentials ? "api-key-for-health-test" : null,
      ipnSecret: credentials ? "ipn-secret-for-health-test" : null,
      ipnSignatureProfile: overrides.pinned ?? null,
      authEmail: overrides.listing === true ? "listing@example.test" : null,
      authPassword: overrides.listing === true ? "listing-password" : null,
      ipnCallbackUrl: credentials ? "https://api.example.test/ipn" : null,
      successUrl: credentials ? "https://app.example.test/ok" : null,
      cancelUrl: credentials ? "https://app.example.test/cancel" : null,
      createEnabled: overrides.createEnabled ?? false,
    },
    reconciliation: { staleAfterSeconds: 120, maximumConsecutiveFailures: 12 },
  };
}
mockPaymentConfig({});

vi.mock("@propfirm/config/server", () => ({
  loadApiConfig: () => ({
    internal: {
      engineBaseUrl: "http://engine.internal.test",
      requestTimeoutMilliseconds: 100,
    },
    payment: configured.payment,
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
    ipn_signature_failures_24_hours: "0",
    inbox_state_counts: [],
    ipn_matches_by_profile: [],
    max_consecutive_failures_observed: "0",
    retired_provider_open_payment_count: "0",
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

function engineReady(
  readiness: Partial<Record<string, unknown>> = {},
  status: "ready" | "not-ready" = "ready",
  phase = "READY",
) {
  return {
    service: "engine",
    status,
    phase,
    contract: "engine-readiness/v2",
    readiness: {
      sharedAuthority: true,
      recovery: "COMPLETE",
      tradingAdmission: "AVAILABLE",
      configuredSymbols: 12,
      executableSymbols: 12,
      unavailableRequiredSymbols: 0,
      accountCount: 3,
      riskRestrictedAccounts: 0,
      quarantinedAccounts: 0,
      ...readiness,
    },
  };
}

async function engineCheck(body: unknown, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
    ),
  );
  const result = await service().health.read();
  return result.dependencies.find((check) => check.id === "engine");
}

describe("AdminSystemHealthService", () => {
  it("returns exact durable outbox evidence and trusted Engine readiness", async () => {
    const request = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(engineReady()), {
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
        expect.objectContaining({ id: "payment-provider", status: "UNKNOWN", phase: "MOCK" }),
      ]),
    );
    expect(result.paymentProvider).toMatchObject({
      status: "OBSERVED",
      activeProvider: "MOCK",
      configurationValid: false,
      providerHealth: "UNKNOWN",
      reconciliationBacklogCount: "0",
      createEnabled: false,
      signatureProfileState: "NOT_CONFIGURED",
      pinnedSignatureProfile: null,
      unboundCount: "0",
      failedReviewCount: "0",
      lastSuccessAgeSeconds: null,
      merchantCoinCheck: { state: "NOT_REPORTED" },
      retiredProviderOpenPaymentCount: "0",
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
        new Response(JSON.stringify(engineReady()), {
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

  it("never calls a recovered Engine without executable quotes healthy", async () => {
    await expect(
      engineCheck(engineReady({ tradingAdmission: "UNAVAILABLE", executableSymbols: 0 })),
    ).resolves.toMatchObject({
      status: "DEGRADED",
      detail: expect.stringContaining("no configured symbol has an executable quote") as string,
    });
  });

  it("reports partial trading admission as degraded with its scope", async () => {
    await expect(
      engineCheck(
        engineReady({
          tradingAdmission: "PARTIAL",
          executableSymbols: 11,
          riskRestrictedAccounts: 1,
        }),
      ),
    ).resolves.toMatchObject({
      status: "DEGRADED",
      detail: expect.stringContaining(
        "11 of 12 symbols executable, 1 accounts restricted",
      ) as string,
    });
  });

  it("names accounts held by an unresolved risk hold within the restricted scope", async () => {
    await expect(
      engineCheck(
        engineReady({
          tradingAdmission: "PARTIAL",
          riskRestrictedAccounts: 2,
          riskHoldAccounts: 2,
          riskContinuity: "OPEN",
        }),
      ),
    ).resolves.toMatchObject({
      status: "DEGRADED",
      detail: expect.stringContaining(
        "2 accounts restricted from new exposure (2 under an unresolved risk hold)",
      ) as string,
    });
  });

  it("never calls an Engine with unproven risk continuity healthy", async () => {
    await expect(
      engineCheck(engineReady({ riskHoldAccounts: 0, riskContinuity: "UNPROVEN" })),
    ).resolves.toMatchObject({
      status: "DEGRADED",
      detail: expect.stringContaining("risk continuity is unproven") as string,
    });
  });

  it("reports a mandatory recovery failure as unavailable", async () => {
    await expect(
      engineCheck(
        engineReady(
          { recovery: "FAILED", tradingAdmission: "UNAVAILABLE" },
          "not-ready",
          "RECOVERY_FAILED",
        ),
        503,
      ),
    ).resolves.toMatchObject({
      status: "UNAVAILABLE",
      phase: "RECOVERY_FAILED",
      detail: expect.stringContaining("mandatory durable recovery failed") as string,
    });
  });

  it("never treats a ready body without readiness dimensions as healthy", async () => {
    await expect(
      engineCheck({ service: "engine", status: "ready", phase: "READY" }),
    ).resolves.toMatchObject({
      status: "DEGRADED",
      detail: expect.stringContaining("trading admission is unverified") as string,
    });
    await expect(
      engineCheck({ ...engineReady(), readiness: { tradingAdmission: "AVAILABLE" } }),
    ).resolves.toMatchObject({ status: "DEGRADED" });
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

describe("AdminSystemHealthService payment provider evidence", () => {
  const readyEngine = () =>
    vi.fn().mockResolvedValue(new Response(JSON.stringify(engineReady()), { status: 200 }));

  async function paymentHealth(
    row: Record<string, unknown>,
    config: Parameters<typeof mockPaymentConfig>[0],
  ) {
    vi.stubGlobal("fetch", readyEngine());
    mockPaymentConfig(config);
    const test = service(vi.fn().mockResolvedValue({ rows: [{ ...databaseRow(), ...row }] }));
    const result = await test.health.read();
    return { result, query: test.query };
  }

  afterEach(() => mockPaymentConfig({}));

  it("parameterizes the active provider and keeps PLISIO only for the retired-row count", async () => {
    const { query } = await paymentHealth(
      {},
      { provider: "nowpayments", credentials: true, createEnabled: true },
    );
    const [text, parameters] = query.mock.calls[0] as [string, unknown[]];
    expect(parameters).toEqual(["NOWPAYMENTS"]);
    expect(text.match(/'PLISIO'/g)).toHaveLength(1);
    expect(text).toContain("payment.provider='PLISIO'");
    expect(text).not.toMatch(/PLISIO_CALLBACK/);
  });

  it("reports inbox states, exact ages, profile matches and an exact last-success age", async () => {
    const { result } = await paymentHealth(
      {
        inbox_state_counts: [
          { state: "PENDING", count: "3", oldestAgeSeconds: "12.500" },
          { state: "UNBOUND", count: "2", oldestAgeSeconds: "3600.000" },
          { state: "COMPLETED", count: "9007199254740993", oldestAgeSeconds: null },
        ],
        ipn_matches_by_profile: [
          { profile: "SORTED_RECURSIVE_JS_NUMBERS", count: "7" },
          { profile: "SORTED_TOP_LEVEL_JS_NUMBERS", count: "1" },
        ],
        ipn_signature_failures_24_hours: "4",
        max_consecutive_failures_observed: "5",
        retired_provider_open_payment_count: "6",
        last_successful_provider_observation_at: new Date("2026-09-23T09:59:00.250Z"),
      },
      { provider: "nowpayments", credentials: true, createEnabled: true, listing: true },
    );
    expect(result.paymentProvider).toMatchObject({
      status: "OBSERVED",
      activeProvider: "NOWPAYMENTS",
      configurationValid: true,
      providerHealth: "HEALTHY",
      listingCredentialsConfigured: true,
      ipnSignatureFailures24Hours: "4",
      unboundCount: "2",
      failedReviewCount: "0",
      maximumConsecutiveFailures: 12,
      maxConsecutiveFailuresObserved: "5",
      lastSuccessAgeSeconds: "59.750",
      retiredProviderOpenPaymentCount: "6",
    });
    if (result.paymentProvider.status !== "OBSERVED") throw new Error("Expected observed");
    expect(result.paymentProvider.inbox.map((entry) => [entry.state, entry.count])).toEqual([
      ["PENDING", "3"],
      ["PROCESSING", "0"],
      ["COMPLETED", "9007199254740993"],
      ["UNBOUND", "2"],
      ["FAILED_REVIEW", "0"],
    ]);
    expect(result.paymentProvider.inbox[0]?.oldestAgeSeconds).toBe("12.500");
    expect(result.paymentProvider.ipnMatchesByProfile).toEqual([
      { profile: "SORTED_RECURSIVE_JS_NUMBERS", count: "7" },
      { profile: "SORTED_RECURSIVE_RAW_TOKENS", count: "0" },
      { profile: "SORTED_TOP_LEVEL_JS_NUMBERS", count: "1" },
    ]);
    expect(result.dependencies).toContainEqual(
      expect.objectContaining({ id: "payment-provider", status: "HEALTHY", phase: "NOWPAYMENTS" }),
    );
  });

  it("degrades for failed-review inbox rows, due backlog, or disabled creation", async () => {
    const config = { provider: "nowpayments", credentials: true, createEnabled: true } as const;
    const failedReview = await paymentHealth(
      { inbox_state_counts: [{ state: "FAILED_REVIEW", count: "1", oldestAgeSeconds: "5.000" }] },
      config,
    );
    expect(failedReview.result.paymentProvider).toMatchObject({
      providerHealth: "DEGRADED",
      failedReviewCount: "1",
    });
    const backlog = await paymentHealth({ reconciliation_backlog_count: "2" }, config);
    expect(backlog.result.paymentProvider).toMatchObject({ providerHealth: "DEGRADED" });
    const disabled = await paymentHealth(
      {
        last_successful_provider_observation_at: new Date("2026-09-23T09:59:00.000Z"),
      },
      { ...config, createEnabled: false },
    );
    expect(disabled.result.paymentProvider).toMatchObject({
      providerHealth: "DEGRADED",
      createEnabled: false,
    });
  });

  it("reports a pinned signature profile and incomplete credentials as unknown", async () => {
    const pinned = await paymentHealth(
      {},
      {
        provider: "nowpayments",
        credentials: true,
        createEnabled: true,
        pinned: "SORTED_RECURSIVE_RAW_TOKENS",
      },
    );
    expect(pinned.result.paymentProvider).toMatchObject({
      signatureProfileState: "PINNED",
      pinnedSignatureProfile: "SORTED_RECURSIVE_RAW_TOKENS",
    });
    const incomplete = await paymentHealth({}, { provider: "nowpayments", credentials: false });
    expect(incomplete.result.paymentProvider).toMatchObject({
      configurationValid: false,
      providerHealth: "UNKNOWN",
    });
  });

  it("fails closed to UNAVAILABLE when the inbox payload is malformed", async () => {
    const { result } = await paymentHealth(
      { inbox_state_counts: [{ state: "ELSEWHERE", count: "1" }] },
      { provider: "nowpayments", credentials: true, createEnabled: true },
    );
    expect(result.paymentProvider.status).toBe("UNAVAILABLE");
    expect(result.dependencies).toContainEqual(
      expect.objectContaining({ id: "payment-provider", status: "UNKNOWN" }),
    );
  });
});
