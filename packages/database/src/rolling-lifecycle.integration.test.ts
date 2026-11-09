import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { ACCOUNT_INACTIVITY_DURATION_HOURS } from "@propfirm/contracts/account-lifecycle";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAccountLifecycleForActivation,
  enforceLifecycleDeadlines,
  gateLifecycleForCommand,
  listDueLifecycles,
  lockAccountLifecycle,
  lockLifecycleAuthority,
  openAccountLifecycle,
  processDueLifecycle,
  readDatabaseRiskNow,
  recordQualifyingAccountActivity,
  releaseSatisfiedLifecycleHolds,
  terminateAccountLifecycle,
  withLifecycleSavepoint,
  type LifecycleCommand,
  type QualifyingActivityFacts,
  type SubscriptionCoverage,
} from "./operations/account-lifecycle-authority.js";
import { lockBillingSubscription } from "./operations/subscription-authority.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  plantFundedAccount,
  plantTradingAccounts,
  plantUsers,
  setDatabaseRiskClock,
  withLegacyHistoryFixture,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { withTransaction, type DatabaseTransaction } from "./transactions/index.js";

/**
 * PV-ROLLING-MODEL-002 Phase 3, unit U2: database integration and race cases for the lifecycle
 * authority, written from design sections 3, 7 and 9.1 only (cases D-V01 .. D-V32, D-GATE, D-LOCK,
 * D-T15, D-OPEN). The Phase 2 helpers are re-implemented here; no test file is imported.
 *
 * Conventions: the database clock is fixed with setDatabaseRiskClock (or a text-precision twin) and
 * only moves explicitly; every case builds its own rows with random ids. Order and execution rows
 * are written on the account day of the fixture (2026-11-02) because those tables are day-fenced;
 * deadline cases that need such writes therefore activate in the past (2026-10-23T12:00Z, deadline
 * 2026-11-02T12:00Z, i.e. D0). Subscription fixtures use Monday 00:00 UTC paid_through values (the
 * interim calendar CHECK, design OI-3). Race cases prove the lock wait through pg_stat_activity.
 */

vi.setConfig({ testTimeout: 60_000 });

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const T0 = new Date("2026-11-02T00:00:00.000Z");
const ACT_PAST = new Date("2026-10-23T12:00:00.000Z");
const D0_TEXT = "2026-11-02T12:00:00.000000Z";
const D0 = new Date("2026-11-02T12:00:00.000Z");
const HOUR = 3_600_000;
const TERMINAL_WINDOW_MS = 864_000_000;
const text = (date: Date): string => `${date.toISOString().slice(0, -1)}000Z`;

let db: IsolatedTestDatabase;
type Row = Record<string, unknown>;
const q = (sql: string, params: readonly unknown[] = []) => db.client.query<Row>(sql, params);
const inTx = <T>(work: (tx: DatabaseTransaction) => Promise<T>): Promise<T> =>
  withTransaction(db.client.pool, work);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const must = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
};
const NONE: SubscriptionCoverage = { kind: "NONE" };

const TS = (column: string): string =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

async function insert(table: string, row: Row): Promise<void> {
  const keys = Object.keys(row);
  await q(
    `INSERT INTO ${table}(${keys.join(",")}) VALUES(${keys.map((_, i) => `$${i + 1}`).join(",")})`,
    keys.map((key) => row[key]),
  );
}

/** Monday-calendar subscription history row: refused by the migration 0068 seal outside the fixture seam. */
async function insertLegacySubscription(row: Row): Promise<void> {
  const keys = Object.keys(row);
  await withLegacyHistoryFixture(db, async (tx) => {
    await tx.query(
      `INSERT INTO weekly_subscriptions(${keys.join(",")}) VALUES(${keys.map((_, i) => `$${i + 1}`).join(",")})`,
      keys.map((key) => row[key]),
    );
  });
}

/** Disposable-database fixture: user triggers of one table are off while `run` executes. */
async function unguarded<T>(table: string, run: () => Promise<T>): Promise<T> {
  await q(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
  try {
    return await run();
  } finally {
    await q(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
  }
}

/** Text-precision clock (microseconds survive; setDatabaseRiskClock takes a millisecond Date). */
async function setClockText(instant: string): Promise<void> {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(instant))
    throw new Error("bad instant");
  await q(
    `CREATE OR REPLACE FUNCTION public.prop_venturas_risk_now() RETURNS timestamptz
     LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$ SELECT '${instant}'::timestamptz $$`,
  );
}
const setClock = (when: Date) => setClockText(text(when));

async function setSequenceClock(early: string, late: string, threshold: number): Promise<void> {
  await q("SELECT setval('public.pv_test_clock_calls', 1, false)");
  await q(
    `CREATE OR REPLACE FUNCTION public.prop_venturas_risk_now() RETURNS timestamptz
     LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$
       SELECT CASE WHEN nextval('public.pv_test_clock_calls') <= ${threshold}
                   THEN '${early}'::timestamptz ELSE '${late}'::timestamptz END $$`,
  );
}
const CALLS_SQL =
  "SELECT CASE WHEN is_called THEN last_value ELSE 0 END AS n FROM public.pv_test_clock_calls";
const clockCalls = async (): Promise<number> => Number((await q(CALLS_SQL)).rows[0]?.["n"]);

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}
function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

class RollbackSignal extends Error {}

/**
 * Race harness, client A: runs `work` in a transaction, reports its value, then holds the
 * transaction until `release()`; `finish` runs after the release; `rollback` ends it with ROLLBACK.
 */
function holder<T>(
  work: (tx: DatabaseTransaction) => Promise<T>,
  options: {
    finish?: (tx: DatabaseTransaction, value: T) => Promise<void>;
    rollback?: boolean;
  } = {},
) {
  const acquired = deferred<T>();
  const gate = deferred();
  const done = withTransaction(db.client.pool, async (tx) => {
    const value = await work(tx);
    acquired.resolve(value);
    await gate.promise;
    if (options.finish) await options.finish(tx, value);
    if (options.rollback) throw new RollbackSignal("rollback");
  }).catch((error: unknown) => {
    acquired.reject(error);
    if (!(error instanceof RollbackSignal)) throw error;
  });
  return { acquired: acquired.promise, release: () => gate.resolve(), done };
}

