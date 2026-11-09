import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readAuthorityState } from "./operations/authority-generation.js";
import type { AdoptionRefusedError } from "./operations/rolling-adoption.js";
import { applyAdoption, writeLegacyDisposition } from "./operations/rolling-adoption.js";
import { buildAdoptionManifest } from "./operations/rolling-adoption-manifest.js";
import type { RollingAuthorityRefusedError } from "./operations/rolling-cutover.js";
import {
  ROLLING_ADOPTION_RUNNER_APPLICATION_NAME,
  ROLLING_CUTOVER_LOCKED_TABLES,
  abortFreeze,
  activateRollingAuthority,
  freezeRollingAuthority,
  listUndisposedLegacyObligations,
  readForeignApplicationSessions,
} from "./operations/rolling-cutover.js";
import {
  ADOPTION_NOW,
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  plantLegacyAccount,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
  type LegacyAccountFixture,
} from "./test-utils/index.js";

/**
 * PV-ROLLING-MODEL-002 Phase 9, review R1 fixes H1, M1 and M3 (unit R1-FIX-A).
 *
 *   H1  the freeze/activation session fence refuses ANY other client session, named or not (unnamed, a runtime
 *       name, an unknown tool) and a held Engine single-owner lock; the runner's own sessions and names the
 *       operator vouches for are allowed.
 *   M1  freeze and activation take SHARE ROW EXCLUSIVE on the legacy tables as their first statement, before the
 *       REPEATABLE READ snapshot: a writer in flight is waited for and then seen; a stuck writer is a refusal.
 *   M3  one refusal test per activation and freeze precondition that the older suites did not cover.
 *
 * Races use pg_stat_activity lock waits as barriers, never sleeps. Every database is disposable.
 */

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });
// Every pool of this file is the adoption runner unless a test names it otherwise (pg reads PGAPPNAME).
process.env["PGAPPNAME"] = ROLLING_ADOPTION_RUNNER_APPLICATION_NAME;

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
type Row = Record<string, unknown>;

const newDatabase = (): Promise<IsolatedTestDatabase> =>
  createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
const rows = async (
  db: IsolatedTestDatabase,
  sql: string,
  params: readonly unknown[] = [],
): Promise<Row[]> => (await db.client.query<Row>(sql, params)).rows;
const countOf = async (db: IsolatedTestDatabase, table: string, where = "true"): Promise<number> =>
  Number((await rows(db, `SELECT count(*)::int AS n FROM ${table} WHERE ${where}`))[0]?.["n"]);
async function refused<T extends Error & { code?: string }>(promise: Promise<unknown>): Promise<T> {
  try {
    await promise;
  } catch (error) {
    return error as T;
  }
  throw new Error("expected a refusal");
}
const phaseOf = async (db: IsolatedTestDatabase): Promise<string> =>
  (await readAuthorityState(db.client.pool)).phase;

interface ForeignSession {
  close(): Promise<void>;
}
/** A session on the database. `null` is an unnamed session (empty application_name). */
async function connectSession(
  db: IsolatedTestDatabase,
  name: string | null,
): Promise<ForeignSession> {
  const pool = new Pool({
    ...db.client.pool.options,
    ...(name === null ? {} : { application_name: name }),
    max: 1,
  });
  await pool.query("SELECT 1");
  if (name === null) await pool.query("SET application_name TO ''");
  return { close: () => pool.end() };
}

