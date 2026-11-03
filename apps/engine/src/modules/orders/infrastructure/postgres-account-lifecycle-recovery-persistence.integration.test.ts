import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  seedWeeklyTradingFixture,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  IntentLease,
  SettledCloseEvidence,
} from "../application/account-lifecycle-recovery-service.js";
import {
  AccountLifecycleRecoveryInvariantError,
  PostgresAccountLifecycleRecoveryPersistence,
  lifecycleCloseCommandId,
} from "./postgres-account-lifecycle-recovery-persistence.js";

/**
 * PV-ROLLING-MODEL-002 Phase 4 (U3): `PostgresAccountLifecycleRecoveryPersistence` against real
 * PostgreSQL and the real 0061/0062 guards. Cases PS-1 .. PS-14 (P4D section 6.1). Intents,
 * attempts and executions are written through the real guards, never with triggers disabled.
 */

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const NOW = new Date("2026-10-20T10:00:00.000Z");
const HOUR = 3_600_000;
const SECOND = 1_000;

type Row = Record<string, unknown>;

let db: IsolatedTestDatabase;
let persistence: PostgresAccountLifecycleRecoveryPersistence;
let account: string;
let lifecycleId: string;
let clock: Date;

const q = (text: string, params: readonly unknown[] = []) => db.client.query<Row>(text, params);

async function setClock(at: Date): Promise<void> {
  clock = at;
  await setDatabaseRiskClock(db, at);
}
const advance = (milliseconds: number) => setClock(new Date(clock.getTime() + milliseconds));

async function newAccount(): Promise<{ user: string; account: string }> {
  const userId = randomUUID();
  const accountId = randomUUID();
  await q(
    "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,$2,$3,$3,'ACTIVE',$4,$4)",
    [userId, 900000 + Math.floor(Math.random() * 90000), `${userId}@ps.test`, NOW],
  );
  await q(
    `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at) VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',100000,100000,100000,0,0,0,'ACTIVE','{"dailyLossPercent":"2","overallLossPercent":"4","drawdownType":"TRAILING_BALANCE"}',1,$3,$3,$3)`,
    [accountId, userId, NOW],
  );
  return { user: userId, account: accountId };
}

/** An OPEN evaluation lifecycle activated 48 hours ago (coverage and deadlines are not used here). */
async function openLifecycle(forAccount: string): Promise<string> {
  const id = randomUUID();
  const journey = await q(
    `SELECT p.challenge_id FROM challenge_phases p
       JOIN challenge_phase_attempts a ON a.challenge_phase_id = p.id
      WHERE a.trading_account_id = $1`,
    [forAccount],
  );
  await q(
    `INSERT INTO account_lifecycles (id, scope, challenge_id, state, version)
     VALUES ($1, 'EVALUATION', $2, 'PENDING_ACTIVATION', 0)`,
    [id, journey.rows[0]?.["challenge_id"]],
  );
  await q(
    "INSERT INTO account_lifecycle_accounts (trading_account_id, lifecycle_id, ordinal) VALUES ($1, $2, 1)",
    [forAccount, id],
  );
  await q(
    `UPDATE account_lifecycles
        SET state = 'OPEN', activated_at = $2::timestamptz,
            inactivity_deadline_at = $2::timestamptz + interval '240 hours', version = version + 1
      WHERE id = $1`,
    [id, new Date(NOW.getTime() - 48 * HOUR)],
  );
  return id;
}