/** Race harness, client B observation: the wait is proven through pg_stat_activity, never slept. */
async function waitForLockWait(): Promise<void> {
  const limit = Date.now() + 2000;
  for (;;) {
    const waiting = await q(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if (Number(waiting.rows[0]?.["n"]) > 0) return;
    if (Date.now() > limit) throw new Error("NO_LOCK_WAIT_OBSERVED");
    await sleep(15);
  }
}

// ---------------------------------------------------------------------------------------------
// Fixtures (re-implemented from the Phase 2 guard suites)
// ---------------------------------------------------------------------------------------------

interface World {
  userId: string;
  challengeId: string;
  fundedId: string;
  phaseId: string;
  evalAccount: string;
  fundedAccount: string;
}

async function addAccount(userId: string, purpose: "CHALLENGE" | "FUNDED") {
  const id = randomUUID();
  await plantTradingAccounts(db.client, [{ id, userId, purpose }], T0);
  return id;
}

async function addAttempt(phaseId: string, accountId: string, attemptNumber: number) {
  await q(
    `INSERT INTO challenge_phase_attempts(id,challenge_phase_id,attempt_number,trading_account_id,
       public_account_id,base_public_number,status,created_at,version)
     VALUES($1,$2,$3,$4,$5,$6,'ACTIVE',$7,0)`,
    [
      randomUUID(),
      phaseId,
      attemptNumber,
      accountId,
      `PA-${randomUUID().slice(0, 12)}`,
      Math.floor(Math.random() * 1_000_000_000) + 1,
      T0,
    ],
  );
}

async function addInstance(fundedId: string, accountId: string, instanceNumber: number) {
  await q(
    `INSERT INTO funded_account_instances(id,funded_account_id,trading_account_id,instance_number,
       status,started_at) VALUES($1,$2,$3,$4,'ACTIVE',$5)`,
    [randomUUID(), fundedId, accountId, instanceNumber, T0],
  );
}

async function newWorld(): Promise<World> {
  const userId = randomUUID();
  await plantUsers(db.client, [{ id: userId }], T0);
  const fundedId = await plantFundedAccount(db.client, { userId, size: "10000.00000000" }, T0);
  const challengeId = String(
    (await q("SELECT source_challenge_id::text AS id FROM funded_accounts WHERE id=$1", [fundedId]))
      .rows[0]?.["id"],
  );
  const phaseId = randomUUID();
  await q(
    `INSERT INTO challenge_phases(id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at)
     VALUES($1,$2,1,'{"version":1}'::jsonb,'8.00000000','ACTIVE',$3)`,
    [phaseId, challengeId, T0],
  );
  const evalAccount = await addAccount(userId, "CHALLENGE");
  const fundedAccount = await addAccount(userId, "FUNDED");
  await addAttempt(phaseId, evalAccount, 1);
  await addInstance(fundedId, fundedAccount, 1);
  return { userId, challengeId, fundedId, phaseId, evalAccount, fundedAccount };
}

type Scope = "EVALUATION" | "FUNDED";

async function newLifecycle(scope: Scope, w: World): Promise<string> {
  const id = randomUUID();
  await insert("account_lifecycles", {
    id,
    scope,
    challenge_id: scope === "EVALUATION" ? w.challengeId : null,
    funded_account_id: scope === "FUNDED" ? w.fundedId : null,
    state: "PENDING_ACTIVATION",
    version: 0,
  });
  return id;
}

const mapAccount = (lifecycleId: string, accountId: string, ordinal: number) =>
  insert("account_lifecycle_accounts", {
    trading_account_id: accountId,
    lifecycle_id: lifecycleId,
    ordinal,
  });

const activate = (id: string, activatedAt: Date | string) =>
  q(
    `UPDATE account_lifecycles SET state='OPEN', activated_at=$2::timestamptz,
       inactivity_deadline_at=$2::timestamptz + interval '240 hours', version = version + 1
      WHERE id = $1`,
    [id, activatedAt],
  );

interface Open {
  id: string;
  account: string;
  w: World;
}

/** An OPEN lifecycle with its first account mapped. The clock must not precede `activatedAt`. */
async function openLifecycle(
  scope: Scope,
  w: World,
  activatedAt: Date | string = ACT_PAST,
): Promise<Open> {
  const id = await newLifecycle(scope, w);
  const account = scope === "EVALUATION" ? w.evalAccount : w.fundedAccount;
  await mapAccount(id, account, 1);
  await activate(id, activatedAt);
  return { id, account, w };
}

async function pendingLifecycle(scope: Scope, w: World): Promise<Open> {
  const id = await newLifecycle(scope, w);
  const account = scope === "EVALUATION" ? w.evalAccount : w.fundedAccount;
  await mapAccount(id, account, 1);
  return { id, account, w };
}

interface LifecycleView {
  state: string;
  version: string;
  activated: string | null;
  last: string | null;
  deadline: string | null;
  effective: string | null;
  recorded: string | null;
  reasons: string[] | null;
  lastEvent: string | null;
}
async function view(id: string): Promise<LifecycleView> {
  const row = (
    await q(
      `SELECT state, version::text AS version, ${TS("activated_at")} AS activated,
              ${TS("last_qualifying_activity_at")} AS last,
              ${TS("inactivity_deadline_at")} AS deadline,
              ${TS("terminal_effective_at")} AS effective,
              ${TS("terminal_recorded_at")} AS recorded,
              terminal_reasons AS reasons, last_qualifying_activity_event_id AS "lastEvent"
         FROM account_lifecycles WHERE id = $1`,
      [id],
    )
  ).rows[0];
  return must(row) as unknown as LifecycleView;
}

interface Footprint {
  events: number;
  holds: number;
  intents: number;
  outbox: number;
  version: string;
}
async function footprint(id: string): Promise<Footprint> {
  const row = must(
    (
      await q(
        `SELECT (SELECT count(*)::int FROM account_activity_events WHERE lifecycle_id=$1) AS events,
                (SELECT count(*)::int FROM account_lifecycle_holds WHERE lifecycle_id=$1) AS holds,
                (SELECT count(*)::int FROM account_liquidation_intents WHERE lifecycle_id=$1) AS intents,
                (SELECT count(*)::int FROM outbox_messages WHERE aggregate_id=$1::uuid
                   AND aggregate_type='AccountLifecycle') AS outbox,
                (SELECT version::text FROM account_lifecycles WHERE id=$1) AS version`,
        [id],
      )
    ).rows[0],
  );
  return row as unknown as Footprint;
}
async function outboxTypes(id: string): Promise<string[]> {
  return (
    await q(
      `SELECT event_type FROM outbox_messages
        WHERE aggregate_id=$1::uuid AND aggregate_type='AccountLifecycle' ORDER BY event_type`,
      [id],
    )
  ).rows.map((r) => String(r["event_type"]));
}
const holdsOf = async (id: string): Promise<Row[]> =>
  (
    await q(
      `SELECT id, reason, source_operation_key, status FROM account_lifecycle_holds
        WHERE lifecycle_id=$1 ORDER BY created_at, id`,
      [id],
    )
  ).rows;
const intentsOf = async (id: string): Promise<Row[]> =>
  (
    await q(
      `SELECT id, cause, source_generation_key, state, ${TS("required_at")} AS required
         FROM account_liquidation_intents WHERE lifecycle_id=$1 ORDER BY cause, id`,
      [id],
    )
  ).rows;
const eventsOf = async (id: string): Promise<Row[]> =>
  (
    await q(
      `SELECT id, event_kind, actor_class, reason_code, ${TS("effective_at")} AS effective
         FROM account_activity_events WHERE lifecycle_id=$1 ORDER BY effective_at, id`,
      [id],
    )
  ).rows;

let weeklyProductId: string | undefined;
async function weeklyProduct(): Promise<string> {
  if (weeklyProductId) return weeklyProductId;
  const found = (
    await q(
      "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND account_size=100000 AND status='ACTIVE' LIMIT 1",
    )
  ).rows[0]?.["id"];
  if (typeof found === "string") return (weeklyProductId = found);
  const id = randomUUID();
  await q(
    `INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,
       status,billing_kind,created_at,updated_at)
     VALUES($1,1,'ONE_STEP',100000,49,'USD','ACTIVE','WEEKLY',$2,$2)`,
    [id, T0],
  );
  return (weeklyProductId = id);
}

type SubscriptionKind = "EVALUATION" | "FUNDED" | "SHARED";
/** Monday-aligned subscription row (interim calendar CHECK). `SHARED` is the N4 legacy shape. */
async function addSubscription(
  w: World,
  kind: SubscriptionKind,
  paidThrough: Date | null,
  anchor = new Date("2026-10-19T00:00:00.000Z"),
): Promise<string> {
  const id = randomUUID();
  const checkout = await insertChallengeCheckoutFixture(db, {
    userId: w.userId,
    challengeProductId: await weeklyProduct(),
    productSnapshot: { fixture: "rolling-lifecycle" },
    unitBaseAmount: "49.00000000",
    unitFinalAmount: "49.00000000",
    createdAt: T0,
  });
  await insertLegacySubscription({
    id,
    user_id: w.userId,
    initial_checkout_id: checkout,
    evaluation_challenge_id: kind === "FUNDED" ? null : w.challengeId,
    funded_account_id: kind === "EVALUATION" ? null : w.fundedId,
    account_size: "100000.00000000",
    weekly_fee: "49.00000000",
    unlock_fee: "147.00000000",
    renewal_anchor: anchor,
    paid_through: paidThrough,
    billing_state: paidThrough ? "PAID" : "PENDING",
    created_at: T0,
    updated_at: T0,
  });
  return id;
}
const paidThroughOf = async (subscriptionId: string): Promise<string | null> =>
  ((
    await q(`SELECT ${TS("paid_through")} AS p FROM weekly_subscriptions WHERE id=$1`, [
      subscriptionId,
    ])
  ).rows[0]?.["p"] ?? null) as string | null;

async function mkOrder(accountId: string, orderType = "MARKET", status = "ACCEPTED") {
  const id = randomUUID();
  await q(
    `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,
       requested_price,status,created_at,version)
     VALUES($1::uuid,$2,$1::text,$3,'BUY','EURUSD',1,$4,$5,public.prop_venturas_risk_now(),0)`,
    [id, accountId, orderType, orderType === "MARKET" ? null : 1.2, status],
  );
  return id;
}
async function mkExecution(accountId: string, type = "OPEN", closeReason: string | null = null) {
  const id = randomUUID();
  await q(
    `INSERT INTO trade_executions(id,trading_account_id,execution_type,close_reason,symbol,side,volume,
       execution_price,executed_at,created_at)
     VALUES($1,$2,$3,$4,'EURUSD','BUY',1,1.1,public.prop_venturas_risk_now(),public.prop_venturas_risk_now())`,
    [id, accountId, type, closeReason],
  );
  return id;
}

const orderFacts = (
  account: string,
  orderId: string,
  orderType = "MARKET",
  status = "ACCEPTED",
): QualifyingActivityFacts => ({
  tradingAccountId: account,
  source: { type: "ORDER", orderId, orderType, status },
  sourceVersion: 0n,
});
const execFacts = (
  account: string,
  executionId: string,
  executionType: string,
  closeReason: string | null,
  viaPendingOrder = false,
): QualifyingActivityFacts => ({
  tradingAccountId: account,
  source: { type: "TRADE_EXECUTION", executionId, executionType, closeReason, viaPendingOrder },
  sourceVersion: 0n,
});

/** One activity transaction: lock the account's lifecycle, then record. */
function record(account: string, facts: QualifyingActivityFacts, coverage = NONE) {
  return inTx(async (tx) =>
    recordQualifyingAccountActivity(tx, await lockAccountLifecycle(tx, account), facts, {
      coverage,
    }),
  );
}
const gate = (account: string, command: LifecycleCommand) =>
  inTx((tx) => gateLifecycleForCommand(tx, account, command));
const sweep = (id: string) => processDueLifecycle(db.client.pool, id);

beforeAll(async () => {
  db = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
  await q("CREATE SEQUENCE IF NOT EXISTS public.pv_test_clock_calls");
}, 60_000);
afterAll(async () => {
  if (db) {
    await db.close();
    await db.destroy();
  }
});
beforeEach(async () => {
  await setDatabaseRiskClock(db, T0);
});

// ---------------------------------------------------------------------------------------------
// V01 (database part)
// ---------------------------------------------------------------------------------------------

describe("D-V01 the 240 hour window is exact elapsed time", () => {
  it("contracts hours equal the shared 864 000 000 ms window", () => {
    expect(ACCOUNT_INACTIVITY_DURATION_HOURS * HOUR).toBe(TERMINAL_WINDOW_MS);
  });

  it.each([
    ["spring forward 2026-03-08", "2026-03-07T12:00:00.000Z", true],
    ["fall back 2026-11-01", "2026-10-31T12:00:00.000Z", true],
    ["no change", "2026-06-15T12:00:00.000Z", false],
  ])(
    "D-V01 interval '240 hours' is 864 000 000 ms in America/New_York across %s",
    async (_label, at, crossesDst) => {
      const client = await db.client.pool.connect();
      try {
        await client.query("SET TIME ZONE 'America/New_York'");
        const hours = await client.query<{ ms: string }>(
          `SELECT ((extract(epoch FROM t + interval '240 hours') - extract(epoch FROM t)) * 1000)::bigint::text AS ms
           FROM (SELECT $1::timestamptz AS t) s`,
          [at],
        );
        expect(Number(hours.rows[0]?.ms)).toBe(TERMINAL_WINDOW_MS);
        // The calendar-day twin differs in this zone, which is why no calendar interval is used.
        const days = await client.query<{ ms: string }>(
          `SELECT ((extract(epoch FROM t + interval '10 days') - extract(epoch FROM t)) * 1000)::bigint::text AS ms
           FROM (SELECT $1::timestamptz AS t) s`,
          [at],
        );
        if (crossesDst) expect(Number(days.rows[0]?.ms)).not.toBe(TERMINAL_WINDOW_MS);
      } finally {
        await client.query("RESET TIME ZONE");
        client.release();
      }
    },
  );
});

// ---------------------------------------------------------------------------------------------
// V10 unpaid terminal and expiry
// ---------------------------------------------------------------------------------------------

describe("V10 expiry and unpaid termination", () => {
  const PAID = new Date("2026-11-02T00:00:00.000Z");

  it.each<Scope>(["EVALUATION", "FUNDED"])(
    "D-V10-a (%s) paid_through + 240h exactly terminalizes with UNPAID_EXPIRY",
    async (scope) => {
      const w = await newWorld();
      await setClock(new Date("2026-11-05T00:00:00.000Z"));
      const lc = await openLifecycle(scope, w, "2026-11-05T00:00:00.000Z");
      await addSubscription(w, scope, PAID);
      await setClockText("2026-11-12T00:00:00.000000Z");
      const due = await listDueLifecycles(db.client.pool, 1000);
      expect(due.map((c) => c.lifecycleId)).toContain(lc.id);

      const out = await sweep(lc.id);
      expect(out.result).toBe("TERMINALIZED");
      const row = await view(lc.id);
      expect(row).toMatchObject({
        state: "PERMANENTLY_CLOSED",
        reasons: ["UNPAID_EXPIRY"],
        effective: "2026-11-12T00:00:00.000000Z",
        recorded: "2026-11-12T00:00:00.000000Z",
      });
      const intents = await intentsOf(lc.id);
      expect(intents).toHaveLength(1);
      expect(intents[0]).toMatchObject({
        cause: "ACCOUNT_TERMINATION",
        state: "REQUIRED",
        source_generation_key: lc.id,
        required: "2026-11-12T00:00:00.000000Z",
      });
      expect(await outboxTypes(lc.id)).toEqual([
        "AccountLiquidationRequired",
        "AccountPermanentlyClosed",
      ]);
      expect(await holdsOf(lc.id)).toHaveLength(0);
    },
  );

  it.each<Scope>(["EVALUATION", "FUNDED"])(
    "D-V10-b (%s) one microsecond before the terminal instant materializes the expiry once",
    async (scope) => {
      const w = await newWorld();
      await setClock(new Date("2026-11-05T00:00:00.000Z"));
      const lc = await openLifecycle(scope, w, "2026-11-05T00:00:00.000Z");
      await addSubscription(w, scope, PAID);
      await setClockText("2026-11-11T23:59:59.999999Z");

      const first = await sweep(lc.id);
      expect(first.result).toBe("EXPIRY_MATERIALIZED");
      expect((await view(lc.id)).state).toBe("OPEN");
      const holds = await holdsOf(lc.id);
      expect(holds).toHaveLength(1);
      expect(holds[0]).toMatchObject({
        reason: "SUBSCRIPTION_EXPIRY",
        status: "ACTIVE",
        source_operation_key: "2026-11-02T00:00:00.000000Z",
      });
      const intents = await intentsOf(lc.id);
      expect(intents).toHaveLength(1);
      expect(intents[0]).toMatchObject({
        cause: "SUBSCRIPTION_EXPIRY",
        state: "REQUIRED",
        source_generation_key: "2026-11-02T00:00:00.000000Z",
        required: "2026-11-02T00:00:00.000000Z",
      });
      expect(await outboxTypes(lc.id)).toEqual([
        "AccountLiquidationRequired",
        "AccountSubscriptionExpired",
      ]);
      const before = await footprint(lc.id);

      const second = await sweep(lc.id);
      expect(second.result).toBe("EXPIRY_ALREADY_RECORDED");
      expect(await footprint(lc.id)).toEqual(before);
      expect(await holdsOf(lc.id)).toHaveLength(1);
      expect(await intentsOf(lc.id)).toHaveLength(1);
    },
  );

  it("D-V10-c a renewal that holds the lock first wins over a waiting sweep", async () => {
    const w = await newWorld();
    await setClock(new Date("2026-11-05T00:00:00.000Z"));
    const lc = await openLifecycle("EVALUATION", w, "2026-11-05T00:00:00.000Z");
    const subscription = await addSubscription(w, "EVALUATION", PAID);
    await setClock(new Date("2026-11-06T00:00:00.000Z"));

    const renewal = holder(async (tx) => {
      const locked = must(
        await lockLifecycleAuthority(
          tx,
          { by: "lifecycle", lifecycleId: lc.id },
          { subscription: true },
        ),
      );
      await tx.query("UPDATE weekly_subscriptions SET paid_through = $2 WHERE id = $1", [
        subscription,
        new Date("2026-11-09T00:00:00.000Z"),
      ]);
      return locked;
    });
    await renewal.acquired;
    const sweeper = sweep(lc.id);
    sweeper.catch(() => undefined);
    await waitForLockWait();
    renewal.release();
    await renewal.done;

    expect((await sweeper).result).toBe("EXTENDED_OR_RENEWED");
    expect((await view(lc.id)).state).toBe("OPEN");
    expect(await holdsOf(lc.id)).toHaveLength(0);
    expect(await intentsOf(lc.id)).toHaveLength(0);
    expect(await paidThroughOf(subscription)).toBe("2026-11-09T00:00:00.000000Z");
  });

  it("D-V10-d a renewal applies due deadlines first and is refused when the account is terminal", async () => {
    const w = await newWorld();
    await setClock(new Date("2026-11-05T00:00:00.000Z"));
    const lc = await openLifecycle("EVALUATION", w, "2026-11-05T00:00:00.000Z");
    const subscription = await addSubscription(w, "EVALUATION", PAID);
    await setClock(new Date("2026-11-11T12:00:00.000Z"));

    let renewalOutcome: string | undefined;
    const renewal = holder(
      async (tx) =>
        must(
          await lockLifecycleAuthority(
            tx,
            { by: "lifecycle", lifecycleId: lc.id },
            { subscription: true },
          ),
        ),
      {
        finish: async (tx, locked) => {
          const outcome = await enforceLifecycleDeadlines(tx, locked.lifecycle, {
            coverage: locked.coverage,
          });
          renewalOutcome = outcome.kind;
          if (outcome.kind === "CLEAR" || outcome.kind === "EXPIRED") {
            await tx.query("UPDATE weekly_subscriptions SET paid_through = $2 WHERE id = $1", [
              subscription,
              new Date("2026-11-16T00:00:00.000Z"),
            ]);
          }
        },
      },
    );
    await renewal.acquired;
    const sweeper = sweep(lc.id);
    sweeper.catch(() => undefined);
    await waitForLockWait();
    await setClock(new Date("2026-11-12T06:00:00.000Z"));
    renewal.release();
    await renewal.done;

    expect(renewalOutcome).toBe("TERMINAL_COMMITTED");
    expect((await sweeper).result).toBe("ALREADY_TERMINAL");
    expect(await view(lc.id)).toMatchObject({
      state: "PERMANENTLY_CLOSED",
      reasons: ["UNPAID_EXPIRY"],
      effective: "2026-11-12T00:00:00.000000Z",
    });
    expect(await paidThroughOf(subscription)).toBe("2026-11-02T00:00:00.000000Z");
    expect(await intentsOf(lc.id)).toHaveLength(1);
  });

  it("D-V10-e N4 a legacy shared subscription row derives no expiry and no unpaid termination", async () => {
    const w = await newWorld();
    await setClock(new Date("2026-11-05T00:00:00.000Z"));
    const lc = await openLifecycle("EVALUATION", w, "2026-11-05T00:00:00.000Z");
    await addSubscription(w, "SHARED", PAID);
    await setClockText("2026-11-13T00:00:00.000000Z");

    const due = await listDueLifecycles(db.client.pool, 1000);
    expect(due.map((c) => c.lifecycleId)).not.toContain(lc.id);
    const out = await sweep(lc.id);
    expect(out.result).toBe("UNRESOLVED_COVERAGE");
    expect((await view(lc.id)).state).toBe("OPEN");
    expect(await holdsOf(lc.id)).toHaveLength(0);
    expect(await intentsOf(lc.id)).toHaveLength(0);
    expect(await outboxTypes(lc.id)).toEqual([]);
  });

  it("D-V10-f both deadlines due: reasons are sorted and the earliest instant is effective", async () => {
    const w = await newWorld();
    await setClock(new Date("2026-10-30T00:00:00.000Z"));
    const lc = await openLifecycle("EVALUATION", w, "2026-10-30T00:00:00.000Z"); // deadline 2026-11-09
    await addSubscription(w, "EVALUATION", PAID); // unpaid terminal 2026-11-12
    await setClockText("2026-11-12T00:00:00.000000Z");
    expect((await sweep(lc.id)).result).toBe("TERMINALIZED");
    expect(await view(lc.id)).toMatchObject({
      reasons: ["INACTIVITY", "UNPAID_EXPIRY"],
      effective: "2026-11-09T00:00:00.000000Z",
    });
  });
});

// ---------------------------------------------------------------------------------------------
// V11 first deadline at activation
// ---------------------------------------------------------------------------------------------

describe("V11 activation sets the first deadline", () => {
  const cases: Array<[string, Scope, boolean]> = [
    ["One-Step evaluation", "EVALUATION", false],
    ["Two-Step evaluation (second mapped account)", "EVALUATION", true],
    ["Funded", "FUNDED", false],
  ];
  it.each(cases)("D-V11 %s", async (_name, scope, twoStep) => {
    const w = await newWorld();
    const lc = await pendingLifecycle(scope, w);
    // pendingLifecycle mapped the first account; open it in one transaction with the authority.
    const opened = await inTx(async (tx) => {
      const locked = must(await lockAccountLifecycle(tx, lc.account));
      expect(locked.state).toBe("PENDING_ACTIVATION");
      return openAccountLifecycle(tx, locked);
    });
    expect(opened.activatedAtText).toBe("2026-11-02T00:00:00.000000Z");
    expect(opened.inactivityDeadlineText).toBe("2026-11-12T00:00:00.000000Z");
    expect(await view(lc.id)).toMatchObject({
      state: "OPEN",
      activated: "2026-11-02T00:00:00.000000Z",
      deadline: "2026-11-12T00:00:00.000000Z",
      version: "1",
    });

    if (twoStep) {
      const second = await addAccount(w.userId, "CHALLENGE");
      await addAttempt(w.phaseId, second, 2);
      await mapAccount(lc.id, second, 2);
      expect((await view(lc.id)).deadline).toBe("2026-11-12T00:00:00.000000Z");
    }

    await setClockText("2026-11-11T23:59:59.999999Z");
    await sweep(lc.id);
    expect((await view(lc.id)).state).toBe("OPEN");

    await setClockText("2026-11-12T00:00:00.000000Z");
    expect((await sweep(lc.id)).result).toBe("TERMINALIZED");
    expect(await view(lc.id)).toMatchObject({
      state: "PERMANENTLY_CLOSED",
      reasons: ["INACTIVITY"],
      effective: "2026-11-12T00:00:00.000000Z",
    });
    await expect(
      inTx(async (tx) =>
        openAccountLifecycle(tx, must(await lockAccountLifecycle(tx, lc.account))),
      ),
    ).rejects.toThrow();
  });

  it("D-OPEN a future activation instant is refused by the database", async () => {
    const w = await newWorld();
    const lc = await pendingLifecycle("EVALUATION", w);
    await expect(
      inTx(async (tx) =>
        openAccountLifecycle(tx, must(await lockAccountLifecycle(tx, lc.account)), {
          activatedAtText: "2026-12-01T00:00:00.000000Z",
        }),
      ),
    ).rejects.toMatchObject({ code: "23514" });
    expect((await view(lc.id)).state).toBe("PENDING_ACTIVATION");
  });

  it("D-OPEN an explicit past activation instant sets deadline = activation + 240h", async () => {
    const w = await newWorld();
    const lc = await pendingLifecycle("FUNDED", w);
    const opened = await inTx(async (tx) =>
      openAccountLifecycle(tx, must(await lockAccountLifecycle(tx, lc.account)), {
        activatedAtText: "2026-10-30T08:30:00.123456Z",
      }),
    );
    expect(opened.inactivityDeadlineText).toBe("2026-11-09T08:30:00.123456Z");
    expect((await view(lc.id)).deadline).toBe("2026-11-09T08:30:00.123456Z");
  });
});

// ---------------------------------------------------------------------------------------------
// V12 / V13 qualifying activity
// ---------------------------------------------------------------------------------------------

describe("V12 each qualifying kind records one event and moves the deadline atomically", () => {
  type Kind = [string, (account: string) => Promise<QualifyingActivityFacts>, string, string];
  const kinds: Kind[] = [
    [
      "market placement",
      async (a) => orderFacts(a, await mkOrder(a, "MARKET"), "MARKET"),
      "ORDER_ACCEPTED",
      "TRADER",
    ],
    [
      "pending placement",
      async (a) => orderFacts(a, await mkOrder(a, "LIMIT"), "LIMIT"),
      "ORDER_ACCEPTED",
      "TRADER",
    ],
    [
      "opening fill",
      async (a) => execFacts(a, await mkExecution(a, "OPEN"), "OPEN", null),
      "TRADE_OPENED",
      "TRADER",
    ],
    [
      "manual full close",
      async (a) => execFacts(a, await mkExecution(a, "CLOSE", "MANUAL"), "CLOSE", "MANUAL"),
      "TRADE_CLOSED",
      "TRADER",
    ],
    [
      "stop-loss close",
      async (a) => execFacts(a, await mkExecution(a, "SL", "STOP_LOSS"), "SL", "STOP_LOSS"),
      "TRADE_CLOSED",
      "TRADER_AUTOMATION",
    ],
    [
      "take-profit close",
      async (a) => execFacts(a, await mkExecution(a, "TP", "TAKE_PROFIT"), "TP", "TAKE_PROFIT"),
      "TRADE_CLOSED",
      "TRADER_AUTOMATION",
    ],
    [
      "manual partial close",
      async (a) =>
        execFacts(a, await mkExecution(a, "PARTIAL_CLOSE", "MANUAL"), "PARTIAL_CLOSE", "MANUAL"),
      "TRADE_CLOSED",
      "TRADER",
    ],
  ];

  it.each(kinds)("D-V12 %s", async (_name, makeFacts, eventKind, actor) => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    const facts = await makeFacts(lc.account);
    await setClock(new Date("2026-11-02T06:00:00.000Z"));
    const before = await footprint(lc.id);

    let invisibleBeforeCommit = false;
    const outcome = await inTx(async (tx) => {
      const result = await recordQualifyingAccountActivity(
        tx,
        await lockAccountLifecycle(tx, lc.account),
        facts,
        { coverage: NONE },
      );
      // A second connection sees nothing of the unit before the transaction commits.
      const seen = await footprint(lc.id);
      invisibleBeforeCommit =
        seen.events === 0 && seen.outbox === 0 && seen.version === before.version;
      return result;
    });
    expect(invisibleBeforeCommit).toBe(true);
    expect(outcome).toMatchObject({
      kind: "RECORDED",
      effectiveAtText: "2026-11-02T06:00:00.000000Z",
      inactivityDeadlineText: "2026-11-12T06:00:00.000000Z",
      advanced: true,
    });
    const events = await eventsOf(lc.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_kind: eventKind,
      actor_class: actor,
      effective: "2026-11-02T06:00:00.000000Z",
    });
    expect(await view(lc.id)).toMatchObject({
      last: "2026-11-02T06:00:00.000000Z",
      deadline: "2026-11-12T06:00:00.000000Z",
      lastEvent: events[0]?.["id"],
      version: String(Number(before.version) + 1),
    });
    expect(await outboxTypes(lc.id)).toEqual(["AccountQualifyingActivityRecorded"]);
  });

  it("D-V12-same-tick two events at one clock instant are both stored; the deadline moves once", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    const first = orderFacts(lc.account, await mkOrder(lc.account), "MARKET");
    const second = orderFacts(lc.account, await mkOrder(lc.account, "LIMIT"), "LIMIT");
    await setClock(new Date("2026-11-02T06:00:00.000Z"));
    const a = await record(lc.account, first);
    const afterFirst = await view(lc.id);
    const b = await record(lc.account, second);
    expect(a).toMatchObject({ kind: "RECORDED", advanced: true });
    expect(b).toMatchObject({ kind: "RECORDED", advanced: false });
    expect(await eventsOf(lc.id)).toHaveLength(2);
    expect((await view(lc.id)).deadline).toBe(afterFirst.deadline);
    expect((await view(lc.id)).lastEvent).toBe(afterFirst.lastEvent);
  });
});

