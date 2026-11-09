import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminSystemHealthDatabaseProbe } from "./admin-system-health-database-probe.js";
import { AdminSystemHealthService } from "./admin-system-health.service.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);

describe("Admin system health against PostgreSQL", () => {
  let database: IsolatedTestDatabase;
  let databaseProbe: AdminSystemHealthDatabaseProbe;
  let service: AdminSystemHealthService;

  beforeAll(async () => {
    const tooling = loadDatabaseToolingConfig();
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(tooling),
      migrationsFolder,
    });
    const isolatedUrl = new URL(tooling.databaseUrl);
    isolatedUrl.pathname = `/${database.databaseName}`;
    databaseProbe = new AdminSystemHealthDatabaseProbe(isolatedUrl.toString(), 500);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            service: "engine",
            status: "ready",
            phase: "READY",
            contract: "engine-readiness/v2",
            readiness: {
              sharedAuthority: true,
              recovery: "COMPLETE",
              tradingAdmission: "AVAILABLE",
              configuredSymbols: 12,
              executableSymbols: 12,
              unavailableRequiredSymbols: 0,
              accountCount: 0,
              riskRestrictedAccounts: 0,
              quarantinedAccounts: 0,
            },
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        ),
      ),
    );
    service = new AdminSystemHealthService(databaseProbe);
  }, 30_000);

  beforeEach(async () => {
    await database.client.query("DELETE FROM outbox_messages", []);
    await database.client.query("DELETE FROM payment_provider_inbox", []);
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    if (database) {
      await databaseProbe.onApplicationShutdown();
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  it("executes the real outbox snapshot query with exact pending classifications", async () => {
    await database.client.query(
      "INSERT INTO outbox_messages " +
        "(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,published_at," +
        "attempt_count,last_error_code,locked_by,locked_at) VALUES " +
        "('91000000-0000-4000-8000-000000000001','ChallengeActivated','CHALLENGE'," +
        "'91000000-0000-4000-8000-000000000011','{}'::jsonb," +
        "CURRENT_TIMESTAMP-INTERVAL '10 minutes',CURRENT_TIMESTAMP-INTERVAL '9 minutes'," +
        "NULL,0,NULL,NULL,NULL)," +
        "('91000000-0000-4000-8000-000000000002','ChallengeActivated','CHALLENGE'," +
        "'91000000-0000-4000-8000-000000000012','{}'::jsonb," +
        "CURRENT_TIMESTAMP-INTERVAL '5 minutes',CURRENT_TIMESTAMP+INTERVAL '5 minutes'," +
        "NULL,2,'DELIVERY_FAILED','worker-1',CURRENT_TIMESTAMP-INTERVAL '1 minute')," +
        "('91000000-0000-4000-8000-000000000003','PayoutRequested','PAYOUT'," +
        "'91000000-0000-4000-8000-000000000013','{}'::jsonb," +
        "CURRENT_TIMESTAMP-INTERVAL '20 minutes',CURRENT_TIMESTAMP-INTERVAL '19 minutes'," +
        "CURRENT_TIMESTAMP-INTERVAL '18 minutes',1,NULL,NULL,NULL)",
      [],
    );

    const result = await service.read();

    expect(result.overall.status).toBe("UNKNOWN");
    expect(result.outbox).toMatchObject({
      status: "OBSERVED",
      pendingCount: "2",
      availableCount: "1",
      retryingCount: "1",
      failedCount: "1",
      lockedCount: "1",
      eventBacklogLimit: 10,
      eventBacklogTruncated: false,
      eventBacklog: [{ eventType: "ChallengeActivated", pendingCount: "2" }],
    });
    if (result.outbox.status !== "OBSERVED") throw new Error("Expected observable outbox");
    expect(Number(result.outbox.oldestPendingAgeSeconds)).toBeGreaterThanOrEqual(599);
    expect(result.dependencies.find((check) => check.id === "database")).toMatchObject({
      status: "HEALTHY",
      source: "Direct PostgreSQL query",
    });
  });

  it("reports when the pending event breakdown is truncated to its Top 10", async () => {
    await database.client.query(
      `INSERT INTO outbox_messages
         (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,published_at)
       SELECT
         ('92000000-0000-4000-8000-' || lpad(series::text, 12, '0'))::uuid,
         'SyntheticEvent' || lpad(series::text, 2, '0'),
         'TEST',
         ('93000000-0000-4000-8000-' || lpad(series::text, 12, '0'))::uuid,
         '{}'::jsonb,
         CURRENT_TIMESTAMP - (series * INTERVAL '1 second'),
         CURRENT_TIMESTAMP,
         NULL
       FROM generate_series(1, 11) AS series`,
      [],
    );

    const result = await service.read();

    if (result.outbox.status !== "OBSERVED") throw new Error("Expected observable outbox");
    expect(result.outbox.eventBacklogLimit).toBe(10);
    expect(result.outbox.eventBacklogTruncated).toBe(true);
    expect(result.outbox.eventBacklog).toHaveLength(10);
    expect(result.outbox.eventBacklog.map((entry) => entry.eventType)).toEqual(
      Array.from(
        { length: 10 },
        (_, index) => `SyntheticEvent${String(index + 1).padStart(2, "0")}`,
      ),
    );
  });

  it("executes the real payment provider query: inbox states, ages, failures and signature events", async () => {
    // The test configuration selects the mock provider, whose inbox rows are the ones counted.
    await database.client.query(
      `INSERT INTO payment_provider_inbox
         (id, provider, raw_body_sha256, financial_identity, signature_profile, provider_payment_id, evidence,
          body_bytes, state, received_at, due_at, consecutive_failures)
       VALUES
         ('94000000-0000-4000-8000-000000000001','MOCK',repeat('a',64),repeat('1',64),NULL,'p1','{}'::jsonb,
          10,'PENDING',CURRENT_TIMESTAMP-INTERVAL '2 minutes',CURRENT_TIMESTAMP,0),
         ('94000000-0000-4000-8000-000000000002','MOCK',repeat('b',64),repeat('2',64),NULL,'p2','{}'::jsonb,
          10,'PENDING',CURRENT_TIMESTAMP-INTERVAL '1 minute',CURRENT_TIMESTAMP,3),
         ('94000000-0000-4000-8000-000000000003','MOCK',repeat('c',64),repeat('3',64),NULL,'p3','{}'::jsonb,
          10,'UNBOUND',CURRENT_TIMESTAMP-INTERVAL '1 hour',CURRENT_TIMESTAMP,7),
         ('94000000-0000-4000-8000-000000000004','MOCK',repeat('d',64),repeat('4',64),NULL,'p4','{}'::jsonb,
          10,'FAILED_REVIEW',CURRENT_TIMESTAMP-INTERVAL '3 hours',CURRENT_TIMESTAMP,12),
         ('94000000-0000-4000-8000-000000000005','MOCK',repeat('e',64),repeat('5',64),NULL,'p5','{}'::jsonb,
          10,'COMPLETED',CURRENT_TIMESTAMP-INTERVAL '5 hours',CURRENT_TIMESTAMP,0),
         ('94000000-0000-4000-8000-000000000006','NOWPAYMENTS',repeat('f',64),repeat('6',64),'SORTED_RECURSIVE_JS_NUMBERS','p6','{}'::jsonb,
          10,'PENDING',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,9)`,
      [],
    );
    // security_events is append-only; this isolated database receives these rows only here.
    await database.client.query(
      `INSERT INTO security_events (id, principal_type, event_type, success, created_at)
       VALUES
         ('95000000-0000-4000-8000-000000000001','TRADER','NOWPAYMENTS_IPN_SIGNATURE_INVALID',false,CURRENT_TIMESTAMP-INTERVAL '1 hour'),
         ('95000000-0000-4000-8000-000000000002','TRADER','NOWPAYMENTS_IPN_SIGNATURE_INVALID',false,CURRENT_TIMESTAMP-INTERVAL '30 hours')`,
      [],
    );

    const result = await service.read();

    if (result.paymentProvider.status !== "OBSERVED") throw new Error("Expected observed");
    const provider = result.paymentProvider;
    expect(provider.activeProvider).toBe("MOCK");
    expect(provider.inbox.map((entry) => [entry.state, entry.count])).toEqual([
      ["PENDING", "2"],
      ["PROCESSING", "0"],
      ["COMPLETED", "1"],
      ["UNBOUND", "1"],
      ["FAILED_REVIEW", "1"],
    ]);
    expect(Number(provider.inbox[0]?.oldestAgeSeconds)).toBeGreaterThanOrEqual(119);
    expect(provider.inbox[2]?.oldestAgeSeconds).toBeNull();
    expect(provider.unboundCount).toBe("1");
    expect(provider.failedReviewCount).toBe("1");
    // Only the active provider's inbox rows count (the NOWPAYMENTS row with 9 failures is excluded).
    expect(provider.maxConsecutiveFailuresObserved).toBe("12");
    expect(provider.ipnSignatureFailures24Hours).toBe("1");
    expect(provider.ipnMatchesByProfile.map((entry) => entry.count)).toEqual(["0", "0", "0"]);
    expect(provider.retiredProviderOpenPaymentCount).toBe("0");
    expect(provider.providerHealth).toBe("UNKNOWN");
  });

  it("bounds a blocked PostgreSQL probe and recovers without leaving work behind", async () => {
    const blocker = await database.client.pool.connect();
    let transactionOpen = false;
    try {
      await blocker.query("BEGIN");
      transactionOpen = true;
      await blocker.query("LOCK TABLE outbox_messages IN ACCESS EXCLUSIVE MODE");
      const startedAt = performance.now();

      const blocked = await service.read();

      expect(performance.now() - startedAt).toBeLessThan(1_500);
      expect(blocked.dependencies.find((check) => check.id === "database")).toMatchObject({
        status: "UNAVAILABLE",
      });
      expect(blocked.outbox.status).toBe("UNAVAILABLE");

      await blocker.query("ROLLBACK");
      transactionOpen = false;

      await expect(databaseProbe.query("SELECT 1 AS ready", [])).resolves.toMatchObject({
        rows: [{ ready: 1 }],
      });
      const recovered = await service.read();
      expect(recovered.dependencies.find((check) => check.id === "database")).toMatchObject({
        status: "HEALTHY",
      });
      expect(recovered.outbox).toMatchObject({
        status: "OBSERVED",
        pendingCount: "0",
        eventBacklogTruncated: false,
        eventBacklog: [],
      });
    } finally {
      if (transactionOpen) await blocker.query("ROLLBACK");
      blocker.release();
    }
  });
});