/** Migration 0068 fixture seam: lets a disposable test database accept a legacy-shaped row inside this transaction. */
const LEGACY_FIXTURE_SETTING = "SELECT set_config('propfirm.legacy_history_fixture','on',true)";
async function legacyQuery(
  db: IsolatedTestDatabase,
  sql: string,
  params: readonly unknown[] = [],
): Promise<void> {
  const client = await db.client.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(LEGACY_FIXTURE_SETTING);
    await client.query(sql, [...params]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

interface Holder {
  readonly client: PoolClient;
  finish(how: "COMMIT" | "ROLLBACK"): Promise<void>;
}
/** A transaction that keeps the locks of a concurrent legacy writer until finished. */
async function hold(
  db: IsolatedTestDatabase,
  sql: string,
  params: readonly unknown[] = [],
): Promise<Holder> {
  const client = await db.client.pool.connect();
  await client.query("BEGIN");
  await client.query(LEGACY_FIXTURE_SETTING);
  await client.query(sql, [...params]);
  return {
    client,
    finish: async (how) => {
      try {
        await client.query(how);
      } finally {
        client.release();
      }
    },
  };
}
/** Waits (polling an observed condition, never a timed guess) until a LOCK TABLE statement waits on a lock. */
async function waitForTableLockWaiter(db: IsolatedTestDatabase): Promise<void> {
  const limit = Date.now() + 15_000;
  for (;;) {
    const waiting = Number(
      (
        await rows(
          db,
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND pid <> pg_backend_pid()
              AND wait_event_type = 'Lock' AND state = 'active' AND query LIKE 'LOCK TABLE%'`,
        )
      )[0]?.["n"],
    );
    if (waiting >= 1) return;
    if (Date.now() > limit) throw new Error("NO_TABLE_LOCK_WAIT_OBSERVED");
    await new Promise((resolve) => setImmediate(resolve));
  }
}
/** Tracks whether a promise has settled without awaiting it. */
function track<T>(promise: Promise<T>): { settled: () => boolean; promise: Promise<T> } {
  let done = false;
  const wrapped = promise.finally(() => {
    done = true;
  });
  wrapped.catch(() => undefined);
  return { settled: () => done, promise: wrapped };
}
/** A legacy (non-rolling) renewal obligation, as a still-running old writer would insert it. */
const LEGACY_OBLIGATION_SQL = `
  INSERT INTO billing_obligations(id,subscription_id,purpose,period_start,period_end,deadline,amount,commission_basis,state,idempotency_key,created_at,updated_at)
  SELECT gen_random_uuid(), s.id, 'SUBSCRIPTION_RENEWAL', s.paid_through + interval '14 days', s.paid_through + interval '21 days',
         s.paid_through + interval '14 days', 9, 9, 'DUE', 'late-' || gen_random_uuid()::text, now(), now()
    FROM weekly_subscriptions s WHERE s.id = $1`;

async function freezeAdopt(
  db: IsolatedTestDatabase,
): Promise<{ sha: string; manifest: Awaited<ReturnType<typeof buildAdoptionManifest>> }> {
  await setDatabaseRiskClock(db, ADOPTION_NOW);
  await freezeRollingAuthority(db.client.pool);
  const manifest = await buildAdoptionManifest(db.client.pool);
  await applyAdoption(db.client.pool, manifest, { expectedSha: manifest.manifestSha256 });
  return { sha: manifest.manifestSha256, manifest };
}

// ---------------------------------------------------------------------------------------------
// H1: the session fence
// ---------------------------------------------------------------------------------------------

describe("H1 session fence (fence database)", () => {
  let db: IsolatedTestDatabase;
  let sha = "";
  beforeAll(async () => {
    db = await newDatabase();
    await plantLegacyAccount(db, { key: "a", createdAt: new Date("2026-11-09T08:00:00.000Z") });
    await setDatabaseRiskClock(db, ADOPTION_NOW);
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  const freezeFailures = async (
    options?: Parameters<typeof freezeRollingAuthority>[1],
  ): Promise<string[]> => {
    const error = await refused<RollingAuthorityRefusedError>(
      freezeRollingAuthority(db.client.pool, options),
    );
    expect(error.code).toBe("FREEZE_ACTIVE_SESSIONS");
    expect(await phaseOf(db)).toBe("PREPARING");
    return [...error.failures];
  };

  it("refuses to freeze with an unnamed session, which the old name filter could not see", async () => {
    const session = await connectSession(db, null);
    try {
      expect(await freezeFailures()).toEqual(["session (unnamed)"]);
    } finally {
      await session.close();
    }
  });

  it("refuses a runtime-named session and reports every distinct name in code-unit order", async () => {
    const named = await connectSession(db, "prop-venturas-api");
    const unnamed = await connectSession(db, null);
    const tool = await connectSession(db, "psql");
    try {
      expect(await freezeFailures()).toEqual([
        "session (unnamed)",
        "session prop-venturas-api",
        "session psql",
      ]);
    } finally {
      await Promise.all([named.close(), unnamed.close(), tool.close()]);
    }
  });

  it("never counts the runner's own sessions, another database's sessions or the caller", async () => {
    const runnerSibling = await connectSession(db, ROLLING_ADOPTION_RUNNER_APPLICATION_NAME);
    const other = await newDatabase();
    const otherSession = await connectSession(other, "prop-venturas-worker");
    try {
      expect(await readForeignApplicationSessions(db.client.pool)).toEqual([]);
    } finally {
      await runnerSibling.close();
      await otherSession.close();
      await other.close();
      await other.destroy();
    }
  });

  it("lets the operator vouch for a named maintenance session and nothing else", async () => {
    const tool = await connectSession(db, "psql");
    const api = await connectSession(db, "prop-venturas-api");
    try {
      expect(await freezeFailures({ allowedApplicationNames: ["psql"] })).toEqual([
        "session prop-venturas-api",
      ]);
      await api.close();
      const frozen = await freezeRollingAuthority(db.client.pool, {
        allowedApplicationNames: ["psql"],
      });
      expect(frozen.state.phase).toBe("FROZEN");
      await abortFreeze(db.client.pool);
    } finally {
      await tool.close();
      await api.close().catch(() => undefined);
    }
    await expect(
      freezeRollingAuthority(db.client.pool, { allowedApplicationNames: [""] }),
    ).rejects.toThrow("must not be empty");
  });

  it("refuses to freeze while the Engine single-owner advisory lock is held, even by a runner-named session", async () => {
    const owner = await db.client.pool.connect();
    try {
      await owner.query(
        "SELECT pg_advisory_lock(hashtext(current_database()), hashtext('propfirm-v2-single-engine-owner'))",
      );
      expect(await freezeFailures()).toEqual(["the Engine single-owner lock is held"]);
    } finally {
      await owner.query(
        "SELECT pg_advisory_unlock(hashtext(current_database()), hashtext('propfirm-v2-single-engine-owner'))",
      );
      owner.release();
    }
  });

  it("applies the same fence to activation, for unnamed and named sessions and the Engine lock", async () => {
    ({ sha } = await freezeAdopt(db));
    expect(await phaseOf(db)).toBe("FROZEN");
    const activationFailures = async (): Promise<string[]> => {
      const error = await refused<RollingAuthorityRefusedError>(
        activateRollingAuthority(db.client.pool, { expectedManifestSha256: sha }),
      );
      expect(error.code).toBe("ACTIVATION_ACTIVE_SESSIONS");
      expect(await phaseOf(db)).toBe("FROZEN");
      return [...error.failures];
    };
    const unnamed = await connectSession(db, null);
    try {
      expect(await activationFailures()).toEqual(["session (unnamed)"]);
    } finally {
      await unnamed.close();
    }
    const named = await connectSession(db, "prop-venturas-api");
    try {
      expect(await activationFailures()).toEqual(["session prop-venturas-api"]);
    } finally {
      await named.close();
    }
    const owner = await db.client.pool.connect();
    try {
      await owner.query(
        "SELECT pg_advisory_lock(hashtext(current_database()), hashtext('propfirm-v2-single-engine-owner'))",
      );
      expect(await activationFailures()).toEqual(["the Engine single-owner lock is held"]);
    } finally {
      await owner.query(
        "SELECT pg_advisory_unlock(hashtext(current_database()), hashtext('propfirm-v2-single-engine-owner'))",
      );
      owner.release();
    }
    expect(await countOf(db, "outbox_messages", "event_type = 'RollingAuthorityActivated'")).toBe(
      0,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// M1: lock first, then read
// ---------------------------------------------------------------------------------------------

describe("M1 cutover table locks (lock database)", () => {
  let db: IsolatedTestDatabase;
  let a: LegacyAccountFixture;
  let b: LegacyAccountFixture;
  beforeAll(async () => {
    db = await newDatabase();
    a = await plantLegacyAccount(db, { key: "a", createdAt: new Date("2026-11-09T08:00:00.000Z") });
    b = await plantLegacyAccount(db, { key: "b", createdAt: new Date("2026-11-09T09:00:00.000Z") });
    await setDatabaseRiskClock(db, ADOPTION_NOW);
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  it("locks exactly the review's eight tables, and they all exist", async () => {
    expect([...ROLLING_CUTOVER_LOCKED_TABLES]).toEqual([
      "billing_obligations",
      "payments",
      "weekly_subscriptions",
      "billing_periods",
      "risk_breaches",
      "orders",
      "trade_executions",
      "payout_requests",
    ]);
    for (const table of ROLLING_CUTOVER_LOCKED_TABLES)
      expect(
        (await rows(db, "SELECT to_regclass($1)::text AS name", [`public.${table}`]))[0]?.["name"],
      ).toBe(table);
  });

  it("rejects a malformed lock timeout before touching anything", async () => {
    for (const lockTimeoutMilliseconds of [0, -1, 1.5, Number.NaN])
      await expect(
        freezeRollingAuthority(db.client.pool, { lockTimeoutMilliseconds }),
      ).rejects.toThrow("positive safe integer");
    expect(await phaseOf(db)).toBe("PREPARING");
  });

  it("freeze refuses with FREEZE_LOCK_TIMEOUT when a writer holds a locked table, and changes nothing", async () => {
    // Holds ROW EXCLUSIVE on orders (what an old Engine insert holds) without changing a row.
    const holder = await hold(db, "UPDATE orders SET status = status WHERE false");
    try {
      const error = await refused<RollingAuthorityRefusedError>(
        freezeRollingAuthority(db.client.pool, { lockTimeoutMilliseconds: 200 }),
      );
      expect(error.code).toBe("FREEZE_LOCK_TIMEOUT");
    } finally {
      await holder.finish("ROLLBACK");
    }
    const state = await readAuthorityState(db.client.pool);
    expect(state.phase).toBe("PREPARING");
    expect(state.watermark).toBeNull();
  });

  it("freeze waits for an in-flight legacy writer and its watermark includes the committed row", async () => {
    const before = await countOf(db, "billing_obligations");
    const holder = await hold(db, LEGACY_OBLIGATION_SQL, [a.subscriptionId]);
    const freezing = track(freezeRollingAuthority(db.client.pool));
    await waitForTableLockWaiter(db);
    expect(freezing.settled()).toBe(false);
    await holder.finish("COMMIT");
    const frozen = await freezing.promise;
    expect(await countOf(db, "billing_obligations")).toBe(before + 1);
    // A snapshot taken before the lock would have counted `before` and the later verification would fail forever.
    expect(frozen.watermark.tables["billing_obligations"]?.rows).toBe(before + 1);
    expect(frozen.state.phase).toBe("FROZEN");
  });

  it("activation refuses with ACTIVATION_LOCK_TIMEOUT when a writer holds a locked table", async () => {
    const manifest = await buildAdoptionManifest(db.client.pool);
    await applyAdoption(db.client.pool, manifest, { expectedSha: manifest.manifestSha256 });
    const holder = await hold(db, "UPDATE payments SET status = status WHERE false");
    try {
      const error = await refused<RollingAuthorityRefusedError>(
        activateRollingAuthority(db.client.pool, {
          expectedManifestSha256: manifest.manifestSha256,
          lockTimeoutMilliseconds: 200,
        }),
      );
      expect(error.code).toBe("ACTIVATION_LOCK_TIMEOUT");
    } finally {
      await holder.finish("ROLLBACK");
    }
    expect(await phaseOf(db)).toBe("FROZEN");
  });

  it("activation versus a concurrent legacy obligation insert: activation waits, sees the commit and refuses", async () => {
    const manifest = await buildAdoptionManifest(db.client.pool);
    const holder = await hold(db, LEGACY_OBLIGATION_SQL, [b.subscriptionId]);
    const activating = track(
      activateRollingAuthority(db.client.pool, { expectedManifestSha256: manifest.manifestSha256 }),
    );
    await waitForTableLockWaiter(db);
    expect(activating.settled()).toBe(false);
    await holder.finish("COMMIT");
    const error = await refused<RollingAuthorityRefusedError>(activating.promise);
    // A snapshot taken before the lock would not see the obligation and the generation would go LIVE with it unreviewed.
    expect(error.code).toBe("ACTIVATION_MANIFEST_MISMATCH");
    expect(await phaseOf(db)).toBe("FROZEN");
    expect(await countOf(db, "outbox_messages", "event_type = 'RollingAuthorityActivated'")).toBe(
      0,
    );
    expect(await countOf(db, "billing_obligations", "purchased_weeks IS NULL")).toBeGreaterThan(0);
  });
});

describe("M1 a repeated call on a LIVE generation never locks the running system (live database)", () => {
  let db: IsolatedTestDatabase;
  beforeAll(async () => {
    db = await newDatabase();
    await plantLegacyAccount(db, { key: "a", createdAt: new Date("2026-11-09T08:00:00.000Z") });
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  it("answers ALREADY_LIVE, FREEZE_NOT_PREPARING and the other-manifest refusal while a writer holds orders", async () => {
    const { sha } = await freezeAdopt(db);
    const live = await activateRollingAuthority(db.client.pool, { expectedManifestSha256: sha });
    expect(live.kind).toBe("ACTIVATED");
    const holder = await hold(db, "UPDATE orders SET status = status WHERE false");
    try {
      const again = await activateRollingAuthority(db.client.pool, {
        expectedManifestSha256: sha,
        lockTimeoutMilliseconds: 200,
      });
      expect(again.kind).toBe("ALREADY_LIVE");
      expect(
        (
          await refused<RollingAuthorityRefusedError>(
            freezeRollingAuthority(db.client.pool, { lockTimeoutMilliseconds: 200 }),
          )
        ).code,
      ).toBe("FREEZE_NOT_PREPARING");
      expect(
        (
          await refused<RollingAuthorityRefusedError>(
            activateRollingAuthority(db.client.pool, {
              expectedManifestSha256: "e".repeat(64),
              lockTimeoutMilliseconds: 200,
            }),
          )
        ).code,
      ).toBe("ACTIVATION_ALREADY_LIVE_OTHER_MANIFEST");
    } finally {
      await holder.finish("ROLLBACK");
    }
  });
});

// ---------------------------------------------------------------------------------------------
// M3: the preconditions the older suites did not refuse one by one
// ---------------------------------------------------------------------------------------------

describe("M3 an issued legacy obligation without payment evidence (undisposed database)", () => {
  let db: IsolatedTestDatabase;
  let obligationId = "";
  beforeAll(async () => {
    db = await newDatabase();
    const account = await plantLegacyAccount(db, {
      key: "gap",
      createdAt: new Date("2026-11-09T08:00:00.000Z"),
    });
    await legacyQuery(db, LEGACY_OBLIGATION_SQL, [account.subscriptionId]);
    obligationId = String(
      (
        await rows(
          db,
          "SELECT id::text FROM billing_obligations WHERE purchased_weeks IS NULL AND state = 'DUE'",
        )
      )[0]?.["id"],
    );
    // Issued (an invoice went out) yet no payment row exists: the disposition cannot be derived.
    await db.client.query(
      "UPDATE billing_obligations SET invoice_issued_at = now() WHERE id = $1",
      [obligationId],
    );
    await setDatabaseRiskClock(db, ADOPTION_NOW);
    await freezeRollingAuthority(db.client.pool);
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  it("adoption and the disposition writer refuse with ADOPTION_OBLIGATION_EVIDENCE_GAP and write nothing", async () => {
    const manifest = await buildAdoptionManifest(db.client.pool);
    expect(manifest.manifest.obligations).toEqual([
      expect.objectContaining({ obligationId, state: "DUE", disposition: null }),
    ]);
    const adoption = await refused<AdoptionRefusedError>(
      applyAdoption(db.client.pool, manifest, { expectedSha: manifest.manifestSha256 }),
    );
    expect(adoption.code).toBe("ADOPTION_OBLIGATION_EVIDENCE_GAP");
    const entry = manifest.manifest.obligations[0];
    if (!entry) throw new Error("obligation entry missing");
    const direct = await refused<AdoptionRefusedError>(
      writeLegacyDisposition(db.client.pool, entry, { manifestSha256: manifest.manifestSha256 }),
    );
    expect(direct.code).toBe("ADOPTION_OBLIGATION_EVIDENCE_GAP");
    expect(await countOf(db, "legacy_billing_dispositions")).toBe(0);
    expect(await countOf(db, "account_lifecycle_adoptions")).toBe(0);
  });

  it("activation refuses with ACTIVATION_OBLIGATION_UNDISPOSED naming the obligation and stays FROZEN", async () => {
    const manifest = await buildAdoptionManifest(db.client.pool);
    expect(await listUndisposedLegacyObligations(db.client.pool)).toEqual([obligationId]);
    const error = await refused<RollingAuthorityRefusedError>(
      activateRollingAuthority(db.client.pool, { expectedManifestSha256: manifest.manifestSha256 }),
    );
    expect(error.code).toBe("ACTIVATION_OBLIGATION_UNDISPOSED");
    expect(error.failures).toEqual([`obligation ${obligationId}`]);
    expect(await phaseOf(db)).toBe("FROZEN");
    expect(await countOf(db, "outbox_messages", "event_type = 'RollingAuthorityActivated'")).toBe(
      0,
    );
  });
});

describe("M3 a pending challenge review on an unmapped account (pending review database)", () => {
  let db: IsolatedTestDatabase;
  let accountId = "";
  beforeAll(async () => {
    db = await newDatabase();
    // Quarantined (no subscription) but LOCKED, so the quarantine gate passes and the review gate is what refuses.
    const pending = await plantLegacyAccount(db, {
      key: "pending",
      createdAt: new Date("2026-11-09T08:00:00.000Z"),
      weeksPaid: null,
      finalStatus: "LOCKED",
    });
    accountId = pending.accountId;
    await db.client.query(
      "UPDATE challenge_phase_attempts SET status = 'PENDING_ADMIN_REVIEW' WHERE trading_account_id = $1",
      [accountId],
    );
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  it("activation refuses with ACTIVATION_PENDING_REVIEW naming the account and stays FROZEN", async () => {
    const { sha, manifest } = await freezeAdopt(db);
    expect(manifest.review.pendingReviewAccounts).toEqual([accountId]);
    const error = await refused<RollingAuthorityRefusedError>(
      activateRollingAuthority(db.client.pool, { expectedManifestSha256: sha }),
    );
    expect(error.code).toBe("ACTIVATION_PENDING_REVIEW");
    expect(error.failures).toEqual([`account ${accountId}`]);
    expect(await phaseOf(db)).toBe("FROZEN");
  });
});

/** Fact rows of tables the pin list does not digest, planted with foreign keys and triggers skipped (disposable DB). */
async function plantFact(db: IsolatedTestDatabase, sql: string): Promise<void> {
  const client = await db.client.pool.connect();
  try {
    await client.query("SET session_replication_role = replica");
    await client.query(sql);
  } finally {
    // Always restore the role: the connection returns to the pool.
    await client.query("SET session_replication_role = origin");
    client.release();
  }
}
const FRIDAY_INTENT_SQL = `
  INSERT INTO friday_close_intents(id,position_id,trading_account_id,schedule_id,symbol,mandatory_close_at,market_close_at,state,available_at)
  VALUES(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'EURUSD','2026-11-13T21:45:00Z','2026-11-13T22:00:00Z','PENDING','2026-11-13T21:00:00Z')`;

describe("M3 each drain fact refuses the freeze (drain database)", () => {
  let db: IsolatedTestDatabase;
  let subscriptionId = "";
  beforeAll(async () => {
    db = await newDatabase();
    const account = await plantLegacyAccount(db, {
      key: "a",
      createdAt: new Date("2026-11-09T08:00:00.000Z"),
    });
    subscriptionId = String(account.subscriptionId);
    await setDatabaseRiskClock(db, ADOPTION_NOW);
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  const drainFailures = async (): Promise<string[]> => {
    const error = await refused<RollingAuthorityRefusedError>(
      freezeRollingAuthority(db.client.pool),
    );
    expect(error.code).toBe("FREEZE_DRAIN_PRECONDITION");
    expect(await phaseOf(db)).toBe("PREPARING");
    return [...error.failures];
  };

  it("lists each fact as it appears: legacy breach claim, Friday intent, news intent, news restriction, Funded activation obligation", async () => {
    await plantFact(
      db,
      `INSERT INTO risk_breaches(id,trading_account_id,lifecycle_version,breach_key,profile_type,rule_type,observed_balance,observed_equity,evidence,status,detected_at,created_at)
       VALUES(gen_random_uuid(),gen_random_uuid(),1,'drain-' || gen_random_uuid()::text,'FUNDED','FUNDED_INACTIVITY','100','100','{}'::jsonb,'CLAIMED',now(),now())`,
    );
    expect(await drainFailures()).toEqual(["1 open legacy breach claims"]);

    await plantFact(db, FRIDAY_INTENT_SQL);
    expect(await drainFailures()).toEqual([
      "1 open legacy breach claims",
      "1 legacy Friday/news duties open",
    ]);

    const restriction = randomUUID();
    await plantFact(
      db,
      `INSERT INTO funded_news_intents(id,restriction_id,position_id,available_at)
       VALUES(gen_random_uuid(),'${restriction}',gen_random_uuid(),now())`,
    );
    expect(await drainFailures()).toEqual([
      "1 open legacy breach claims",
      "2 legacy Friday/news duties open",
    ]);

    await plantFact(
      db,
      `INSERT INTO funded_news_restrictions(id,trading_account_id,revision_id,state,discovered_at)
       VALUES('${restriction}',gen_random_uuid(),gen_random_uuid(),'LOCKED',now())`,
    );
    expect(await drainFailures()).toEqual([
      "1 open legacy breach claims",
      "3 legacy Friday/news duties open",
    ]);

    await plantFact(
      db,
      // A rolling-shape obligation (the only shape FUNDED_ACTIVATION may have); guards are skipped, checks are not.
      `INSERT INTO billing_obligations(id,subscription_id,purpose,amount,commission_basis,state,idempotency_key,created_at,updated_at,
         purchased_weeks,duration_seconds,unit_price,price_version_id,commission_category,override_state,discount_source,discount_amount,request_fingerprint)
       VALUES(gen_random_uuid(),'${subscriptionId}','FUNDED_ACTIVATION',9,9,'DUE','fa-' || gen_random_uuid()::text,now(),now(),
         1,604800,9,gen_random_uuid(),'FIRST_PURCHASE','NONE','NONE',0,repeat('a',64))`,
    );
    expect(await drainFailures()).toEqual([
      "1 open legacy breach claims",
      "3 legacy Friday/news duties open",
      "1 Funded activation obligations open",
    ]);
  });
});

describe("M3 a drain fact that appears after the freeze refuses activation (activation drain database)", () => {
  let db: IsolatedTestDatabase;
  beforeAll(async () => {
    db = await newDatabase();
    await plantLegacyAccount(db, { key: "a", createdAt: new Date("2026-11-09T08:00:00.000Z") });
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  it("an open Friday close intent written after the freeze gives ACTIVATION_DRAIN_PRECONDITION and the state stays FROZEN", async () => {
    const { sha } = await freezeAdopt(db);
    await plantFact(db, FRIDAY_INTENT_SQL);
    const error = await refused<RollingAuthorityRefusedError>(
      activateRollingAuthority(db.client.pool, { expectedManifestSha256: sha }),
    );
    expect(error.code).toBe("ACTIVATION_DRAIN_PRECONDITION");
    expect(error.failures).toEqual(["1 legacy Friday/news duties open"]);
    expect(await phaseOf(db)).toBe("FROZEN");
    expect(await countOf(db, "outbox_messages", "event_type = 'RollingAuthorityActivated'")).toBe(
      0,
    );
  });
});
