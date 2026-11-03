import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EngineRuntime } from "../application/index.js";
import { PostgresSingleEngineOwnership } from "./postgres-engine-ownership.js";

// R-01 (b) against a real PostgreSQL: the session advisory lock is the ONLY ownership proof, so
// these tests pin that (1) a live owner is never displaced, however long a challenger retries,
// (2) a dead owner session releases the lock and a successor takes it, and (3) the owner learns
// of a terminated session by itself.

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const LOCK_PROBE = `SELECT count(*)::int AS holders FROM pg_locks
   WHERE locktype = 'advisory' AND granted
     AND classid = hashtext(current_database())::oid
     AND objid = hashtext('propfirm-v2-single-engine-owner')::oid`;

describe("single-Engine ownership against PostgreSQL (R-01 b)", () => {
  let testDatabase: IsolatedTestDatabase;

  /** Every ownership holds its own dedicated session; sharing the pool is enough to model
   * separate Engine processes because the lock belongs to the session, not the pool. */
  const engineProcess = () => testDatabase.client;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 60_000);

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  async function holders(): Promise<number> {
    const { rows } = await testDatabase.client.query<{ holders: number }>(LOCK_PROBE, []);
    return rows[0]?.holders ?? -1;
  }

  async function ownerBackendPid(): Promise<number> {
    const { rows } = await testDatabase.client.query<{ pid: number }>(
      `SELECT pid FROM pg_locks
        WHERE locktype = 'advisory' AND granted
          AND classid = hashtext(current_database())::oid
          AND objid = hashtext('propfirm-v2-single-engine-owner')::oid`,
      [],
    );
    const pid = rows[0]?.pid;
    if (pid === undefined) throw new Error("no ownership lock holder");
    return pid;
  }

  it("never lets a second instance own while the first holds, and hands over after release", async () => {
    const first = new PostgresSingleEngineOwnership(engineProcess());
    const second = new PostgresSingleEngineOwnership(engineProcess());

    expect(await first.acquire()).toBe(true);
    expect(await holders()).toBe(1);
    for (let attempt = 0; attempt < 5; attempt += 1) expect(await second.acquire()).toBe(false);
    expect(await holders()).toBe(1);

    await first.release();
    expect(await holders()).toBe(0);
    expect(await second.acquire()).toBe(true);
    await second.release();
  });

  it("tells the owner when its session is terminated, and a successor then acquires at once", async () => {
    const owner = new PostgresSingleEngineOwnership(engineProcess(), 250);
    const lost = new Promise<unknown>((resolve) => owner.onLoss(resolve));
    expect(await owner.acquire()).toBe(true);

    // With a timeout, PostgreSQL returns only once the backend has exited (without it, only once
    // the signal is sent, and the lock can still be listed for a moment).
    const { rows: terminated } = await testDatabase.client.query<{ done: boolean }>(
      `SELECT pg_terminate_backend($1, 3000) AS done`,
      [await ownerBackendPid()],
    );
    expect(terminated[0]?.done).toBe(true);

    // The backend is gone: the lock is released by PostgreSQL itself, and the owner notices on
    // its own error event or within two heartbeats.
    await expect(
      Promise.race([
        lost,
        new Promise((_resolve, reject) =>
          setTimeout(() => reject(new Error("loss not reported within 3 s")), 3_000),
        ),
      ]),
    ).resolves.toBeInstanceOf(Error);
    expect(await holders()).toBe(0);
    const successor = new PostgresSingleEngineOwnership(engineProcess());
    expect(await successor.acquire()).toBe(true);
    await successor.release();
    // The lost owner's release is a harmless no-op.
    await owner.release();
  });

  it("a challenger with a retry window stays out while the owner lives, then takes over after the owner's session dies", async () => {
    const owner = new PostgresSingleEngineOwnership(engineProcess());
    expect(await owner.acquire()).toBe(true);

    const challenger = new PostgresSingleEngineOwnership(engineProcess());
    const challengerRuntime = new EngineRuntime(
      "engine-challenger",
      {
        load: () => Promise.resolve({ accounts: [], hydratedAt: new Date() }),
        ping: () => Promise.resolve(true),
      },
      challenger,
      {
        start: () => Promise.resolve(),
        updateRequiredSymbols: () => undefined,
        isReady: () => true,
        reconcile: () => true,
        onStateChange: () => () => undefined,
        stopAccepting: () => undefined,
        stop: () => Promise.resolve(),
      },
      { now: () => new Date() },
      undefined,
      {
        ownershipAcquire: {
          windowMilliseconds: 8_000,
          initialBackoffMilliseconds: 100,
          maxBackoffMilliseconds: 400,
        },
      },
    );

    const starting = challengerRuntime.start();
    // While the owner lives, the challenger keeps retrying but never owns.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(challengerRuntime.status().phase).toBe("ACQUIRING_OWNERSHIP");
    expect(await holders()).toBe(1);

    // The owner dies (session terminated, as after SIGKILL or a failover): the challenger,
    // already waiting, takes over within its window.
    await testDatabase.client.query(`SELECT pg_terminate_backend($1)`, [await ownerBackendPid()]);
    const status = await starting;
    expect(status.phase).not.toBe("OWNERSHIP_UNRESOLVED");
    expect(status.phase).not.toBe("ACQUIRING_OWNERSHIP");
    expect(await holders()).toBe(1);
    await challengerRuntime.stop();
    expect(await holders()).toBe(0);
  }, 20_000);

  it("a challenger gives up with OWNERSHIP_UNRESOLVED after its window when the owner stays alive", async () => {
    const owner = new PostgresSingleEngineOwnership(engineProcess());
    expect(await owner.acquire()).toBe(true);
    const challengerRuntime = new EngineRuntime(
      "engine-second",
      {
        load: () => Promise.reject(new Error("must not hydrate without ownership")),
        ping: () => Promise.resolve(true),
      },
      new PostgresSingleEngineOwnership(engineProcess()),
      {
        start: () => Promise.reject(new Error("must not start market data")),
        updateRequiredSymbols: () => undefined,
        isReady: () => false,
        reconcile: () => false,
        onStateChange: () => () => undefined,
        stopAccepting: () => undefined,
        stop: () => Promise.resolve(),
      },
      { now: () => new Date() },
      undefined,
      {
        ownershipAcquire: {
          windowMilliseconds: 1_200,
          initialBackoffMilliseconds: 100,
          maxBackoffMilliseconds: 300,
        },
      },
    );

    const startedAt = Date.now();
    expect(await challengerRuntime.start()).toMatchObject({
      phase: "OWNERSHIP_UNRESOLVED",
      ready: false,
      realtimeReady: false,
    });
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1_150);
    // The live owner was never disturbed.
    expect(await holders()).toBe(1);
    await owner.release();
    expect(await holders()).toBe(0);
  }, 20_000);
});