describe("V13 classification at the database, replay and superseded accounts", () => {
  it("D-V13 a replay returns DUPLICATE with the original event and changes nothing", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    const facts = orderFacts(lc.account, await mkOrder(lc.account), "MARKET");
    await setClock(new Date("2026-11-02T06:00:00.000Z"));
    const first = await record(lc.account, facts);
    expect(first.kind).toBe("RECORDED");
    const state = await footprint(lc.id);
    await setClock(new Date("2026-11-02T09:00:00.000Z"));
    const replay = await record(lc.account, facts);
    expect(replay).toMatchObject({
      kind: "DUPLICATE",
      eventId: (first as { eventId: string }).eventId,
      effectiveAtText: "2026-11-02T06:00:00.000000Z",
    });
    expect(await footprint(lc.id)).toEqual(state);
    expect(await eventsOf(lc.id)).toHaveLength(1);
  });

  it("D-V13 non-qualifying facts and unmapped or superseded accounts record nothing", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    const rejected = await mkOrder(lc.account, "MARKET", "REJECTED");
    const friday = await mkExecution(lc.account, "CLOSE", "FRIDAY_SESSION_CLOSE");
    const live = await mkOrder(lc.account, "MARKET");
    const second = await addAccount(w.userId, "CHALLENGE");
    await addAttempt(w.phaseId, second, 2);
    await setClock(new Date("2026-11-02T06:00:00.000Z"));
    const before = await footprint(lc.id);

    expect(
      await record(lc.account, orderFacts(lc.account, rejected, "MARKET", "REJECTED")),
    ).toMatchObject({
      kind: "NOT_QUALIFYING",
    });
    expect(
      await record(lc.account, execFacts(lc.account, friday, "CLOSE", "FRIDAY_SESSION_CLOSE")),
    ).toMatchObject({ kind: "NOT_QUALIFYING" });
    // The first phase account is superseded by ordinal 2: it never moves the shared deadline.
    await mapAccount(lc.id, second, 2);
    expect(await record(lc.account, orderFacts(lc.account, live, "MARKET"))).toMatchObject({
      kind: "NO_LIFECYCLE",
    });
    // An account with no mapping is inert.
    const stranger = await addAccount(w.userId, "FUNDED");
    expect(await inTx((tx) => lockAccountLifecycle(tx, stranger))).toBeNull();
    expect(
      await inTx((tx) =>
        recordQualifyingAccountActivity(tx, null, orderFacts(stranger, randomUUID()), {
          coverage: NONE,
        }),
      ),
    ).toMatchObject({ kind: "NO_LIFECYCLE" });
    expect(await footprint(lc.id)).toEqual(before);
  });
});

