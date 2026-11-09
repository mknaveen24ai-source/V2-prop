import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  setAuthorityStateForTest,
} from "@propfirm/database/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { HealthService } from "./health.service.js";

// R-04: readiness must not queue behind request traffic. A load balancer that sees /health/ready
// fail because the request pool is busy ejects healthy instances and cascades the outage.
describe("readiness connection isolation (R-04, PostgreSQL + Redis)", () => {
  const created: RuntimeClients[] = [];
  const cleanup: (() => Promise<void>)[] = [];

  function clients(poolMax = 2): RuntimeClients {
    vi.stubEnv("API_DATABASE_POOL_MAX", String(poolMax));
    const instance = new RuntimeClients();
    created.push(instance);
    return instance;
  }

  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const instance of created.splice(0)) await instance.onApplicationShutdown();
    for (const step of cleanup.splice(0)) await step();
  });

  it("stays ready within the timeout while the request pool is fully checked out and queueing", async () => {
    // Readiness includes the LIVE owner generation check (Phase 9 design 3), so the pool under test
    // points at a migrated disposable database moved to LIVE.
    const config = loadDatabaseToolingConfig();
    const database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder: fileURLToPath(
        new URL("../../../../../packages/database/src/migrations", import.meta.url),
      ),
    });
    cleanup.push(async () => {
      await database.close();
      await database.destroy();
    });
    await setAuthorityStateForTest(database, "LIVE");
    const databaseUrl = new URL(config.databaseUrl);
    databaseUrl.pathname = "/" + database.databaseName;
    vi.stubEnv("DATABASE_URL", databaseUrl.toString());
    const runtime = clients(2);
    const held: { release(): void }[] = [];
    // Saturate the request pool, then queue more work behind it exactly like a load spike.
    for (let index = 0; index < 2; index += 1) held.push(await runtime.database.pool.connect());
    const queued = Array.from({ length: 20 }, () =>
      runtime.database.query("SELECT 1", []).catch(() => undefined),
    );
    try {
      expect(runtime.database.pool.waitingCount).toBeGreaterThan(0);
      const started = Date.now();
      await expect(new HealthService(runtime, 1_000).ready()).resolves.toEqual({
        status: "ready",
      });
      expect(Date.now() - started).toBeLessThan(900);
    } finally {
      for (const client of held) client.release();
      await Promise.all(queued);
    }
  }, 60_000);

  it("uses a dedicated pool of at most two short-lived connections", () => {
    const runtime = clients(10);
    expect(runtime.readinessDatabase.pool).not.toBe(runtime.database.pool);
    expect(runtime.readinessDatabase.pool.options.max).toBeLessThanOrEqual(2);
    expect(runtime.readinessDatabase.pool.options.connectionTimeoutMillis).toBeLessThanOrEqual(
      2_000,
    );
  });

  it("returns a sanitized 503 quickly when PostgreSQL is unreachable", async () => {
    vi.stubEnv("DATABASE_URL", "postgresql://nobody:nothing@127.0.0.1:1/unreachable");
    const runtime = clients(2);
    const started = Date.now();
    await expect(new HealthService(runtime, 1_000).ready()).rejects.toMatchObject({
      status: 503,
      response: { code: "SERVICE_NOT_READY", message: "Service is not ready" },
    });
    expect(Date.now() - started).toBeLessThan(1_500);
  }, 15_000);
});
