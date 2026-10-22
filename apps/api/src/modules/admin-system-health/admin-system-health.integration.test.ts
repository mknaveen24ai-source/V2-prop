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