// ---------------------------------------------------------------------------------------------
// V14 inactivity ignores every account condition
// ---------------------------------------------------------------------------------------------

describe("V14 inactivity terminalizes regardless of any other account condition", () => {
  type Step = (w: World, lc: Open) => Promise<void>;
  interface Row14 {
    name: string;
    scope: Scope;
    before?: Step; // fixture day, lifecycle still PENDING_ACTIVATION
    after?: Step; // lifecycle OPEN, clock 2026-11-04
  }
  const holdFor =
    (reason: string, key: () => string, guarded: boolean): Step =>
    async (_w, lc) => {
      const row = { id: randomUUID(), lifecycle_id: lc.id, reason, source_operation_key: key() };
      if (guarded) await insert("account_lifecycle_holds", row);
      else
        await unguarded("account_lifecycle_holds", () =>
          insert("account_lifecycle_holds", { ...row, created_at: T0 }),
        );
    };
  const rows: Row14[] = [
    {
      name: "subscription expired (hold and intent materialized)",
      scope: "EVALUATION",
      before: async (w) => {
        await addSubscription(w, "EVALUATION", new Date("2026-11-09T00:00:00.000Z"));
      },
      after: async (_w, lc) => {
        await setClockText("2026-11-10T00:00:00.000000Z");
        expect((await sweep(lc.id)).result).toBe("EXPIRY_MATERIALIZED");
        expect(await holdsOf(lc.id)).toHaveLength(1);
      },
    },
    {
      name: "trading account ADMIN_LOCK",
      scope: "EVALUATION",
      before: async (_w, lc) => {
        await q(
          "UPDATE trading_accounts SET status='LOCKED', lock_reason='ADMIN_LOCK:x' WHERE id=$1",
          [lc.account],
        );
      },
    },
    {
      name: "trading account BREACH_PROCESSING",
      scope: "EVALUATION",
      before: async (_w, lc) => {
        await q("UPDATE trading_accounts SET status='BREACH_PROCESSING' WHERE id=$1", [lc.account]);
      },
    },
    {
      name: "funded status PAYOUT_LOCKED",
      scope: "FUNDED",
      before: async (w) => {
        await q("UPDATE funded_accounts SET status='PAYOUT_LOCKED' WHERE id=$1", [w.fundedId]);
      },
    },
    {
      name: "ACTIVE SUBSCRIPTION_EXPIRY hold",
      scope: "EVALUATION",
      after: holdFor("SUBSCRIPTION_EXPIRY", () => `key-${randomUUID()}`, true),
    },
    {
      name: "ACTIVE EVALUATION_QUALIFICATION hold",
      scope: "EVALUATION",
      after: holdFor("EVALUATION_QUALIFICATION", () => randomUUID(), false),
    },
    {
      name: "ACTIVE PAYOUT_PROCEED_REQUIRED hold",
      scope: "FUNDED",
      after: holdFor("PAYOUT_PROCEED_REQUIRED", () => randomUUID(), false),
    },
    { name: "Saturday deadline (baseline)", scope: "EVALUATION" },
    {
      name: "high realized balance",
      scope: "EVALUATION",
      before: async (_w, lc) => {
        await unguarded("trading_accounts", () =>
          q(
            "UPDATE trading_accounts SET balance = balance + 5000, realized_pnl_snapshot = realized_pnl_snapshot + 5000 WHERE id=$1",
            [lc.account],
          ),
        );
      },
    },
    {
      name: "prepaid coverage far in the future",
      scope: "EVALUATION",
      before: async (w) => {
        await addSubscription(w, "EVALUATION", new Date("2027-01-04T00:00:00.000Z"));
      },
    },
  ];

  it.each(rows)("D-V14 $name", async ({ scope, before, after }) => {
    const w = await newWorld();
    // Account writes happen on the fixture day; the lifecycle activates on Wednesday 2026-11-04,
    // so the deadline is Saturday 2026-11-14T00:00Z.
    const lc = await pendingLifecycle(scope, w);
    await before?.(w, lc);
    await setClock(new Date("2026-11-04T00:00:00.000Z"));
    await activate(lc.id, "2026-11-04T00:00:00.000000Z");
    await after?.(w, lc);
    await setClockText("2026-11-14T00:00:00.000000Z");
    expect((await view(lc.id)).deadline).toBe("2026-11-14T00:00:00.000000Z");

    const due = await listDueLifecycles(db.client.pool, 1000);
    expect(due.map((c) => c.lifecycleId)).toContain(lc.id);
    expect((await sweep(lc.id)).result).toBe("TERMINALIZED");
    expect(await view(lc.id)).toMatchObject({
      state: "PERMANENTLY_CLOSED",
      reasons: ["INACTIVITY"],
      effective: "2026-11-14T00:00:00.000000Z",
    });
  });
});

