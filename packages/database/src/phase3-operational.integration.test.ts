import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { createDatabaseClient } from "./client/index.js";
import { withTransaction } from "./transactions/index.js";
import {
  databaseOperationalMetrics,
  readOperationalBacklogs,
  OperationalReporter,
} from "./operations/index.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
// pg-pool applies connectionTimeoutMillis to opening a new connection as well as to waiting for a
// free slot, so it must be well above connect+auth time on a slow CI runner or setup itself fails.
const ACQUISITION_TIMEOUT_MILLISECONDS = 1000;
describe("Phase 3 pool recovery and aggregate operational evidence", () => {
  let fixture: IsolatedTestDatabase;
  beforeAll(async () => {
    fixture = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
  }, 30000);
  afterAll(async () => {
    if (fixture) {
      await fixture.close();
      await fixture.destroy();
    }
  }, 30000);
  it("recovers after saturated pool acquisition and exports no SQL, identities or secret labels", async () => {
    const config = loadDatabaseToolingConfig();
    const url = new URL(config.databaseUrl);
    url.pathname = "/" + fixture.databaseName;
    const client = createDatabaseClient({
      databaseUrl: url.toString(),
      pool: { max: 2, connectionTimeoutMillis: ACQUISITION_TIMEOUT_MILLISECONDS },
    });
    const held = await Promise.all([client.pool.connect(), client.pool.connect()]);
    try {
      const started = performance.now();
      await expect(
        withTransaction(client.pool, (tx) => tx.query("SELECT 1", [])),
      ).rejects.toThrow();
      const acquisitionFailureMilliseconds = performance.now() - started;
      for (const connection of held.splice(0)) connection.release();
      await withTransaction(
        client.pool,
        (tx) => tx.query("SELECT $1::text", ["private-fixture-token"]),
        { metric: "settlement" },
      );
      await client.query("SELECT $1::text", ["private-fixture-wallet"]);
      const stats = databaseOperationalMetrics(client.pool);
      expect(stats.pool).toMatchObject({ maximum: 2, waiting: 0 });
      expect(stats.timings.acquisition?.failures).toBe(1);
      expect(stats.timings.settlement?.count).toBe(1);
      const backlog = await readOperationalBacklogs(client);
      expect(backlog.pending_orders).toBe(0);
      const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
      try {
        const reporter = new OperationalReporter(client, "worker");
        await reporter.sample();
        await reporter.stop();
        const output = JSON.stringify(log.mock.calls);
        expect(output).toContain("OPERATIONAL_METRICS");
        expect(output).not.toContain("private-fixture");
        expect(output).not.toContain("SELECT");
        expect(output).not.toContain(fixture.databaseName);
      } finally {
        log.mockRestore();
      }
      console.info(
        JSON.stringify({
          event: "POOL_SATURATION_MEASUREMENT",
          maximum: 2,
          acquisitionTimeoutMilliseconds: ACQUISITION_TIMEOUT_MILLISECONDS,
          observedFailureMilliseconds: acquisitionFailureMilliseconds,
          recovered: true,
        }),
      );
    } finally {
      for (const connection of held) connection.release();
      await client.close();
    }
  }, 15_000);
});
