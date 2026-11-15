import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { createDatabaseClient, recordWorkerHeartbeat } from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  setAuthorityStateForTest,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { InstanceHeartbeat } from "./instance-heartbeat.js";
import { checkWorkerHealth, postgresHeartbeatAgeReader } from "./health.js";

// R-03 / R-05 against a disposable PostgreSQL: the real Worker entry (src/main.ts) runs as a child
// process, receives SIGTERM while a job is in flight, and must finish the job, close cleanly and
// exit 0 without an error line; /health must reflect the heartbeat row and the database.
const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
const mainEntry = fileURLToPath(new URL("./main.ts", import.meta.url));
const migrationsFolder = fileURLToPath(
  new URL("../../../packages/database/src/migrations", import.meta.url),
);

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function until(condition: () => boolean | Promise<boolean>, milliseconds = 30_000) {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("condition not met in time");
}

describe("Worker process lifecycle against PostgreSQL", () => {
  let database: IsolatedTestDatabase;
  let isolatedUrl: string;
  let api: Server | undefined;
  let child: ChildProcess | undefined;

  beforeAll(async () => {
    const tooling = loadDatabaseToolingConfig();
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(tooling),
      migrationsFolder,
    });
    // Phase 9: the Worker starts only against the LIVE rolling authority generation.
    await setAuthorityStateForTest(database, "LIVE");
    const url = new URL(tooling.databaseUrl);
    url.pathname = `/${database.databaseName}`;
    isolatedUrl = url.toString();
  }, 60_000);

  afterEach(async () => {
    child?.kill("SIGKILL");
    child = undefined;
    await new Promise<void>((resolve) => {
      if (api === undefined) return resolve();
      api.close(() => resolve());
      api.closeAllConnections();
    });
    api = undefined;
  });

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  /** Starts a fake API (the Worker's only HTTP dependency) and the real Worker against it. */
  async function startWorker(options: { evaluateDelayMilliseconds: number }) {
    const evaluations: string[] = [];
    api = createServer((request, response) => {
      const url = request.url ?? "";
      response.setHeader("content-type", "application/json");
      if (url.includes("/evaluate-completion")) {
        evaluations.push(url);
        setTimeout(() => {
          response.end(JSON.stringify({ data: { type: "REQUESTED" } }));
        }, options.evaluateDelayMilliseconds);
        return;
      }
      response.end(JSON.stringify({ data: { claimed: 0, succeeded: 0, failed: 0 } }));
    });
    await new Promise<void>((resolve) => api!.listen(0, "127.0.0.1", resolve));
    const apiPort = (api.address() as AddressInfo).port;
    const healthPort = await freePort();
    const logs = { stdout: "", stderr: "" };
    child = spawn(process.execPath, ["--import", "tsx", mainEntry], {
      cwd: repositoryRoot,
      env: {
        PATH: process.env["PATH"] ?? "",
        APP_ENV: "test",
        NODE_ENV: "test",
        DATABASE_URL: isolatedUrl,
        REDIS_URL: "redis://127.0.0.1:1/0",
        API_INTERNAL_URL: `http://127.0.0.1:${apiPort}/api/v1`,
        WORKER_HEALTH_PORT: String(healthPort),
        WORKER_SHUTDOWN_TIMEOUT_MS: "15000",
        INTERNAL_REQUEST_TIMEOUT_MS: "8000",
        AUTH_EMAIL_PROVIDER: "disabled",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", (chunk: Buffer) => (logs.stdout += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (logs.stderr += chunk.toString()));
    const exited = new Promise<number | null>((resolve) => child!.once("close", resolve));
    try {
      await until(async () => {
        try {
          return (await fetch(`http://127.0.0.1:${healthPort}/health`)).status === 200;
        } catch {
          return false;
        }
      }, 60_000);
    } catch (error) {
      throw new Error(
        `Worker never became healthy: ${logs.stdout.slice(-1500)} ${logs.stderr.slice(-1500)}`,
        {
          cause: error,
        },
      );
    }
    return { evaluations, healthPort, logs, exited };
  }

  it("SIGTERM during a running job: the job completes, the process exits 0 with no error log", async () => {
    const attemptId = randomUUID();
    const outboxId = randomUUID();
    await database.client.query(
      `INSERT INTO outbox_messages
         (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
       VALUES ($1,'ChallengeSettlementEvaluated','ChallengeAttempt',$2,$3::jsonb,now(),now(),0)`,
      [outboxId, attemptId, JSON.stringify({ attemptId })],
    );
    const worker = await startWorker({ evaluateDelayMilliseconds: 2_500 });
    await until(() => worker.evaluations.length === 1);
    const claimed = await database.client.query<{ locked_by: string | null; published: boolean }>(
      "SELECT locked_by, published_at IS NOT NULL AS published FROM outbox_messages WHERE id=$1",
      [outboxId],
    );
    expect(claimed.rows[0]).toMatchObject({ published: false });
    expect(claimed.rows[0]?.locked_by).not.toBeNull();

    child!.kill("SIGTERM");
    await expect(worker.exited).resolves.toBe(0);

    const finished = await database.client.query<{
      published: boolean;
      locked_by: string | null;
      last_error_code: string | null;
    }>(
      "SELECT published_at IS NOT NULL AS published, locked_by, last_error_code FROM outbox_messages WHERE id=$1",
      [outboxId],
    );
    expect(finished.rows[0]).toEqual({ published: true, locked_by: null, last_error_code: null });
    expect(worker.evaluations).toHaveLength(1);
    expect(worker.logs.stderr).toBe("");
    expect(worker.logs.stdout).toContain('"event":"worker_shutdown_completed","clean":true');
  }, 120_000);

  it("/health follows the heartbeat row: healthy, then 503 once it is stale", async () => {
    const worker = await startWorker({ evaluateDelayMilliseconds: 10 });
    const healthy = await fetch(`http://127.0.0.1:${worker.healthPort}/health`);
    expect(healthy.status).toBe(200);
    expect(await healthy.json()).toMatchObject({
      status: "ok",
      database: "up",
      heartbeat: { name: "WORKER_PROCESS", maxAgeSeconds: 60 },
    });
    await database.client.query(
      "UPDATE worker_heartbeats SET last_seen_at = last_seen_at - interval '10 minutes' WHERE name='WORKER_PROCESS'",
      [],
    );
    const stale = await fetch(`http://127.0.0.1:${worker.healthPort}/health`);
    expect(stale.status).toBe(503);
    expect(await stale.json()).toMatchObject({ reason: "HEARTBEAT_STALE" });
    const metrics = await fetch(`http://127.0.0.1:${worker.healthPort}/metrics`);
    expect(await metrics.text()).toContain('prop_venturas_db_pool_max_connections{pool="health"');
    child!.kill("SIGTERM");
    await expect(worker.exited).resolves.toBe(0);
  }, 120_000);

  it("the heartbeat reader and health check cover healthy, stale, missing and database-down", async () => {
    const own = createDatabaseClient({
      databaseUrl: isolatedUrl,
      pool: { max: 1, connectionTimeoutMillis: 1_000 },
    });
    try {
      const readHeartbeatAgeSeconds = postgresHeartbeatAgeReader(own);
      await own.query("DELETE FROM worker_heartbeats WHERE name='WORKER_PROCESS'", []);
      expect(
        (await checkWorkerHealth({ readHeartbeatAgeSeconds, maxHeartbeatAgeSeconds: 60 })).body,
      ).toMatchObject({ reason: "HEARTBEAT_MISSING" });
      await recordWorkerHeartbeat(own, "WORKER_PROCESS", "COMPLETED");
      expect(
        (await checkWorkerHealth({ readHeartbeatAgeSeconds, maxHeartbeatAgeSeconds: 60 }))
          .httpStatus,
      ).toBe(200);
      await own.query(
        "UPDATE worker_heartbeats SET last_seen_at = last_seen_at - interval '5 minutes' WHERE name='WORKER_PROCESS'",
        [],
      );
      expect(
        (await checkWorkerHealth({ readHeartbeatAgeSeconds, maxHeartbeatAgeSeconds: 60 })).body,
      ).toMatchObject({ reason: "HEARTBEAT_STALE" });
    } finally {
      await own.close();
    }
    const down = await checkWorkerHealth({
      readHeartbeatAgeSeconds: postgresHeartbeatAgeReader(own),
      maxHeartbeatAgeSeconds: 60,
    });
    expect(down).toMatchObject({
      httpStatus: 503,
      body: { reason: "DATABASE_UNAVAILABLE", database: "down" },
    });
  }, 60_000);

  it("the instance heartbeat prunes only old instance rows and removes its own row on stop", async () => {
    const own = createDatabaseClient({
      databaseUrl: isolatedUrl,
      pool: { max: 1, connectionTimeoutMillis: 1_000 },
    });
    try {
      await own.query("DELETE FROM worker_heartbeats WHERE starts_with(name,'WORKER_PROCESS')", []);
      await recordWorkerHeartbeat(own, "WORKER_PROCESS", "COMPLETED");
      await recordWorkerHeartbeat(own, "WORKER_PROCESS:x", "COMPLETED");
      await recordWorkerHeartbeat(own, "WORKER_PROCESS:y", "COMPLETED");
      await own.query(
        "UPDATE worker_heartbeats SET last_seen_at = public.prop_venturas_risk_now() - interval '700 seconds' WHERE name IN ('WORKER_PROCESS:x')",
        [],
      );
      const names = async () =>
        (
          await own.query<{ name: string }>(
            "SELECT name FROM worker_heartbeats WHERE starts_with(name,'WORKER_PROCESS') ORDER BY name",
            [],
          )
        ).rows.map((row) => row.name);
      const heartbeat = new InstanceHeartbeat({
        database: own,
        instanceId: "me",
        readLoops: () => [],
      });
      await heartbeat.beat();
      expect(await names()).toEqual(["WORKER_PROCESS", "WORKER_PROCESS:me", "WORKER_PROCESS:y"]);
      await heartbeat.stop();
      expect(await names()).toEqual(["WORKER_PROCESS", "WORKER_PROCESS:y"]);
    } finally {
      await own.close();
    }
  }, 60_000);
});