// ---------------------------------------------------------------------------------------------
// V15 deadline and action race
// ---------------------------------------------------------------------------------------------

describe("V15 action versus deadline", () => {
  it("D-V15-a an action at the deadline loses: terminal is committed and no event is stored", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    const facts = orderFacts(lc.account, await mkOrder(lc.account), "MARKET");
    await setClockText(D0_TEXT);
    const out = await record(lc.account, facts);
    expect(out).toMatchObject({ kind: "BLOCKED", deadline: { kind: "TERMINAL_COMMITTED" } });
    expect(await eventsOf(lc.id)).toHaveLength(0);
    expect(await view(lc.id)).toMatchObject({
      state: "PERMANENTLY_CLOSED",
      reasons: ["INACTIVITY"],
      effective: D0_TEXT,
    });
  });

  it("D-V15-b an action before the deadline extends it and the waiting sweep rereads", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    const facts = orderFacts(lc.account, await mkOrder(lc.account), "MARKET");
    await setClock(new Date(D0.getTime() - 1000));

    const activity = holder(async (tx) =>
      recordQualifyingAccountActivity(tx, await lockAccountLifecycle(tx, lc.account), facts, {
        coverage: NONE,
      }),
    );
    expect((await activity.acquired).kind).toBe("RECORDED");
    const sweeper = sweep(lc.id);
    sweeper.catch(() => undefined);
    await waitForLockWait();
    await setClock(new Date(D0.getTime() + 1000));
    activity.release();
    await activity.done;

    expect((await sweeper).result).toBe("EXTENDED_OR_RENEWED");
    expect(await view(lc.id)).toMatchObject({
      state: "OPEN",
      last: "2026-11-02T11:59:59.000000Z",
      deadline: "2026-11-12T11:59:59.000000Z",
    });
    expect(await eventsOf(lc.id)).toHaveLength(1);
  });

  it("D-V15-c the sweep decides with post-lock time after a rolled-back holder", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    await setClock(new Date(D0.getTime() - HOUR));

    const holderA = holder(async (tx) => lockAccountLifecycle(tx, lc.account), { rollback: true });
    await holderA.acquired;
    const sweeper = sweep(lc.id);
    sweeper.catch(() => undefined);
    await waitForLockWait();
    await setClock(new Date(D0.getTime() + 6 * HOUR));
    holderA.release();
    await holderA.done;

    expect((await sweeper).result).toBe("TERMINALIZED");
    expect(await view(lc.id)).toMatchObject({
      state: "PERMANENTLY_CLOSED",
      effective: D0_TEXT,
      recorded: "2026-11-02T18:00:00.000000Z",
    });
  });

  it("D-V15-d a delayed event cannot reopen a terminal account; a recorded one still replays", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    const early = orderFacts(lc.account, await mkOrder(lc.account), "MARKET");
    const delayed = orderFacts(lc.account, await mkOrder(lc.account, "LIMIT"), "LIMIT");
    await setClock(new Date("2026-11-02T06:00:00.000Z"));
    const recorded = await record(lc.account, early);
    expect(recorded.kind).toBe("RECORDED");
    // New deadline 2026-11-12T06:00:00Z.
    await setClockText("2026-11-12T06:00:00.000000Z");
    expect((await sweep(lc.id)).result).toBe("TERMINALIZED");
    const closed = await footprint(lc.id);

    expect(await record(lc.account, delayed)).toMatchObject({
      kind: "BLOCKED",
      deadline: { kind: "ALREADY_TERMINAL" },
    });
    expect(await record(lc.account, early)).toMatchObject({
      kind: "DUPLICATE",
      eventId: (recorded as { eventId: string }).eventId,
      effectiveAtText: "2026-11-02T06:00:00.000000Z",
    });
    expect(await footprint(lc.id)).toEqual(closed);
  });

  it("D-V15-e a deadline crossed between the gate and the insert guard ends BLOCKED with terminal kept", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    const early = "2026-11-02T11:59:59.999999Z";

    const scenario = async (tx: DatabaseTransaction, probes?: number[]) => {
      const first = await gateLifecycleForCommand(tx, lc.account, "ENTRY");
      const entry = await withLifecycleSavepoint(tx, lc.account, async () => {
        const orderId = await (async () => {
          const id = randomUUID();
          await tx.query(
            `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,
               status,created_at,version)
             VALUES($1::uuid,$2,$1::text,'MARKET','BUY','EURUSD',1,'ACCEPTED',public.prop_venturas_risk_now(),0)`,
            [id, lc.account],
          );
          return id;
        })();
        const calls = await tx.query<{ n: string }>(CALLS_SQL, []);
        probes?.push(Number(calls.rows[0]?.n));
        const outcome = await recordQualifyingAccountActivity(
          tx,
          must(await lockAccountLifecycle(tx, lc.account)),
          orderFacts(lc.account, orderId),
          { coverage: NONE },
        );
        return outcome.kind === "RECORDED" || outcome.kind === "DUPLICATE"
          ? ({ done: true, value: outcome } as const)
          : ({ done: false } as const);
      });
      return { first, entry };
    };

    // Dry run (rolled back): the clock always reads one microsecond before the deadline; count the
    // calls consumed up to and including the entry write.
    const probes: number[] = [];
    await setSequenceClock(early, early, 1_000_000);
    await expect(
      inTx(async (tx) => {
        const dry = await scenario(tx, probes);
        expect(dry.first.kind).toBe("CLEAR");
        expect(dry.entry.kind).toBe("DONE");
        throw new RollbackSignal("dry run");
      }),
    ).rejects.toBeInstanceOf(RollbackSignal);
    const afterEntryWrite = must(probes[0]);

    // Real run: the gate and the entry write sample before the deadline, the clock read of the
    // activity helper's own deadline check is the last early call, and the insert guard samples D0.
    await setSequenceClock(early, D0_TEXT, afterEntryWrite + 1);
    const result = await inTx((tx) => scenario(tx));
    expect(result.first.kind).toBe("CLEAR");
    expect(result.entry).toMatchObject({
      kind: "BLOCKED",
      gate: { kind: "BLOCKED", code: "ACCOUNT_NOT_ACTIVE" },
    });
    expect(await clockCalls()).toBeGreaterThan(afterEntryWrite + 1);
    await setDatabaseRiskClock(db, D0);

    expect(await eventsOf(lc.id)).toHaveLength(0);
    expect(
      Number(
        (await q("SELECT count(*)::int AS n FROM orders WHERE trading_account_id=$1", [lc.account]))
          .rows[0]?.["n"],
      ),
    ).toBe(0);
    expect(await view(lc.id)).toMatchObject({
      state: "PERMANENTLY_CLOSED",
      reasons: ["INACTIVITY"],
      effective: D0_TEXT,
    });
    expect(await intentsOf(lc.id)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// V16 commit before refusal
// ---------------------------------------------------------------------------------------------

describe("V16 refusals and committed terminalization", () => {
  it("D-V16-a a command at the due deadline throws only after the terminal state committed", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    await setClockText(D0_TEXT);
    const wrapper = async () => {
      const result = await inTx((tx) => gateLifecycleForCommand(tx, lc.account, "ENTRY"));
      if (result.kind === "BLOCKED") throw new Error(result.code);
      return result;
    };
    await expect(wrapper()).rejects.toThrow("ACCOUNT_NOT_ACTIVE");
    const fresh = await q("SELECT state FROM account_lifecycles WHERE id=$1", [lc.id]);
    expect(fresh.rows[0]?.["state"]).toBe("PERMANENTLY_CLOSED");
    expect(await intentsOf(lc.id)).toHaveLength(1);
  });

  it.each<LifecycleCommand>(["RENEWAL", "PROCEED", "ADMIN_UNLOCK", "ACTIVATION", "ENTRY", "CLOSE"])(
    "D-V16-b %s on a terminal lifecycle is refused and writes nothing",
    async (command) => {
      const w = await newWorld();
      const lc = await openLifecycle("EVALUATION", w);
      await setClockText(D0_TEXT);
      expect((await sweep(lc.id)).result).toBe("TERMINALIZED");
      const before = await footprint(lc.id);
      const out = await gate(lc.account, command);
      expect(out).toMatchObject({
        kind: "BLOCKED",
        code: "ACCOUNT_NOT_ACTIVE",
        reason: "ALREADY_TERMINAL",
      });
      expect(await footprint(lc.id)).toEqual(before);
    },
  );

  it("D-V16-c a completed lifecycle is refused as COMPLETED", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    await q(
      `UPDATE account_lifecycles SET state='COMPLETED', completed_at=$2, version=version+1 WHERE id=$1`,
      [lc.id, T0],
    );
    expect(await gate(lc.account, "ENTRY")).toMatchObject({
      kind: "BLOCKED",
      code: "ACCOUNT_NOT_ACTIVE",
      reason: "COMPLETED",
    });
  });

  it("D-V16-d a replayed command returns the same refusal and writes nothing", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    await setClockText(D0_TEXT);
    const first = await gate(lc.account, "ENTRY");
    expect(first).toMatchObject({ kind: "BLOCKED", reason: "TERMINAL_COMMITTED", committed: true });
    const after = await footprint(lc.id);
    const second = await gate(lc.account, "ENTRY");
    expect(second).toMatchObject({ kind: "BLOCKED", code: "ACCOUNT_NOT_ACTIVE" });
    expect(await footprint(lc.id)).toEqual(after);
  });
});