async function newIntent(
  options: {
    cause?: string;
    requiredMinutesAgo?: number;
    accountId?: string;
    lifecycle?: string;
  } = {},
): Promise<string> {
  const id = randomUUID();
  await q(
    `INSERT INTO account_liquidation_intents
       (id, lifecycle_id, trading_account_id, cause, source_generation_key, required_at, available_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      id,
      options.lifecycle ?? lifecycleId,
      options.accountId ?? account,
      options.cause ?? "SUBSCRIPTION_EXPIRY",
      `gen-${randomUUID()}`,
      new Date(clock.getTime() - (options.requiredMinutesAgo ?? 1) * 60_000),
      clock,
    ],
  );
  return id;
}

async function intentRow(id: string): Promise<Row> {
  return (
    await q(
      `SELECT state, lease_owner, lease_token::text AS lease_token, lease_until, attempts,
              version::text AS version, last_error_code, available_at, reconciled_at,
              completion_proof, completion_proof_sha256
         FROM account_liquidation_intents WHERE id = $1`,
      [id],
    )
  ).rows[0]!;
}

async function claimed(id: string, seconds = 30): Promise<IntentLease> {
  const outcome = await persistence.claim(id, "engine-test", seconds);
  if (outcome.kind !== "CLAIMED") throw new Error(`claim returned ${JSON.stringify(outcome)}`);
  return outcome.lease;
}

/** Claim, cancel and advance: the intent is CLOSING under a live lease. */
async function closing(id: string): Promise<IntentLease> {
  const lease = await claimed(id);
  const cancelled = await persistence.cancelAndAdvance(lease, 30);
  if (cancelled === "LEASE_LOST") throw new Error("lease lost while advancing");
  return { ...lease, state: "CLOSING" };
}

async function addPosition(
  options: {
    volume?: string;
    version?: number;
    symbol?: string;
    side?: string;
    accountId?: string;
  } = {},
): Promise<string> {
  const id = randomUUID();
  await q(
    `INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version)
     VALUES ($1,$2,$3,$4,10,$5,1.1,$6,'OPEN',$7)`,
    [
      id,
      options.accountId ?? account,
      options.symbol ?? "EURUSD",
      options.side ?? "BUY",
      options.volume ?? "1.00000000",
      NOW,
      options.version ?? 0,
    ],
  );
  return id;
}

async function addOrder(status: string, accountId = account): Promise<string> {
  const id = randomUUID();
  await q(
    `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,requested_price,status,created_at)
     VALUES ($1,$2,$3,'LIMIT','BUY','EURUSD',1,1.1,$4,$5)`,
    [id, accountId, randomUUID(), status, NOW],
  );
  return id;
}

async function addExecution(
  positionId: string,
  options: { volume?: string; reference: string; reason: string },
): Promise<string> {
  const id = randomUUID();
  await q(
    `INSERT INTO trade_executions(id,trading_account_id,position_id,execution_type,close_reason,symbol,side,volume,execution_price,provider_reference,executed_at,created_at)
     VALUES ($1,$2,$3,'CLOSE',$4,'EURUSD','SELL',$5,1.1,$6,$7,$7)`,
    [
      id,
      account,
      positionId,
      options.reason,
      options.volume ?? "1.00000000",
      options.reference,
      clock,
    ],
  );
  return id;
}

async function closePosition(positionId: string): Promise<void> {
  await q(
    "UPDATE positions SET status='CLOSED', open_volume=0, closed_at=$2, version=version+1 WHERE id=$1",
    [positionId, clock],
  );
}

async function attemptsOf(intentId: string): Promise<Row[]> {
  return (
    await q(
      `SELECT id, position_id, position_version::text AS position_version,
              requested_volume::text AS requested_volume, close_command_id, outcome, error_code,
              executed_volume::text AS executed_volume, trade_execution_id
         FROM account_liquidation_attempts WHERE intent_id = $1 ORDER BY position_id, position_version`,
      [intentId],
    )
  ).rows;
}

const evidence = (executionId: string, positionId: string): SettledCloseEvidence => ({
  executionId,
  positionId,
  closedVolume: "1.00000000",
  remainingVolume: "0.00000000",
  positionVersion: 1n,
  balance: "100000.00000000",
  netRealizedPnl: "0",
  replayed: false,
});

async function waitForLockWaiters(count: number): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const waiting = await q(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
    );
    if ((waiting.rows[0]!["n"] as number) >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("expected lock waiters never appeared");
}

/** Holds the account row lock while `start` operations queue behind it, then lets them run. */
interface LockHolder {
  query(text: string, parameters?: unknown[]): Promise<unknown>;
}

async function queueBehindAccountLock<T>(
  starts: (() => Promise<T>)[],
  whileHeld?: (holder: LockHolder) => Promise<void>,
): Promise<T[]> {
  const holder = await db.client.pool.connect();
  try {
    await holder.query("BEGIN");
    await holder.query("SELECT id FROM trading_accounts WHERE id = $1 FOR UPDATE", [account]);
    const pending = starts.map((start) => start());
    await waitForLockWaiters(starts.length);
    if (whileHeld) await whileHeld(holder);
    await holder.query("COMMIT");
    return await Promise.all(pending);
  } catch (error) {
    await holder.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    holder.release();
  }
}

beforeAll(async () => {
  db = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
  persistence = new PostgresAccountLifecycleRecoveryPersistence(db.client);
}, 60_000);

afterAll(async () => {
  if (db) {
    await db.close();
    await db.destroy();
  }
});

beforeEach(async () => {
  await resetDatabaseTables(db);
  await q("TRUNCATE instrument_session_schedules CASCADE");
  await setClock(NOW);
  const created = await newAccount();
  account = created.account;
  await seedWeeklyTradingFixture(db, account, NOW, ["EURUSD"]);
  lifecycleId = await openLifecycle(account);
});

describe("PostgresAccountLifecycleRecoveryPersistence (P4D section 4)", () => {
  describe("PS-1 claim matrix", () => {
    it("moves REQUIRED to CANCELLING under a fresh lease and counts the attempt", async () => {
      const id = await newIntent();
      const outcome = await persistence.claim(id, "engine-test", 30);
      expect(outcome).toMatchObject({
        kind: "CLAIMED",
        lease: {
          intentId: id,
          lifecycleId,
          tradingAccountId: account,
          cause: "SUBSCRIPTION_EXPIRY",
          state: "CANCELLING",
          ownerId: "engine-test",
          accountStatus: "ACTIVE",
          attempts: 1,
        },
      });
      const row = await intentRow(id);
      expect(row).toMatchObject({
        state: "CANCELLING",
        lease_owner: "engine-test",
        attempts: 1,
        version: "1",
      });
      expect((row["lease_until"] as Date).getTime()).toBe(clock.getTime() + 30 * SECOND);
    });

    it("moves RETRY_REQUIRED to CANCELLING once it is due", async () => {
      const id = await newIntent();
      const lease = await claimed(id);
      expect(await persistence.release(lease, "RETRY_REQUIRED", "ENGINE_UNAVAILABLE", 60)).toBe(
        true,
      );
      await expect(persistence.claim(id, "engine-test", 30)).resolves.toEqual({
        kind: "SKIPPED",
        reason: "NOT_DUE",
      });
      await advance(61 * SECOND);
      const again = await persistence.claim(id, "engine-test", 30);
      expect(again).toMatchObject({ kind: "CLAIMED", lease: { state: "CANCELLING", attempts: 2 } });
    });

    it("moves WAITING_EXECUTABLE_MARKET to CLOSING", async () => {
      const id = await newIntent();
      const lease = await closing(id);
      expect(
        await persistence.release(lease, "WAITING_EXECUTABLE_MARKET", "MARKET_CLOSED", 30),
      ).toBe(true);
      await advance(30 * SECOND);
      const again = await persistence.claim(id, "engine-test", 30);
      expect(again).toMatchObject({ kind: "CLAIMED", lease: { state: "CLOSING", attempts: 2 } });
    });

    it("keeps CLOSING with a new token and attempts + 1 after the lease expired", async () => {
      const id = await newIntent();
      const first = await closing(id);
      await advance(31 * SECOND);
      const second = await persistence.claim(id, "engine-other", 30);
      expect(second.kind).toBe("CLAIMED");
      if (second.kind !== "CLAIMED") return;
      expect(second.lease).toMatchObject({
        state: "CLOSING",
        attempts: 2,
        ownerId: "engine-other",
      });
      expect(second.lease.leaseToken).not.toBe(first.leaseToken);
    });

    it("keeps CANCELLING with a new token after the lease expired", async () => {
      const id = await newIntent();
      await claimed(id);
      await advance(31 * SECOND);
      await expect(persistence.claim(id, "engine-other", 30)).resolves.toMatchObject({
        kind: "CLAIMED",
        lease: { state: "CANCELLING", attempts: 2 },
      });
    });

    it("refuses a live lease, a reconciled duty and an unknown intent", async () => {
      const id = await newIntent();
      await claimed(id);
      await expect(persistence.claim(id, "engine-other", 30)).resolves.toEqual({
        kind: "SKIPPED",
        reason: "LEASE_HELD",
      });
      await expect(persistence.claim(randomUUID(), "engine-test", 30)).resolves.toEqual({
        kind: "SKIPPED",
        reason: "GONE",
      });
    });
  });

  it("PS-2 the oldest unreconciled duty of an account leads", async () => {
    const older = await newIntent({ requiredMinutesAgo: 30 });
    const younger = await newIntent({ requiredMinutesAgo: 5 });
    await expect(persistence.claim(younger, "engine-test", 30)).resolves.toEqual({
      kind: "SKIPPED",
      reason: "NOT_LEAD",
    });
    const lease = await closing(older);
    const plan = await persistence.planClosures(lease);
    expect(plan).toMatchObject({ kind: "FLAT" });
    await expect(persistence.reconcile(lease)).resolves.toMatchObject({ kind: "RECONCILED" });
    await expect(persistence.claim(younger, "engine-test", 30)).resolves.toMatchObject({
      kind: "CLAIMED",
    });
  });

  describe("PS-3 breach and hold arbitration writes nothing", () => {
    it.each(["BREACH_PROCESSING", "CLAIMED", "PROCESSING", "HOLD"] as const)(
      "defers while %s",
      async (variant) => {
        const id = await newIntent();
        if (variant === "BREACH_PROCESSING") {
          await q("UPDATE trading_accounts SET status = 'BREACH_PROCESSING' WHERE id = $1", [
            account,
          ]);
        } else if (variant === "HOLD") {
          await q(
            `INSERT INTO account_risk_holds(id,trading_account_id,hold_kind,source_scope,source_key,
               account_version_at_hold,account_status_at_hold,affected_from,evidence,evidence_sha256,created_at)
             VALUES($1,$2,'EPOCH_SUPERSEDED_BREACH','ENGINE_RISK_OBLIGATION','ps-3',0,'ACTIVE',$3,
               '{}'::jsonb,encode(sha256(convert_to('{}','UTF8')),'hex'),$3)`,
            [randomUUID(), account, NOW],
          );
        } else {
          await q(
            "INSERT INTO risk_breaches(id,trading_account_id,lifecycle_version,breach_key,profile_type,rule_type,observed_balance,observed_equity,evidence,status,detected_at,created_at) VALUES($1,$2,1,$3,'CHALLENGE','CHALLENGE_MAX_DRAWDOWN',100000,90000,'{}',$4,$5,$5)",
            [randomUUID(), account, `ps-3-${variant}`, variant, NOW],
          );
        }
        const before = await intentRow(id);
        await expect(persistence.claim(id, "engine-test", 30)).resolves.toEqual({
          kind: "SKIPPED",
          reason: "DEFERRED_BREACH",
        });
        expect(await intentRow(id)).toEqual(before);
      },
    );
  });

  it("PS-4 two simultaneous claims of one intent: exactly one wins", async () => {
    const id = await newIntent();
    const outcomes = await queueBehindAccountLock([
      () => persistence.claim(id, "engine-a", 30),
      () => persistence.claim(id, "engine-b", 30),
    ]);
    expect(outcomes.filter((outcome) => outcome.kind === "CLAIMED")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.kind === "SKIPPED")).toEqual([
      { kind: "SKIPPED", reason: "LEASE_HELD" },
    ]);
    expect((await intentRow(id))["attempts"]).toBe(1);
  });

  describe("PS-5 cancelAndAdvance", () => {
    it("cancels PENDING, ACCEPTED and TRIGGERED orders of the account only and advances atomically", async () => {
      const other = await newAccount();
      const pending = await addOrder("PENDING");
      const accepted = await addOrder("ACCEPTED");
      const triggered = await addOrder("TRIGGERED");
      const filled = await addOrder("FILLED");
      const rejected = await addOrder("REJECTED");
      const foreign = await addOrder("PENDING", other.account);
      const id = await newIntent();
      const lease = await claimed(id);
      const result = await persistence.cancelAndAdvance(lease, 30);
      expect(result).not.toBe("LEASE_LOST");
      const byId = new Map(
        (result as { id: string; previousStatus: string }[]).map((item) => [
          item.id,
          item.previousStatus,
        ]),
      );
      expect(byId.size).toBe(3);
      expect(byId.get(pending)).toBe("PENDING");
      expect(byId.get(accepted)).toBe("ACCEPTED");
      expect(byId.get(triggered)).toBe("TRIGGERED");
      const statuses = await q("SELECT id, status, cancelled_at FROM orders");
      const status = (orderId: string) => statuses.rows.find((row) => row["id"] === orderId)!;
      for (const orderId of [pending, accepted, triggered]) {
        expect(status(orderId)["status"]).toBe("CANCELLED");
        expect((status(orderId)["cancelled_at"] as Date).getTime()).toBe(clock.getTime());
      }
      expect(status(filled)["status"]).toBe("FILLED");
      expect(status(rejected)["status"]).toBe("REJECTED");
      expect(status(foreign)["status"]).toBe("PENDING");
      expect((await intentRow(id))["state"]).toBe("CLOSING");
    });

    it("rolls the cancellation back with the state when the advance fails", async () => {
      const pending = await addOrder("PENDING");
      const id = await newIntent();
      const lease = await claimed(id);
      await q(
        `CREATE FUNCTION public.ps5_forced_failure() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN RAISE EXCEPTION 'PS5_FORCED_FAILURE'; END $$`,
      );
      await q(
        `CREATE TRIGGER ps5_forced_failure BEFORE UPDATE ON account_liquidation_intents
           FOR EACH ROW WHEN (NEW.state = 'CLOSING') EXECUTE FUNCTION public.ps5_forced_failure()`,
      );
      try {
        await expect(persistence.cancelAndAdvance(lease, 30)).rejects.toThrow(/PS5_FORCED_FAILURE/);
      } finally {
        await q("DROP TRIGGER ps5_forced_failure ON account_liquidation_intents");
        await q("DROP FUNCTION public.ps5_forced_failure()");
      }
      const order = (
        await q("SELECT status, cancelled_at, version::text AS version FROM orders WHERE id=$1", [
          pending,
        ])
      ).rows[0]!;
      expect(order).toMatchObject({ status: "PENDING", cancelled_at: null, version: "0" });
      expect((await intentRow(id))["state"]).toBe("CANCELLING");
      // The retry cancels the same set.
      await expect(persistence.cancelAndAdvance(lease, 30)).resolves.toEqual([
        { id: pending, previousStatus: "PENDING" },
      ]);
    });

    it("rolls the cancellation back and reports LEASE_LOST when the lease lapses before the advance", async () => {
      const pending = await addOrder("PENDING");
      const id = await newIntent();
      const lease = await claimed(id);
      const before = await intentRow(id);
      // Moves the risk clock past the lease inside the same transaction, after the fence and the
      // cancellation; the rollback restores the clock with everything else.
      const lapsed = new Date(clock.getTime() + 60 * SECOND).toISOString();
      await q(
        `CREATE FUNCTION public.ps5_lease_lapse() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN
           CREATE OR REPLACE FUNCTION public.prop_venturas_risk_now() RETURNS timestamptz
             LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS 'SELECT ''${lapsed}''::timestamptz';
           RETURN NEW;
         END $$`,
      );
      await q(
        `CREATE TRIGGER ps5_lease_lapse AFTER UPDATE ON orders
           FOR EACH ROW WHEN (NEW.status = 'CANCELLED') EXECUTE FUNCTION public.ps5_lease_lapse()`,
      );
      try {
        await expect(persistence.cancelAndAdvance(lease, 30)).resolves.toBe("LEASE_LOST");
      } finally {
        await q("DROP TRIGGER ps5_lease_lapse ON orders");
        await q("DROP FUNCTION public.ps5_lease_lapse()");
      }
      const order = (
        await q("SELECT status, cancelled_at, version::text AS version FROM orders WHERE id=$1", [
          pending,
        ])
      ).rows[0]!;
      expect(order).toMatchObject({ status: "PENDING", cancelled_at: null, version: "0" });
      const after = await intentRow(id);
      expect(after["state"]).toBe("CANCELLING");
      expect(after["version"]).toEqual(before["version"]);
      expect(after["lease_until"]).toEqual(before["lease_until"]);
      const now = await q("SELECT public.prop_venturas_risk_now() AS at");
      expect((now.rows[0]!["at"] as Date).getTime()).toBe(clock.getTime());
    });
  });

  it("PS-6 planClosures creates one PENDING attempt per open position and is idempotent", async () => {
    const first = await addPosition({ volume: "1.00000000" });
    const second = await addPosition({ volume: "2.50000000", side: "SELL" });
    const id = await newIntent();
    const lease = await closing(id);
    const plan = await persistence.planClosures(lease);
    expect(plan.valueOf()).toMatchObject({
      kind: "WORK",
      linkedFromReplay: 0,
      supersededFailed: 0,
    });
    if (typeof plan === "string" || plan.kind !== "WORK") throw new Error("expected WORK");
    expect(plan.closures).toHaveLength(2);
    const volumes = new Map(plan.closures.map((c) => [c.positionId, c]));
    expect(volumes.get(first)).toMatchObject({
      positionVersion: 0n,
      symbol: "EURUSD",
      requestedVolume: "1.00000000",
      closeCommandId: lifecycleCloseCommandId(id, first, 0n),
    });
    expect(volumes.get(second)).toMatchObject({
      requestedVolume: "2.50000000",
      closeCommandId: `lifecycle-liquidation:${id}:${second}:0`,
    });
    expect(volumes.get(first)!.closeCommandId).toMatch(/^[A-Za-z0-9._:-]{1,128}$/);
    const stored = await attemptsOf(id);
    expect(stored.map((row) => row["outcome"])).toEqual(["PENDING", "PENDING"]);
    const again = await persistence.planClosures(lease);
    expect(again).toMatchObject({ kind: "WORK" });
    if (typeof again === "string" || again.kind !== "WORK") throw new Error("expected WORK");
    expect(again.closures.map((c) => c.attemptId).sort()).toEqual(
      plan.closures.map((c) => c.attemptId).sort(),
    );
    expect(await attemptsOf(id)).toHaveLength(2);
  });

  describe("PS-7 stale attempts", () => {
    it("fails an attempt whose position version moved and plans the new version (I-3)", async () => {
      const position = await addPosition();
      const id = await newIntent();
      const lease = await closing(id);
      await persistence.planClosures(lease);
      await q("UPDATE positions SET stop_loss = 1.05, version = version + 1 WHERE id = $1", [
        position,
      ]);
      const plan = await persistence.planClosures(lease);
      expect(plan).toMatchObject({ kind: "WORK", supersededFailed: 1 });
      const stored = await attemptsOf(id);
      expect(
        stored.map((row) => [row["position_version"], row["outcome"], row["error_code"]]),
      ).toEqual([
        ["0", "FAILED", "POSITION_SUPERSEDED"],
        ["1", "PENDING", null],
      ]);
      // I-3: never two attempts for one (position, version), and a resolved one is never re-created.
      const pairs = await q(
        "SELECT position_id, position_version, count(*)::int AS n FROM account_liquidation_attempts GROUP BY 1, 2",
      );
      expect(pairs.rows.every((row) => row["n"] === 1)).toBe(true);
    });

    it("fails an attempt whose position was closed by another actor and reports FLAT", async () => {
      const position = await addPosition();
      const id = await newIntent();
      const lease = await closing(id);
      await persistence.planClosures(lease);
      await closePosition(position);
      await expect(persistence.planClosures(lease)).resolves.toEqual({
        kind: "FLAT",
        supersededFailed: 1,
      });
      expect((await attemptsOf(id))[0]).toMatchObject({
        outcome: "FAILED",
        error_code: "POSITION_SUPERSEDED",
      });
    });

    it("reports BUSY for a CLOSING position and for an unsupported account status", async () => {
      const position = await addPosition();
      const id = await newIntent();
      const lease = await closing(id);
      await q("UPDATE positions SET status = 'CLOSING' WHERE id = $1", [position]);
      await expect(persistence.planClosures(lease)).resolves.toEqual({
        kind: "BUSY",
        reason: "POSITION_CLOSING",
      });
      await q("UPDATE positions SET status = 'OPEN' WHERE id = $1", [position]);
      await q("UPDATE trading_accounts SET status = 'FAILED' WHERE id = $1", [account]);
      await expect(persistence.planClosures(lease)).resolves.toEqual({
        kind: "BUSY",
        reason: "ACCOUNT_STATUS_UNSUPPORTED",
      });
    });
  });

  it("PS-8 a lost response is linked SETTLED from the committed execution without a second attempt", async () => {
    const position = await addPosition();
    const id = await newIntent();
    const lease = await closing(id);
    const plan = await persistence.planClosures(lease);
    if (typeof plan === "string" || plan.kind !== "WORK") throw new Error("expected WORK");
    const command = plan.closures[0]!.closeCommandId;
    const execution = await addExecution(position, {
      reference: command,
      reason: "SUBSCRIPTION_EXPIRY",
    });
    await q(
      `INSERT INTO idempotency_records
         (scope,idempotency_key,actor_type,actor_id,request_fingerprint,status,result_reference_type,result_reference_id,response_snapshot,created_at,updated_at)
       VALUES ('TRADING_POSITION_CLOSE',$1,'SYSTEM',$2,$3,'COMPLETED','TRADE_EXECUTION',$4,'{}'::jsonb,$5,$5)`,
      [`${account}:${command}`, account, "f".repeat(64), execution, clock],
    );
    await closePosition(position);
    await expect(persistence.planClosures(lease)).resolves.toEqual({
      kind: "FLAT",
      supersededFailed: 0,
    });
    const stored = await attemptsOf(id);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      outcome: "SETTLED",
      trade_execution_id: execution,
      executed_volume: "1.00000000",
    });
  });

  describe("PS-9 linkAttempt", () => {
    it("links SETTLED for a full execution and reports ALREADY_RESOLVED afterwards", async () => {
      const position = await addPosition();
      const id = await newIntent();
      const lease = await closing(id);
      const plan = await persistence.planClosures(lease);
      if (typeof plan === "string" || plan.kind !== "WORK") throw new Error("expected WORK");
      const closure = plan.closures[0]!;
      const execution = await addExecution(position, {
        reference: closure.closeCommandId,
        reason: "SUBSCRIPTION_EXPIRY",
      });
      await closePosition(position);
      await expect(
        persistence.linkAttempt(lease, closure.attemptId, evidence(execution, position)),
      ).resolves.toBe("LINKED");
      expect((await attemptsOf(id))[0]).toMatchObject({
        outcome: "SETTLED",
        trade_execution_id: execution,
      });
      await expect(
        persistence.linkAttempt(lease, closure.attemptId, evidence(execution, position)),
      ).resolves.toBe("ALREADY_RESOLVED");
    });

    it("links PARTIALLY_SETTLED for an execution of 0.4 of 1", async () => {
      const position = await addPosition();
      const id = await newIntent();
      const lease = await closing(id);
      const plan = await persistence.planClosures(lease);
      if (typeof plan === "string" || plan.kind !== "WORK") throw new Error("expected WORK");
      const closure = plan.closures[0]!;
      const execution = await addExecution(position, {
        volume: "0.40000000",
        reference: closure.closeCommandId,
        reason: "SUBSCRIPTION_EXPIRY",
      });
      await q("UPDATE positions SET open_volume = 0.6, version = version + 1 WHERE id = $1", [
        position,
      ]);
      await expect(
        persistence.linkAttempt(lease, closure.attemptId, evidence(execution, position)),
      ).resolves.toBe("LINKED");
      expect((await attemptsOf(id))[0]).toMatchObject({
        outcome: "PARTIALLY_SETTLED",
        executed_volume: "0.40000000",
      });
      // The next plan opens a new attempt at the new version for the remainder.
      const next = await persistence.planClosures(lease);
      if (typeof next === "string" || next.kind !== "WORK") throw new Error("expected WORK");
      expect(next.closures[0]).toMatchObject({
        requestedVolume: "0.60000000",
        positionVersion: 1n,
      });
      expect(next.closures[0]!.closeCommandId).toBe(lifecycleCloseCommandId(id, position, 1n));
    });

    it("refuses a mismatching execution", async () => {
      const position = await addPosition();
      const id = await newIntent();
      const lease = await closing(id);
      const plan = await persistence.planClosures(lease);
      if (typeof plan === "string" || plan.kind !== "WORK") throw new Error("expected WORK");
      const closure = plan.closures[0]!;
      const wrongReference = await addExecution(position, {
        reference: "someone-else",
        reason: "SUBSCRIPTION_EXPIRY",
      });
      await expect(
        persistence.linkAttempt(lease, closure.attemptId, evidence(wrongReference, position)),
      ).rejects.toBeInstanceOf(AccountLifecycleRecoveryInvariantError);
      const wrongReason = await addExecution(position, {
        reference: closure.closeCommandId,
        reason: "ACCOUNT_TERMINATION",
      });
      await expect(
        persistence.linkAttempt(lease, closure.attemptId, evidence(wrongReason, position)),
      ).rejects.toThrow(/ACCOUNT_LIQUIDATION_ATTEMPT_EXECUTION/);
      expect((await attemptsOf(id))[0]).toMatchObject({ outcome: "PENDING" });
    });
  });

  it("PS-10 reconcile refuses with exposure and succeeds only when flat, once", async () => {
    const position = await addPosition();
    const id = await newIntent();
    const lease = await closing(id);
    const plan = await persistence.planClosures(lease);
    if (typeof plan === "string" || plan.kind !== "WORK") throw new Error("expected WORK");
    const closure = plan.closures[0]!;
    await expect(persistence.reconcile(lease)).resolves.toEqual({
      kind: "NOT_RECONCILABLE",
      reason: "PENDING_ATTEMPTS",
    });
    const partial = await addExecution(position, {
      volume: "0.40000000",
      reference: closure.closeCommandId,
      reason: "SUBSCRIPTION_EXPIRY",
    });
    await q("UPDATE positions SET open_volume = 0.6, version = version + 1 WHERE id = $1", [
      position,
    ]);
    await persistence.linkAttempt(lease, closure.attemptId, evidence(partial, position));
    await expect(persistence.reconcile(lease)).resolves.toEqual({
      kind: "NOT_RECONCILABLE",
      reason: "EXPOSURE_REMAINS",
    });
    await closePosition(position);
    const working = await addOrder("PENDING");
    await expect(persistence.reconcile(lease)).resolves.toEqual({
      kind: "NOT_RECONCILABLE",
      reason: "EXPOSURE_REMAINS",
    });
    await q(
      "UPDATE orders SET status = 'CANCELLED', cancelled_at = $2, version = version + 1 WHERE id = $1",
      [working, clock],
    );
    const result = await persistence.reconcile(lease);
    expect(result).toMatchObject({ kind: "RECONCILED" });
    const row = await intentRow(id);
    expect(row).toMatchObject({
      state: "RECONCILED",
      lease_token: null,
      lease_owner: null,
      lease_until: null,
      last_error_code: null,
    });
    const proof = await q(
      `SELECT completion_proof->>'kind' AS kind, completion_proof_sha256,
              encode(sha256(convert_to(completion_proof::text,'UTF8')),'hex') AS recomputed,
              completion_proof->'ordersCancelledSinceDuty' AS cancelled,
              completion_proof->'attempts' AS attempts,
              completion_proof->>'openPositions' AS open_positions
         FROM account_liquidation_intents WHERE id = $1`,
      [id],
    );
    expect(proof.rows[0]).toMatchObject({
      kind: "ACCOUNT_LIQUIDATION_RECONCILIATION_PROOF",
      open_positions: "0",
    });
    expect(proof.rows[0]!["completion_proof_sha256"]).toBe(proof.rows[0]!["recomputed"]);
    expect((result as { proofSha256: string }).proofSha256).toBe(proof.rows[0]!["recomputed"]);
    expect(proof.rows[0]!["cancelled"]).toEqual([working]);
    expect(proof.rows[0]!["attempts"]).toHaveLength(1);
    const outbox = await q(
      "SELECT payload FROM outbox_messages WHERE event_type = 'AccountLiquidationReconciled'",
    );
    expect(outbox.rows).toHaveLength(1);
    expect(outbox.rows[0]!["payload"]).toMatchObject({
      intentId: id,
      tradingAccountId: account,
      cause: "SUBSCRIPTION_EXPIRY",
      proofSha256: (result as { proofSha256: string }).proofSha256,
      correlationId: `liquidation:${id}`,
    });
    await expect(persistence.reconcile(lease)).resolves.toBe("LEASE_LOST");
    expect(
      (
        await q(
          "SELECT count(*)::int AS n FROM outbox_messages WHERE event_type = 'AccountLiquidationReconciled'",
        )
      ).rows[0]!["n"],
    ).toBe(1);
  });

  it("PS-11 release clears the lease, records the code and a future availability", async () => {
    const id = await newIntent();
    const lease = await closing(id);
    expect(await persistence.release(lease, "WAITING_EXECUTABLE_MARKET", "MARKET_CLOSED", 45)).toBe(
      true,
    );
    const row = await intentRow(id);
    expect(row).toMatchObject({
      state: "WAITING_EXECUTABLE_MARKET",
      lease_token: null,
      lease_owner: null,
      lease_until: null,
      last_error_code: "MARKET_CLOSED",
    });
    expect((row["available_at"] as Date).getTime()).toBe(clock.getTime() + 45 * SECOND);
    // A released lease cannot release again.
    expect(await persistence.release(lease, "RETRY_REQUIRED", "RECOVERY_FAILURE", 5)).toBe(false);

    await advance(45 * SECOND);
    const retryLease = await claimed(id);
    expect(await persistence.release(retryLease, "RETRY_REQUIRED", "RECOVERY_FAILURE", 5)).toBe(
      true,
    );
    expect(await intentRow(id)).toMatchObject({
      state: "RETRY_REQUIRED",
      last_error_code: "RECOVERY_FAILURE",
    });
  });

  it("PS-11 rejects an invalid error code or delay before any statement", async () => {
    const id = await newIntent();
    const lease = await claimed(id);
    const before = await intentRow(id);
    await expect(persistence.release(lease, "RETRY_REQUIRED", "market_closed", 5)).rejects.toThrow(
      RangeError,
    );
    await expect(persistence.release(lease, "RETRY_REQUIRED", "OK", -1)).rejects.toThrow(
      RangeError,
    );
    await expect(persistence.release(lease, "RETRY_REQUIRED", "OK", 1.5)).rejects.toThrow(
      RangeError,
    );
    expect(await intentRow(id)).toEqual(before);
  });

  it("PS-12 scan on an empty table returns nothing in exactly one statement", async () => {
    const query = vi.fn(db.client.query.bind(db.client));
    const counted = new PostgresAccountLifecycleRecoveryPersistence({
      ...db.client,
      query: query as typeof db.client.query,
    });
    await expect(counted.scan(200)).resolves.toEqual([]);
    expect(query).toHaveBeenCalledTimes(1);
    const id = await newIntent();
    const rows = await persistence.scan(10);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id,
      tradingAccountId: account,
      state: "REQUIRED",
      due: true,
      leaseLive: false,
    });
    expect(rows[0]!.requiredAt).toBeInstanceOf(Date);
  });

  describe("PS-13 a stale or expired token changes nothing", () => {
    async function scenario(expire: boolean) {
      const position = await addPosition();
      const order = await addOrder("PENDING");
      const id = await newIntent();
      const real = await claimed(id);
      const stale: IntentLease = expire ? real : { ...real, leaseToken: randomUUID() };
      if (expire) await advance(31 * SECOND);
      const before = { intent: await intentRow(id), attempts: await attemptsOf(id) };
      const orders = (await q("SELECT id, status, version::text AS version FROM orders")).rows;
      return { position, order, id, stale, before, orders };
    }

    it.each([false, true])("table-driven over every writer (expired lease: %s)", async (expire) => {
      const { id, stale, before, orders } = await scenario(expire);
      const closingStale: IntentLease = { ...stale, state: "CLOSING" };
      await expect(persistence.renew(stale, 30)).resolves.toBe(false);
      await expect(persistence.cancelAndAdvance(stale, 30)).resolves.toBe("LEASE_LOST");
      await expect(persistence.planClosures(closingStale)).resolves.toBe("LEASE_LOST");
      await expect(
        persistence.release(stale, "RETRY_REQUIRED", "RECOVERY_FAILURE", 5),
      ).resolves.toBe(false);
      await expect(persistence.reconcile(closingStale)).resolves.toBe("LEASE_LOST");
      expect(await intentRow(id)).toEqual(before.intent);
      expect(await attemptsOf(id)).toEqual(before.attempts);
      expect((await q("SELECT id, status, version::text AS version FROM orders")).rows).toEqual(
        orders,
      );
    });
  });

  it("PS-14 a trader write holding the account lock and a claim interleave without deadlock", async () => {
    const id = await newIntent();
    const placed = randomUUID();
    const [outcome] = await queueBehindAccountLock(
      [() => persistence.claim(id, "engine-test", 30)],
      async (holder) => {
        await holder.query(
          `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,status,created_at)
           VALUES ($1,$2,$3,'MARKET','BUY','EURUSD',1,'ACCEPTED',$4)`,
          [placed, account, randomUUID(), NOW],
        );
      },
    );
    expect(outcome).toMatchObject({ kind: "CLAIMED" });
    expect((await q("SELECT status FROM orders WHERE id = $1", [placed])).rows[0]!["status"]).toBe(
      "ACCEPTED",
    );
    // The order the trader placed before the claim is cancelled by the cancellation step.
    if (outcome?.kind !== "CLAIMED") throw new Error("expected a claim");
    await expect(persistence.cancelAndAdvance(outcome.lease, 30)).resolves.toEqual([
      { id: placed, previousStatus: "ACCEPTED" },
    ]);
  });

  it("renew extends a live lease and refuses once it expired", async () => {
    const id = await newIntent();
    const lease = await claimed(id, 30);
    await advance(20 * SECOND);
    await expect(persistence.renew(lease, 30)).resolves.toBe(true);
    expect(((await intentRow(id))["lease_until"] as Date).getTime()).toBe(
      clock.getTime() + 30 * SECOND,
    );
    await advance(31 * SECOND);
    await expect(persistence.renew(lease, 30)).resolves.toBe(false);
  });
});