// ---------------------------------------------------------------------------------------------
// Command gate matrix (design 3.10)
// ---------------------------------------------------------------------------------------------

describe("D-GATE command gate matrix", () => {
  it("an account without a mapping is NO_LIFECYCLE for every command", async () => {
    const w = await newWorld();
    for (const command of ["ENTRY", "CLOSE", "ADMIN_LOCK", "RENEWAL"] as const) {
      expect(await gate(w.evalAccount, command)).toEqual({ kind: "NO_LIFECYCLE" });
    }
  });

  it("an OPEN lifecycle is CLEAR for every command when nothing is due", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    for (const command of [
      "ENTRY",
      "CLOSE",
      "ADMIN_LOCK",
      "ADMIN_UNLOCK",
      "RENEWAL",
      "PROCEED",
      "ACTIVATION",
    ] as const) {
      expect(await gate(lc.account, command)).toMatchObject({ kind: "CLEAR" });
    }
  });

  it("expired coverage blocks entry (BILLING_NOT_ENTITLED), lets a renewal and closes through, and materializes once", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    await addSubscription(w, "EVALUATION", new Date("2026-10-26T00:00:00.000Z"));
    expect(await gate(lc.account, "ENTRY")).toMatchObject({
      kind: "BLOCKED",
      code: "BILLING_NOT_ENTITLED",
      reason: "EXPIRED",
    });
    expect(await gate(lc.account, "RENEWAL")).toMatchObject({ kind: "CLEAR" });
    expect(await gate(lc.account, "CLOSE")).toMatchObject({ kind: "CLEAR" });
    expect(await gate(lc.account, "ENTRY")).toMatchObject({ kind: "BLOCKED", reason: "EXPIRED" });
    expect(await holdsOf(lc.id)).toHaveLength(1);
    expect(await intentsOf(lc.id)).toHaveLength(1);
    expect((await view(lc.id)).state).toBe("OPEN");
  });

  it("an active hold blocks ADMIN_UNLOCK and PROCEED but not entry", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("FUNDED", w);
    await insert("account_lifecycle_holds", {
      id: randomUUID(),
      lifecycle_id: lc.id,
      reason: "SUBSCRIPTION_EXPIRY",
      source_operation_key: `key-${randomUUID()}`,
    });
    expect(await gate(lc.account, "ADMIN_UNLOCK")).toMatchObject({
      kind: "BLOCKED",
      reason: "ACTIVE_HOLD",
    });
    expect(await gate(lc.account, "PROCEED")).toMatchObject({
      kind: "BLOCKED",
      reason: "ACTIVE_HOLD",
    });
    expect(await gate(lc.account, "ENTRY")).toMatchObject({ kind: "CLEAR" });
  });

  it("a PENDING_ACTIVATION lifecycle refuses entry but lets ACTIVATION through", async () => {
    const w = await newWorld();
    const lc = await pendingLifecycle("FUNDED", w);
    expect(await gate(lc.account, "ENTRY")).toMatchObject({
      kind: "BLOCKED",
      code: "ACCOUNT_NOT_ACTIVE",
      reason: "NOT_ACTIVATED",
    });
    expect(await gate(lc.account, "ACTIVATION")).toMatchObject({ kind: "CLEAR" });
  });

  it("a superseded phase account is refused for entry only and writes nothing", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    const second = await addAccount(w.userId, "CHALLENGE");
    await addAttempt(w.phaseId, second, 2);
    await mapAccount(lc.id, second, 2);
    const before = await footprint(lc.id);
    expect(await gate(lc.account, "ENTRY")).toMatchObject({
      kind: "BLOCKED",
      code: "ACCOUNT_NOT_ACTIVE",
      reason: "SUPERSEDED",
    });
    expect(await gate(lc.account, "CLOSE")).toMatchObject({ kind: "CLEAR" });
    expect(await gate(lc.account, "ADMIN_LOCK")).toMatchObject({ kind: "CLEAR" });
    expect(await gate(second, "ENTRY")).toMatchObject({ kind: "CLEAR" });
    expect(await footprint(lc.id)).toEqual(before);
  });
});

// ---------------------------------------------------------------------------------------------
// T15 direct terminal claims (RISK_BREACH is database level only, design OI-2)
// ---------------------------------------------------------------------------------------------

describe("D-T15 terminateAccountLifecycle", () => {
  it("D-T15 RISK_BREACH closes the lifecycle and creates one termination duty", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    await setClock(new Date("2026-11-02T06:00:00.000Z"));
    const result = await inTx(async (tx) => {
      const locked = must(await lockAccountLifecycle(tx, lc.account));
      const now = await readDatabaseRiskNow(tx);
      return terminateAccountLifecycle(tx, locked, {
        reasons: ["RISK_BREACH"],
        effectiveText: now.text,
        now,
      });
    });
    expect(result).toMatchObject({ kind: "TERMINAL_COMMITTED", reasons: ["RISK_BREACH"] });
    expect(await view(lc.id)).toMatchObject({
      state: "PERMANENTLY_CLOSED",
      reasons: ["RISK_BREACH"],
      effective: "2026-11-02T06:00:00.000000Z",
    });
    const intents = await intentsOf(lc.id);
    expect(intents).toHaveLength(1);
    expect(intents[0]).toMatchObject({ cause: "ACCOUNT_TERMINATION", state: "REQUIRED" });
    expect(await outboxTypes(lc.id)).toEqual([
      "AccountLiquidationRequired",
      "AccountPermanentlyClosed",
    ]);
  });

  it("D-T15 reasons are stored distinct and byte-sorted whatever order they arrive in", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    await setClock(new Date(D0.getTime() + HOUR));
    await inTx(async (tx) => {
      const locked = must(await lockAccountLifecycle(tx, lc.account));
      const now = await readDatabaseRiskNow(tx);
      return terminateAccountLifecycle(tx, locked, {
        reasons: ["UNPAID_EXPIRY", "INACTIVITY"],
        effectiveText: D0_TEXT,
        now,
      });
    });
    expect(await view(lc.id)).toMatchObject({
      reasons: ["INACTIVITY", "UNPAID_EXPIRY"],
      effective: D0_TEXT,
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Lock order (RV2-3)
// ---------------------------------------------------------------------------------------------

describe("D-LOCK the writer lock order cannot deadlock", () => {
  it("authority, account-path and billing writers interleave without a deadlock", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    const subscription = await addSubscription(
      w,
      "EVALUATION",
      new Date("2026-11-09T00:00:00.000Z"),
    );
    const authority = () =>
      inTx(async (tx) => {
        const locked = must(
          await lockLifecycleAuthority(
            tx,
            { by: "lifecycle", lifecycleId: lc.id },
            { subscription: true },
          ),
        );
        await sleep(5);
        return locked.lifecycle.id;
      });
    const accountPath = () =>
      inTx(async (tx) => {
        const locked = must(await lockAccountLifecycle(tx, lc.account));
        await sleep(5);
        const out = await enforceLifecycleDeadlines(tx, locked, { coverage: NONE });
        return out.kind;
      });
    const billing = () =>
      inTx(async (tx) => {
        const locked = await lockBillingSubscription(tx, subscription);
        await sleep(5);
        return locked.id;
      });
    for (let round = 0; round < 6; round += 1) {
      const settled = await Promise.allSettled([
        authority(),
        billing(),
        accountPath(),
        authority(),
        billing(),
        accountPath(),
        authority(),
        billing(),
      ]);
      const failures = settled.flatMap((r) => (r.status === "rejected" ? [String(r.reason)] : []));
      expect(failures).toEqual([]);
    }
    expect((await view(lc.id)).state).toBe("OPEN");
  });
});

// ---------------------------------------------------------------------------------------------
// V32 durable authority
// ---------------------------------------------------------------------------------------------

describe("V32 atomic, durable, replay-safe authority", () => {
  it("D-V32-a rollback removes activity, expiry and terminal writes together", async () => {
    // Activity (T06).
    const w1 = await newWorld();
    const activity = await openLifecycle("EVALUATION", w1);
    const facts = orderFacts(activity.account, await mkOrder(activity.account), "MARKET");
    await setClock(new Date("2026-11-02T06:00:00.000Z"));
    const before = await footprint(activity.id);
    const viewBefore = await view(activity.id);
    await expect(
      inTx(async (tx) => {
        const out = await recordQualifyingAccountActivity(
          tx,
          await lockAccountLifecycle(tx, activity.account),
          facts,
          { coverage: NONE },
        );
        expect(out.kind).toBe("RECORDED");
        throw new RollbackSignal("after activity");
      }),
    ).rejects.toBeInstanceOf(RollbackSignal);
    expect(await footprint(activity.id)).toEqual(before);
    expect(await view(activity.id)).toEqual(viewBefore);

    // Expiry (T04).
    const w2 = await newWorld();
    const expiry = await openLifecycle("EVALUATION", w2);
    await addSubscription(w2, "EVALUATION", new Date("2026-10-26T00:00:00.000Z"));
    await setClock(T0);
    await expect(
      inTx(async (tx) => {
        const locked = must(
          await lockLifecycleAuthority(
            tx,
            { by: "lifecycle", lifecycleId: expiry.id },
            { subscription: true },
          ),
        );
        const out = await enforceLifecycleDeadlines(tx, locked.lifecycle, {
          coverage: locked.coverage,
        });
        expect(out).toMatchObject({ kind: "EXPIRED", materialized: true });
        throw new RollbackSignal("after expiry");
      }),
    ).rejects.toBeInstanceOf(RollbackSignal);
    expect(await holdsOf(expiry.id)).toHaveLength(0);
    expect(await intentsOf(expiry.id)).toHaveLength(0);
    expect((await footprint(expiry.id)).outbox).toBe(0);

    // Terminal (T15).
    const w3 = await newWorld();
    const terminal = await openLifecycle("EVALUATION", w3);
    await setClockText(D0_TEXT);
    await expect(
      inTx(async (tx) => {
        const out = await enforceLifecycleDeadlines(
          tx,
          must(await lockAccountLifecycle(tx, terminal.account)),
          {
            coverage: NONE,
          },
        );
        expect(out.kind).toBe("TERMINAL_COMMITTED");
        throw new RollbackSignal("after terminal");
      }),
    ).rejects.toBeInstanceOf(RollbackSignal);
    expect((await view(terminal.id)).state).toBe("OPEN");
    expect(await intentsOf(terminal.id)).toHaveLength(0);
    expect((await footprint(terminal.id)).outbox).toBe(0);
  });

  it("D-V32-b committed expiry and terminal rows are durable without Redis or a queue", async () => {
    const saved = process.env["REDIS_URL"];
    delete process.env["REDIS_URL"];
    try {
      const w1 = await newWorld();
      const expiry = await openLifecycle("EVALUATION", w1);
      await addSubscription(w1, "EVALUATION", new Date("2026-10-26T00:00:00.000Z"));
      expect((await sweep(expiry.id)).result).toBe("EXPIRY_MATERIALIZED");
      const w2 = await newWorld();
      const terminal = await openLifecycle("EVALUATION", w2);
      await setClockText(D0_TEXT);
      expect((await sweep(terminal.id)).result).toBe("TERMINALIZED");

      expect(await holdsOf(expiry.id)).toHaveLength(1);
      expect(await intentsOf(expiry.id)).toHaveLength(1);
      expect(await outboxTypes(expiry.id)).toEqual([
        "AccountLiquidationRequired",
        "AccountSubscriptionExpired",
      ]);
      expect(await intentsOf(terminal.id)).toHaveLength(1);
      expect(await outboxTypes(terminal.id)).toEqual([
        "AccountLiquidationRequired",
        "AccountPermanentlyClosed",
      ]);
    } finally {
      if (saved !== undefined) process.env["REDIS_URL"] = saved;
    }
  });

  it("D-V32-b the authority module imports no Redis, queue, HTTP or Nest code", () => {
    const source = readFileSync(
      fileURLToPath(new URL("./operations/account-lifecycle-authority.ts", import.meta.url)),
      "utf8",
    );
    const specifiers = [...source.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) =>
      String(m[1]),
    );
    expect(specifiers.length).toBeGreaterThan(0);
    for (const specifier of specifiers) {
      expect(specifier).not.toMatch(
        /^(redis|ioredis|bullmq|@nestjs\/|https?$|node:https?$|undici|axios|node-fetch)/,
      );
    }
  });

  it("D-V32-c re-running the shared step after a committed expiry or terminal is a no-op", async () => {
    const w1 = await newWorld();
    const expiry = await openLifecycle("EVALUATION", w1);
    await addSubscription(w1, "EVALUATION", new Date("2026-10-26T00:00:00.000Z"));
    const run = (id: string) =>
      inTx(async (tx) => {
        const locked = must(
          await lockLifecycleAuthority(
            tx,
            { by: "lifecycle", lifecycleId: id },
            { subscription: true },
          ),
        );
        return enforceLifecycleDeadlines(tx, locked.lifecycle, { coverage: locked.coverage });
      });
    expect(await run(expiry.id)).toMatchObject({ kind: "EXPIRED", materialized: true });
    const holds = await holdsOf(expiry.id);
    const intents = await intentsOf(expiry.id);
    const footprintBefore = await footprint(expiry.id);
    expect(await run(expiry.id)).toMatchObject({ kind: "EXPIRED", materialized: false });
    expect(await holdsOf(expiry.id)).toEqual(holds);
    expect(await intentsOf(expiry.id)).toEqual(intents);
    expect(await footprint(expiry.id)).toEqual(footprintBefore);

    const w2 = await newWorld();
    const terminal = await openLifecycle("EVALUATION", w2);
    await setClockText(D0_TEXT);
    expect(await run(terminal.id)).toMatchObject({ kind: "TERMINAL_COMMITTED" });
    const closedIntents = await intentsOf(terminal.id);
    const closedFootprint = await footprint(terminal.id);
    expect(await run(terminal.id)).toMatchObject({ kind: "ALREADY_TERMINAL" });
    expect(await intentsOf(terminal.id)).toEqual(closedIntents);
    expect(await footprint(terminal.id)).toEqual(closedFootprint);
  });
});

// ---------------------------------------------------------------------------------------------
// Phase 5 U3: hold release (Phase 4 OI-1), HOLD_RELEASABLE sweep and the activation primitive
// ---------------------------------------------------------------------------------------------

/** Polls pg_stat_activity for one backend pid until it waits on a lock (5 s, then fails). */
async function waitForBackendLockWait(pid: number): Promise<void> {
  const limit = Date.now() + 5000;
  for (;;) {
    const waiting = await q(
      `SELECT 1 FROM pg_stat_activity
        WHERE pid = $1 AND wait_event_type = 'Lock' AND state = 'active'`,
      [pid],
    );
    if (waiting.rowCount) return;
    if (Date.now() > limit) throw new Error("NO_LOCK_WAIT_OBSERVED");
    await sleep(10);
  }
}
const backendPid = async (tx: DatabaseTransaction): Promise<number> =>
  Number((await tx.query("SELECT pg_backend_pid() AS pid", [])).rows[0]?.["pid"]);

describe("P5-U3 releaseSatisfiedLifecycleHolds and the HOLD_RELEASABLE sweep", () => {
  const RENEWED = new Date("2026-11-23T00:00:00.000Z");

  /** OPEN lifecycle whose subscription expired at 2026-11-02 with the hold and duty materialized. */
  async function expiredWithHold(scope: Scope) {
    const w = await newWorld();
    await setClock(new Date("2026-11-05T00:00:00.000Z"));
    const lc = await openLifecycle(scope, w, "2026-11-05T00:00:00.000Z");
    const subscription = await addSubscription(w, scope, new Date("2026-11-02T00:00:00.000Z"));
    await setClockText("2026-11-11T23:59:59.999999Z");
    expect((await sweep(lc.id)).result).toBe("EXPIRY_MATERIALIZED");
    return { w, lc, subscription };
  }
  /** Fixture renewal; the user triggers are off because a legacy funded-only row fails the old snapshot guard. */
  const renew = (subscription: string) =>
    unguarded("weekly_subscriptions", () =>
      q("UPDATE weekly_subscriptions SET paid_through=$2 WHERE id=$1", [subscription, RENEWED]),
    );
  /** The guarded path: lease (CANCELLING), then RECONCILED with the flat-account proof (G5.8). */
  const reconcile = async (lifecycleId: string) => {
    await q(
      `UPDATE account_liquidation_intents SET state='CANCELLING', version=version+1, lease_owner='worker-1',
         lease_token=$2::uuid, lease_until=$3::timestamptz
       WHERE lifecycle_id=$1 AND cause='SUBSCRIPTION_EXPIRY'`,
      [lifecycleId, randomUUID(), new Date("2026-12-31T00:00:00.000Z")],
    );
    await q(
      `UPDATE account_liquidation_intents i SET state='RECONCILED', version=i.version+1, lease_owner=NULL,
         lease_token=NULL, lease_until=NULL, completion_proof=p.p,
         completion_proof_sha256=encode(sha256(convert_to(p.p::text,'UTF8')),'hex')
         FROM (SELECT '{"flat":true}'::jsonb AS p) p
        WHERE i.lifecycle_id=$1::uuid AND i.cause='SUBSCRIPTION_EXPIRY'`,
      [lifecycleId],
    );
  };
  const release = (lifecycleId: string, options?: { operationId?: string }) =>
    inTx(async (tx) => {
      const locked = must(
        await lockLifecycleAuthority(tx, { by: "lifecycle", lifecycleId }, { subscription: true }),
      );
      return releaseSatisfiedLifecycleHolds(tx, locked.lifecycle, options);
    });
  const releasable = async () =>
    (await listDueLifecycles(db.client.pool, 200)).filter((c) => c.reason === "HOLD_RELEASABLE");

  it("P5-RH-1 a renewal before reconciliation leaves hold and intent exactly as they are and is not listed", async () => {
    const { lc, subscription } = await expiredWithHold("EVALUATION");
    await renew(subscription);
    const before = await footprint(lc.id);
    expect(await release(lc.id)).toEqual({ released: 0, heldBack: 1 });
    expect(await footprint(lc.id)).toEqual(before);
    expect((await holdsOf(lc.id))[0]).toMatchObject({ status: "ACTIVE" });
    expect(await releasable()).toEqual([]);
    expect((await sweep(lc.id)).result).toBe("EXTENDED_OR_RENEWED");
    expect((await holdsOf(lc.id))[0]).toMatchObject({ status: "ACTIVE" });
  });

  it.each<Scope>(["EVALUATION", "FUNDED"])(
    "P5-RH-2 (%s) renewal then reconciliation: the sweep lists, releases once as SYSTEM, then settles",
    async (scope) => {
      const { lc, subscription } = await expiredWithHold(scope);
      await renew(subscription);
      await reconcile(lc.id);
      expect((await releasable()).map((c) => c.lifecycleId)).toEqual([lc.id]);
      const before = await footprint(lc.id);

      const first = await sweep(lc.id);
      expect(first).toEqual({ result: "HOLD_RELEASED", lagMs: null });
      const [hold] = await holdsOf(lc.id);
      expect(hold).toMatchObject({ reason: "SUBSCRIPTION_EXPIRY", status: "RELEASED" });
      const proof = must(
        (
          await q(
            `SELECT release_actor_type, released_by_admin_id, release_audit_event_id,
                    release_operation_id IS NOT NULL AS has_operation, released_at IS NOT NULL AS has_time,
                    version::text AS version
               FROM account_lifecycle_holds WHERE lifecycle_id=$1`,
            [lc.id],
          )
        ).rows[0],
      );
      expect(proof).toMatchObject({
        release_actor_type: "SYSTEM",
        released_by_admin_id: null,
        release_audit_event_id: null,
        has_operation: true,
        has_time: true,
        version: "1",
      });
      // The hold row is the evidence: no outbox row, no new intent.
      expect(await footprint(lc.id)).toEqual({ ...before, version: before.version });
      expect((await intentsOf(lc.id))[0]).toMatchObject({ state: "RECONCILED" });
      expect(await releasable()).toEqual([]);

      const second = await sweep(lc.id);
      expect(second.result).toBe("EXTENDED_OR_RENEWED");
      expect((await holdsOf(lc.id))[0]).toMatchObject({ status: "RELEASED" });
      expect(await footprint(lc.id)).toEqual(before);
    },
  );

  it("P5-RH-3 the caller's operation id is recorded as the release operation", async () => {
    const { lc, subscription } = await expiredWithHold("EVALUATION");
    await renew(subscription);
    await reconcile(lc.id);
    const operationId = randomUUID();
    expect(await release(lc.id, { operationId })).toEqual({ released: 1, heldBack: 0 });
    expect(
      (
        await q(
          "SELECT release_operation_id::text AS op FROM account_lifecycle_holds WHERE lifecycle_id=$1",
          [lc.id],
        )
      ).rows[0]?.["op"],
    ).toBe(operationId);
    expect(await release(lc.id)).toEqual({ released: 0, heldBack: 0 });
  });

  it("P5-RH-4 reconciled but coverage expired: the hold is held back and never released", async () => {
    const { lc } = await expiredWithHold("EVALUATION");
    await reconcile(lc.id);
    expect(await release(lc.id)).toEqual({ released: 0, heldBack: 1 });
    expect((await holdsOf(lc.id))[0]).toMatchObject({ status: "ACTIVE" });
    expect(await releasable()).toEqual([]);
  });

  it("P5-RH-5 coverage that is still in the future at the database clock releases; equality does not", async () => {
    const { lc, subscription } = await expiredWithHold("EVALUATION");
    await reconcile(lc.id);
    await q("UPDATE weekly_subscriptions SET paid_through=$2 WHERE id=$1", [
      subscription,
      new Date("2026-11-16T00:00:00.000Z"),
    ]);
    await setClockText("2026-11-16T00:00:00.000000Z");
    expect(await release(lc.id)).toEqual({ released: 0, heldBack: 1 });
    await setClockText("2026-11-15T23:59:59.999999Z");
    expect(await release(lc.id)).toEqual({ released: 1, heldBack: 0 });
  });

  it("P5-RH-6 PAYOUT_PROCEED_REQUIRED can never be requested and a closed lifecycle releases nothing", async () => {
    const { lc, subscription } = await expiredWithHold("EVALUATION");
    await renew(subscription);
    await reconcile(lc.id);
    await expect(
      inTx(async (tx) => {
        const locked = must(
          await lockLifecycleAuthority(
            tx,
            { by: "lifecycle", lifecycleId: lc.id },
            { subscription: true },
          ),
        );
        return releaseSatisfiedLifecycleHolds(tx, locked.lifecycle, {
          reasons: ["PAYOUT_PROCEED_REQUIRED"],
        });
      }),
    ).rejects.toThrow("LIFECYCLE_HOLD_RELEASE_REASON_FORBIDDEN");
    expect((await holdsOf(lc.id))[0]).toMatchObject({ status: "ACTIVE" });
  });

  it("P5-RH-7 race: a sweep waits behind the renewal commit and the release happens exactly once", async () => {
    const { lc, subscription } = await expiredWithHold("EVALUATION");
    await reconcile(lc.id);
    const renewal = holder(
      async (tx) => {
        const locked = must(
          await lockLifecycleAuthority(
            tx,
            { by: "lifecycle", lifecycleId: lc.id },
            { subscription: true },
          ),
        );
        await tx.query("UPDATE weekly_subscriptions SET paid_through=$2 WHERE id=$1", [
          subscription,
          RENEWED,
        ]);
        return locked;
      },
      {
        finish: async (tx, locked) => {
          // The renewal commit is the first releaser (Phase 5 settlement step 11).
          const result = await releaseSatisfiedLifecycleHolds(tx, locked.lifecycle);
          expect(result).toEqual({ released: 1, heldBack: 0 });
        },
      },
    );
    await renewal.acquired;
    const sweeper = sweep(lc.id);
    sweeper.catch(() => undefined);
    await waitForLockWait();
    renewal.release();
    await renewal.done;
    expect((await sweeper).result).toBe("EXTENDED_OR_RENEWED");
    const holds = await holdsOf(lc.id);
    expect(holds).toHaveLength(1);
    expect(holds[0]).toMatchObject({ status: "RELEASED" });
  });

  it("P5-RH-8 race: two sweeps over one releasable hold release it exactly once", async () => {
    const { lc, subscription } = await expiredWithHold("EVALUATION");
    await renew(subscription);
    await reconcile(lc.id);
    const blocker = holder((tx) => lockAccountLifecycle(tx, lc.account));
    await blocker.acquired;
    const sweeps = [sweep(lc.id), sweep(lc.id)];
    for (const pending of sweeps) pending.catch(() => undefined);
    await waitForLockWait();
    blocker.release();
    await blocker.done;
    const results = (await Promise.all(sweeps)).map((r) => r.result).sort();
    expect(results).toEqual(["EXTENDED_OR_RENEWED", "HOLD_RELEASED"]);
    expect((await holdsOf(lc.id))[0]).toMatchObject({ status: "RELEASED" });
  });
});

describe("P5-U3 createAccountLifecycleForActivation (T01)", () => {
  const create = (w: World, account: string = w.evalAccount) =>
    inTx(async (tx) => {
      await tx.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [account]);
      await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [w.userId]);
      return createAccountLifecycleForActivation(tx, {
        scope: "EVALUATION",
        challengeId: w.challengeId,
        tradingAccountId: account,
      });
    });

  it("P5-AC-1 inserts a PENDING_ACTIVATION lifecycle at version 0 with the ordinal-1 mapping, returned locked", async () => {
    const w = await newWorld();
    const lifecycle = await create(w);
    expect(lifecycle).toMatchObject({
      scope: "EVALUATION",
      challengeId: w.challengeId,
      fundedAccountId: null,
      state: "PENDING_ACTIVATION",
      version: 0n,
      activatedAtText: null,
      inactivityDeadlineText: null,
      currentTradingAccountId: w.evalAccount,
      currentOrdinal: 1,
    });
    expect(await view(lifecycle.id)).toMatchObject({ state: "PENDING_ACTIVATION", version: "0" });
    expect(
      (
        await q("SELECT ordinal FROM account_lifecycle_accounts WHERE trading_account_id=$1", [
          w.evalAccount,
        ])
      ).rows,
    ).toEqual([{ ordinal: 1 }]);
    // The activation instant is then set by openAccountLifecycle in the same transaction.
    await setClock(new Date("2026-11-05T00:00:00.000Z"));
    const opened = await inTx(async (tx) => {
      const locked = must(await lockAccountLifecycle(tx, w.evalAccount));
      return openAccountLifecycle(tx, locked);
    });
    expect(opened.version).toBe(1n);
  });

  it("P5-AC-2 a replay returns the same lifecycle without a second row or mapping", async () => {
    const w = await newWorld();
    const first = await create(w);
    const second = await create(w);
    expect(second.id).toBe(first.id);
    expect(second.version).toBe(0n);
    expect(
      Number(
        (
          await q("SELECT count(*)::int AS n FROM account_lifecycles WHERE challenge_id=$1", [
            w.challengeId,
          ])
        ).rows[0]?.["n"],
      ),
    ).toBe(1);
    expect(
      Number(
        (
          await q(
            "SELECT count(*)::int AS n FROM account_lifecycle_accounts WHERE lifecycle_id=$1",
            [first.id],
          )
        ).rows[0]?.["n"],
      ),
    ).toBe(1);
  });

  it("P5-AC-3 a replay naming a different trading account is refused and nothing changes", async () => {
    const w = await newWorld();
    const first = await create(w);
    const other = await addAccount(w.userId, "CHALLENGE");
    await addAttempt(w.phaseId, other, 2);
    await expect(create(w, other)).rejects.toThrow("ACCOUNT_LIFECYCLE_ACTIVATION_MISMATCH");
    expect(
      (
        await q("SELECT trading_account_id FROM account_lifecycle_accounts WHERE lifecycle_id=$1", [
          first.id,
        ])
      ).rows,
    ).toEqual([{ trading_account_id: w.evalAccount }]);
  });

  it("P5-AC-4 the mapping guard still refuses a funded-purpose account for an evaluation journey", async () => {
    const w = await newWorld();
    await expect(create(w, w.fundedAccount)).rejects.toThrow(/ACCOUNT_LIFECYCLE_MAPPING_SCOPE/);
    expect(
      Number(
        (
          await q("SELECT count(*)::int AS n FROM account_lifecycles WHERE challenge_id=$1", [
            w.challengeId,
          ])
        ).rows[0]?.["n"],
      ),
    ).toBe(0);
  });

  it("P5-AC-5 race: a concurrent activation of the same journey waits for the creator and returns the same row", async () => {
    const w = await newWorld();
    const creator = holder(async (tx) => {
      await tx.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [w.evalAccount]);
      return createAccountLifecycleForActivation(tx, {
        scope: "EVALUATION",
        challengeId: w.challengeId,
        tradingAccountId: w.evalAccount,
      });
    });
    const created = await creator.acquired;
    const waiterPid = deferred<number>();
    const waiter = inTx(async (tx) => {
      waiterPid.resolve(await backendPid(tx));
      return createAccountLifecycleForActivation(tx, {
        scope: "EVALUATION",
        challengeId: w.challengeId,
        tradingAccountId: w.evalAccount,
      });
    });
    waiter.catch(() => undefined);
    await waitForBackendLockWait(await waiterPid.promise);
    creator.release();
    await creator.done;
    expect((await waiter).id).toBe(created.id);
    expect(
      Number(
        (
          await q("SELECT count(*)::int AS n FROM account_lifecycles WHERE challenge_id=$1", [
            w.challengeId,
          ])
        ).rows[0]?.["n"],
      ),
    ).toBe(1);
  });
});
