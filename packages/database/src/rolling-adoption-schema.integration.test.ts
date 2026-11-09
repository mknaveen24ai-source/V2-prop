import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertAuthorityLive,
  assertAuthorityState,
  readAuthorityState,
  ROLLING_AUTHORITY_GENERATION,
} from "./operations/authority-generation.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  plantFundedAccount,
  plantTradingAccounts,
  plantUsers,
  setAuthorityStateForTest,
  setDatabaseRiskClock,
  UnsafeTestDatabaseError,
  withLegacyHistoryFixture,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { withTransaction, type DatabaseTransaction } from "./transactions/index.js";

/**
 * PV-ROLLING-MODEL-002 Phase 9, unit U1: acceptance tests T1 to T3 for migration 0066 (design section 10).
 * T1 fresh chain objects, counts and a differential replay of the Phase 3 guard cases for non-adopted
 * accounts; T2 the owner generation machine and barriers B1 to B5; T3 the adoption branches of the three
 * replaced guards. Two disposable databases: `main` stays PREPARING for T1 and T3, `gen` walks the
 * generation machine once, in order, to LIVE (LIVE is final). Real triggers only; the single trigger
 * bypass is the Phase 3 `unguarded` fixture used to craft rows the guard would never admit.
 */

vi.setConfig({ testTimeout: 60_000 });

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const MIGRATION_SQL = readFileSync(
  fileURLToPath(new URL("./migrations/0066_lifecycle_adoption_authority.sql", import.meta.url)),
  "utf8",
);

const T0 = new Date("2026-11-02T00:00:00.000Z");
const H1 = new Date("2026-11-02T01:00:00.000Z");
const H2 = new Date("2026-11-02T02:00:00.000Z");
const H3 = new Date("2026-11-02T03:00:00.000Z");
const AD = new Date("2026-11-02T06:00:00.000Z");
const POST_SOURCE = new Date("2026-11-02T07:00:00.000Z");
const POST_CLOCK = new Date("2026-11-02T08:00:00.000Z");
const ACT_PAST = new Date("2026-10-23T12:00:00.000Z");
const ACT_OLD = new Date("2026-10-20T00:00:00.000Z");
const HOUR = 3_600_000;

let main: IsolatedTestDatabase;
let gen: IsolatedTestDatabase;
let db: IsolatedTestDatabase;
type Row = Record<string, unknown>;
const q = (sql: string, params: readonly unknown[] = []) => db.client.query<Row>(sql, params);
/** Migration 0068 seam: legacy-shaped (calendar) history rows may only be seeded through it. */
const legacyQ = (sql: string, params: readonly unknown[] = []) =>
  withLegacyHistoryFixture(db, (tx) => tx.query<Row>(sql, params));
const inTx = <T>(work: (tx: DatabaseTransaction) => Promise<T>): Promise<T> =>
  withTransaction(db.client.pool, work);
const must = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
};
const TS = (column: string): string =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const text = (date: Date): string => `${date.toISOString().slice(0, -1)}000Z`;
const plus = (date: Date, hours: number): Date => new Date(date.getTime() + hours * HOUR);

async function insert(table: string, row: Row): Promise<void> {
  const keys = Object.keys(row);
  await legacyQ(
    `INSERT INTO ${table}(${keys.join(",")}) VALUES(${keys.map((_, i) => `$${i + 1}`).join(",")})`,
    keys.map((key) => row[key]),
  );
}

/** Phase 3 fixture: user triggers of one table are off while `run` executes (crafts rows no guard admits). */
async function unguarded<T>(table: string, run: () => Promise<T>): Promise<T> {
  await q(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
  try {
    return await run();
  } finally {
    await q(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
  }
}

/** The statement must be rejected with a message matching `pattern` (and SQLSTATE `code` when given). */
async function rejects(promise: Promise<unknown>, pattern: RegExp, code?: string): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error, "the statement was expected to be rejected").toBeDefined();
  expect(String((error as Error).message)).toMatch(pattern);
  if (code !== undefined) expect((error as { code?: string }).code).toBe(code);
}

/** The statement may succeed or fail, but never with the legacy barrier (proves a write shape is unaffected). */
async function notBarrier(promise: Promise<unknown>): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (error !== undefined)
    expect(String((error as Error).message)).not.toMatch(/LEGACY_BILLING_RETIRED/);
}

const setClock = (when: Date) => setDatabaseRiskClock(db, when);

// ---------------------------------------------------------------------------------------------
// Fixtures (re-implemented from the Phase 3 suites; no test file is imported)
// ---------------------------------------------------------------------------------------------

interface World {
  userId: string;
  challengeId: string;
  fundedId: string;
  evalAccount: string;
  fundedAccount: string;
}

async function addAccount(userId: string, purpose: "CHALLENGE" | "FUNDED") {
  const id = randomUUID();
  await plantTradingAccounts(db.client, [{ id, userId, purpose }], T0);
  return id;
}

async function newWorld(): Promise<World> {
  await setClock(T0); // account day authorities are planted at the fixture day start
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
  await q(
    `INSERT INTO challenge_phase_attempts(id,challenge_phase_id,attempt_number,trading_account_id,
       public_account_id,base_public_number,status,created_at,version)
     VALUES($1,$2,1,$3,$4,$5,'ACTIVE',$6,0)`,
    [
      randomUUID(),
      phaseId,
      evalAccount,
      `PA-${randomUUID().slice(0, 12)}`,
      Math.floor(Math.random() * 1_000_000_000) + 1,
      T0,
    ],
  );
  await q(
    `INSERT INTO funded_account_instances(id,funded_account_id,trading_account_id,instance_number,
       status,started_at) VALUES($1,$2,$3,1,'ACTIVE',$4)`,
    [randomUUID(), fundedId, fundedAccount, T0],
  );
  return { userId, challengeId, fundedId, evalAccount, fundedAccount };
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

const mapAccount = (lifecycleId: string, accountId: string) =>
  insert("account_lifecycle_accounts", {
    trading_account_id: accountId,
    lifecycle_id: lifecycleId,
    ordinal: 1,
  });

const activate = (id: string, activatedAt: Date) =>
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

/** A non-adopted OPEN lifecycle. The clock must not precede `activatedAt`. */
async function openLifecycle(scope: Scope, w: World, activatedAt: Date): Promise<Open> {
  const id = await newLifecycle(scope, w);
  const account = scope === "EVALUATION" ? w.evalAccount : w.fundedAccount;
  await mapAccount(id, account);
  await activate(id, activatedAt);
  return { id, account, w };
}

interface AdoptionOptions {
  activatedAt?: Date;
  subscriptionId?: string | null;
  adoptedAt?: Date;
}

/** Design F5 order for one account: lifecycle PENDING, mapping, ADOPTED row (adopted_at = clock), OPEN. */
async function adoptedLifecycle(
  scope: Scope,
  w: World,
  options: AdoptionOptions = {},
): Promise<Open> {
  const id = await newLifecycle(scope, w);
  const account = scope === "EVALUATION" ? w.evalAccount : w.fundedAccount;
  await mapAccount(id, account);
  await setClock(options.adoptedAt ?? AD);
  await insertAdoption(q, account, id, options.subscriptionId ?? null);
  await activate(id, options.activatedAt ?? ACT_PAST);
  return { id, account, w };
}

type Run = (sql: string, params?: readonly unknown[]) => Promise<unknown>;
function insertAdoption(
  run: Run,
  account: string,
  lifecycleId: string,
  subscriptionId: string | null,
): Promise<unknown> {
  return run(
    `INSERT INTO account_lifecycle_adoptions(trading_account_id,lifecycle_id,subscription_id,policy_version,
       previous_account_status,disposition,evidence,evidence_sha256)
     VALUES($1,$2,$3,'phase9-u1-test','ACTIVE','ADOPTED',$4::jsonb,
            encode(sha256(convert_to($4::jsonb::text,'UTF8')),'hex'))`,
    [
      account,
      lifecycleId,
      subscriptionId,
      JSON.stringify({
        previousState: { status: "ACTIVE" },
        valueSources: { activatedAt: "test" },
      }),
    ],
  );
}

async function orderAt(account: string, when: Date, orderType = "MARKET"): Promise<string> {
  await setClock(when);
  const id = randomUUID();
  await q(
    `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,
       requested_price,status,created_at,version)
     VALUES($1::uuid,$2,$1::text,$3,'BUY','EURUSD',1,$4,'ACCEPTED',public.prop_venturas_risk_now(),0)`,
    [id, account, orderType, orderType === "MARKET" ? null : 1.2],
  );
  return id;
}

async function executionAt(
  account: string,
  when: Date,
  type = "OPEN",
  closeReason: string | null = null,
): Promise<string> {
  await setClock(when);
  const id = randomUUID();
  await q(
    `INSERT INTO trade_executions(id,trading_account_id,execution_type,close_reason,symbol,side,volume,
       execution_price,executed_at,created_at)
     VALUES($1,$2,$3,$4,'EURUSD','BUY',1,1.1,public.prop_venturas_risk_now(),public.prop_venturas_risk_now())`,
    [id, account, type, closeReason],
  );
  return id;
}

type SourceKind = "ORDER" | "OPEN" | "CLOSE";
/** The qualifying event row for a source, written on the guarded path (effective_at is trigger-owned). */
async function addEvent(
  lc: Open,
  kind: SourceKind,
  sourceId: string,
  over: Row = {},
): Promise<string> {
  const id = randomUUID();
  const shape: Row =
    kind === "ORDER"
      ? {
          source_type: "ORDER",
          event_kind: "ORDER_ACCEPTED",
          actor_class: "TRADER",
          reason_code: "MARKET",
        }
      : kind === "OPEN"
        ? {
            source_type: "TRADE_EXECUTION",
            event_kind: "TRADE_OPENED",
            actor_class: "TRADER",
            reason_code: "OPEN",
          }
        : {
            source_type: "TRADE_EXECUTION",
            event_kind: "TRADE_CLOSED",
            actor_class: "TRADER",
            reason_code: "MANUAL",
          };
  await insert("account_activity_events", {
    id,
    lifecycle_id: lc.id,
    trading_account_id: lc.account,
    source_id: sourceId,
    source_version: 0,
    ...shape,
    ...over,
  });
  return id;
}

const effectiveOf = async (eventId: string): Promise<string> =>
  String(
    must(
      (
        await q(`SELECT ${TS("effective_at")} AS e FROM account_activity_events WHERE id=$1`, [
          eventId,
        ])
      ).rows[0],
    )["e"],
  );

const applyActivity = (lifecycleId: string, eventId: string) =>
  q(
    `UPDATE account_lifecycles l SET last_qualifying_activity_event_id = e.id,
       last_qualifying_activity_at = e.effective_at,
       inactivity_deadline_at = e.effective_at + interval '240 hours', version = l.version + 1
     FROM account_activity_events e WHERE e.id = $2 AND l.id = $1`,
    [lifecycleId, eventId],
  );

const lifecycleView = async (id: string) =>
  must(
    (
      await q(
        `SELECT ${TS("last_qualifying_activity_at")} AS last, ${TS("inactivity_deadline_at")} AS deadline
           FROM account_lifecycles WHERE id=$1`,
        [id],
      )
    ).rows[0],
  );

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

async function newCheckout(userId: string): Promise<string> {
  return insertChallengeCheckoutFixture(db, {
    userId,
    challengeProductId: await weeklyProduct(),
    productSnapshot: { fixture: "rolling-adoption-schema" },
    unitBaseAmount: "49.00000000",
    unitFinalAmount: "49.00000000",
    createdAt: T0,
  });
}

const MONDAY_PAID_THROUGH = new Date("2026-11-09T00:00:00.000Z");
type SubscriptionKind = "EVALUATION" | "SHARED";
/** Legacy (NULL scope) Monday-calendar row; `SHARED` is the N4 evaluation-plus-funded shape. */
async function addLegacySubscription(
  w: World,
  kind: SubscriptionKind,
  paidThrough: Date | null = MONDAY_PAID_THROUGH,
): Promise<string> {
  const id = randomUUID();
  await insert("weekly_subscriptions", {
    id,
    user_id: w.userId,
    initial_checkout_id: await newCheckout(w.userId),
    evaluation_challenge_id: w.challengeId,
    funded_account_id: kind === "SHARED" ? w.fundedId : null,
    account_size: "100000.00000000",
    weekly_fee: "49.00000000",
    unlock_fee: "147.00000000",
    renewal_anchor: new Date("2026-10-19T00:00:00.000Z"),
    paid_through: paidThrough,
    billing_state: paidThrough ? "PAID" : "PENDING",
    created_at: T0,
    updated_at: T0,
  });
  return id;
}

const MONDAY0 = Date.UTC(2026, 9, 26);
const WEEK_MS = 7 * 24 * HOUR;
/** Legacy Monday-calendar obligation; each `weeksBack` is a distinct calendar week of the subscription. */
async function addLegacyObligation(subscriptionId: string, weeksBack = 0): Promise<string> {
  const id = randomUUID();
  const start = new Date(MONDAY0 - weeksBack * WEEK_MS);
  await insert("billing_obligations", {
    id,
    subscription_id: subscriptionId,
    purpose: "SUBSCRIPTION_RENEWAL",
    period_start: start,
    period_end: new Date(start.getTime() + WEEK_MS),
    deadline: start,
    amount: "49.00000000",
    commission_basis: "49.00000000",
    state: "DUE",
    idempotency_key: `u1-${randomUUID()}`,
    created_at: T0,
    updated_at: T0,
  });
  return id;
}

/** A CONFIRMED legacy renewal payment for the obligation (the shape the legacy period guard requires). */
async function addLegacyPayment(userId: string, obligationId: string): Promise<string> {
  const id = randomUUID();
  await insert("payments", {
    id,
    public_payment_id: `PAY-${id.slice(0, 12)}`,
    idempotency_key: `u1-pay-${id}`,
    user_id: userId,
    purpose: "SUBSCRIPTION_RENEWAL",
    billing_obligation_id: obligationId,
    asset: "USDT",
    status: "CONFIRMED",
    provider: "u1-test",
    created_at: T0,
    updated_at: T0,
  });
  return id;
}

const legacyPeriod = (
  subscriptionId: string,
  obligationId: string,
  paymentId: string,
  weeksBack: number,
) => {
  const start = new Date(MONDAY0 - weeksBack * WEEK_MS);
  return legacyQ(
    `INSERT INTO billing_periods(id,subscription_id,obligation_id,payment_id,period_start,period_end,created_at)
     VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6)`,
    [subscriptionId, obligationId, paymentId, start, new Date(start.getTime() + WEEK_MS), T0],
  );
};

const subscriptionView = async (id: string) =>
  must(
    (
      await q(
        `SELECT scope, plan, price_version_id, ${TS("activated_at")} AS activated,
                ${TS("paid_through")} AS paid_through
           FROM weekly_subscriptions WHERE id=$1`,
        [id],
      )
    ).rows[0],
  );

const UPGRADE_SQL = `UPDATE weekly_subscriptions SET scope='EVALUATION', plan='ONE_STEP',
  activated_at='2026-10-19T12:00:00Z'::timestamptz WHERE id=$1`;

beforeAll(async () => {
  const authorization = authorizeDestructiveTestDatabase(loadDatabaseToolingConfig());
  main = await createIsolatedTestDatabase({ authorization, migrationsFolder });
  gen = await createIsolatedTestDatabase({ authorization, migrationsFolder });
}, 180_000);
afterAll(async () => {
  for (const database of [main, gen]) {
    if (database) {
      await database.close();
      await database.destroy();
    }
  }
});

// ---------------------------------------------------------------------------------------------
// T1 fresh chain
// ---------------------------------------------------------------------------------------------

describe("T1 fresh chain: migration 0066 objects and the Phase 3 guards for non-adopted accounts", () => {
  beforeAll(() => {
    db = main;
  });
  beforeEach(async () => {
    db = main;
    await setClock(T0);
  });

  it("applies the journaled chain with 0066 at index 66 (0067 and 0068 follow)", async () => {
    const journal = JSON.parse(
      readFileSync(
        fileURLToPath(new URL("./migrations/meta/_journal.json", import.meta.url)),
        "utf8",
      ),
    ) as {
      entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
    };
    const last = must(journal.entries[66]);
    expect(last).toEqual({
      idx: 66,
      version: "7",
      when: 1794043200000,
      tag: "0066_lifecycle_adoption_authority",
      breakpoints: true,
    });
    expect(journal.entries[65]?.when).toBe(1793956800000);
    expect(last.when - must(journal.entries[65]).when).toBe(86_400_000);
    const applied = Number(
      must((await q("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations")).rows[0])["n"],
    );
    expect(applied).toBe(journal.entries.length);
    expect(applied).toBe(69);
    const tables = Number(
      must(
        (
          await q(
            `SELECT count(*)::int AS n FROM information_schema.tables
              WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
          )
        ).rows[0],
      )["n"],
    );
    expect(tables).toBe(180);
  });

  it("creates exactly the two tables, the functions and the uniquely named lifecycle_authority triggers", async () => {
    const tables = await q(
      `SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r'
          AND relname IN ('lifecycle_authority_state','legacy_billing_dispositions') ORDER BY relname`,
    );
    expect(tables.rows.map((r) => r["relname"])).toEqual([
      "legacy_billing_dispositions",
      "lifecycle_authority_state",
    ]);
    const functions = await q(
      `SELECT proname FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname = ANY($1) ORDER BY proname`,
      [
        [
          "guard_legacy_billing_barrier",
          "guard_legacy_billing_disposition_insert",
          "guard_lifecycle_authority_state",
          "rolling_authority_live",
        ],
      ],
    );
    expect(functions.rows.map((r) => r["proname"])).toEqual([
      "guard_legacy_billing_barrier",
      "guard_legacy_billing_disposition_insert",
      "guard_lifecycle_authority_state",
      "rolling_authority_live",
    ]);
    const triggers = await q(
      `SELECT t.tgname, c.relname FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
        WHERE NOT t.tgisinternal AND (t.tgname LIKE 'lifecycle_authority_%' OR t.tgname LIKE 'legacy_billing_dispositions_%')
        ORDER BY t.tgname`,
    );
    expect(triggers.rows.map((r) => `${String(r["tgname"])}|${String(r["relname"])}`)).toEqual([
      "legacy_billing_dispositions_append_only|legacy_billing_dispositions",
      "legacy_billing_dispositions_insert_guard|legacy_billing_dispositions",
      "legacy_billing_dispositions_no_truncate|legacy_billing_dispositions",
      "lifecycle_authority_b1_billing_obligations|billing_obligations",
      "lifecycle_authority_b2_billing_periods|billing_periods",
      "lifecycle_authority_b3_weekly_subscriptions|weekly_subscriptions",
      "lifecycle_authority_b4_payments|payments",
      "lifecycle_authority_b5_risk_breaches|risk_breaches",
      "lifecycle_authority_state_guard|lifecycle_authority_state",
      "lifecycle_authority_state_no_truncate|lifecycle_authority_state",
    ]);
    expect(MIGRATION_SQL).not.toMatch(/CONCURRENTLY/i);
    expect(MIGRATION_SQL).not.toMatch(
      /\b(UPDATE|DELETE FROM)\s+(public\.)?"?(challenge_products|subscription_price_versions|trading_accounts|weekly_subscriptions)\b/i,
    );
  });

  it("seeds the generation row PREPARING at generation 0 and the migration is inert", async () => {
    const row = must((await q("SELECT * FROM lifecycle_authority_state")).rows[0]);
    expect(row).toMatchObject({
      singleton: true,
      generation: 0,
      phase: "PREPARING",
      manifest_sha256: null,
      watermark: null,
      frozen_at: null,
      switched_at: null,
      version: "0",
    });
    expect(must((await q("SELECT public.rolling_authority_live() AS live")).rows[0])["live"]).toBe(
      false,
    );
    expect(
      Number(
        must((await q("SELECT count(*)::int AS n FROM legacy_billing_dispositions")).rows[0])["n"],
      ),
    ).toBe(0);
    const state = await readAuthorityState(db.client);
    expect(state).toMatchObject({ phase: "PREPARING", generation: 0, version: 0n });
    await expect(assertAuthorityLive(db.client)).rejects.toMatchObject({
      code: "AUTHORITY_GENERATION_MISMATCH",
    });
    await expect(assertAuthorityState(db.client, "PREPARING")).resolves.toMatchObject({
      phase: "PREPARING",
    });
  });

  it("legacy_billing_dispositions binds a legacy obligation, is append-only and validates its evidence", async () => {
    const w = await newWorld();
    const sub = await addLegacySubscription(w, "EVALUATION");
    const other = await addLegacySubscription(await newWorld(), "EVALUATION");
    const obligation = await addLegacyObligation(sub);
    const evidence = JSON.stringify({ fixture: "u1", obligation });
    const insertDisposition = (over: Row = {}) =>
      q(
        `INSERT INTO legacy_billing_dispositions(obligation_id,subscription_id,disposition,bound_amount,invoice_id,
           evidence,evidence_sha256)
         VALUES($1,$2,$3,$4,$5,$6::jsonb,COALESCE($7,encode(sha256(convert_to($6::jsonb::text,'UTF8')),'hex')))`,
        [
          over["obligation"] ?? obligation,
          over["subscription"] ?? sub,
          over["disposition"] ?? "ISSUED_UNPAID_RETAIN_IF_PAID",
          over["amount"] === undefined ? "49.00000000" : over["amount"],
          over["invoice"] === undefined ? "INV-1" : over["invoice"],
          evidence,
          over["sha"] ?? null,
        ],
      );
    await rejects(
      insertDisposition({ subscription: other }),
      /LEGACY_DISPOSITION_OBLIGATION/,
      "23514",
    );
    await rejects(
      insertDisposition({ disposition: "SOMETHING_ELSE" }),
      /legacy_billing_dispositions_disposition_check/,
    );
    await rejects(
      insertDisposition({ invoice: null }),
      /legacy_billing_dispositions_retained_check/,
    );
    await rejects(insertDisposition({ amount: "-1" }), /legacy_billing_dispositions_amount_check/);
    await rejects(
      insertDisposition({ sha: "0".repeat(64) }),
      /legacy_billing_dispositions_evidence_check/,
    );
    await setClock(H1);
    await insertDisposition();
    const stored = must(
      (
        await q(
          `SELECT ${TS("recorded_at")} AS at, bound_amount::text AS amount FROM legacy_billing_dispositions WHERE obligation_id=$1`,
          [obligation],
        )
      ).rows[0],
    );
    expect(stored).toEqual({ at: text(H1), amount: "49.00000000" });
    await rejects(insertDisposition(), /duplicate key|legacy_billing_dispositions_pkey/);
    await rejects(
      q("UPDATE legacy_billing_dispositions SET invoice_id='X'"),
      /AUDIT_EVIDENCE_IMMUTABLE/,
      "23514",
    );
    await rejects(
      q("DELETE FROM legacy_billing_dispositions"),
      /AUDIT_EVIDENCE_IMMUTABLE/,
      "23514",
    );
    await rejects(q("TRUNCATE legacy_billing_dispositions"), /AUDIT_EVIDENCE_IMMUTABLE/, "23514");
  });

  it("differential: a non-adopted activity event takes the database clock, never its source time", async () => {
    const w = await newWorld();
    const source = await orderAt(w.evalAccount, H1);
    await setClock(T0);
    const lc = await openLifecycle("EVALUATION", w, ACT_PAST);
    await setClock(H3);
    const event = await addEvent(lc, "ORDER", source);
    expect(await effectiveOf(event)).toBe(text(H3));
    await applyActivity(lc.id, event);
    expect(await lifecycleView(lc.id)).toEqual({ last: text(H3), deadline: text(plus(H3, 240)) });
  });

  it("differential: activity at or after the deadline is still refused for a non-adopted account", async () => {
    const w = await newWorld();
    const source = await orderAt(w.evalAccount, H1);
    await setClock(T0);
    const lc = await openLifecycle("EVALUATION", w, ACT_OLD);
    await setClock(H3);
    await rejects(addEvent(lc, "ORDER", source), /ACCOUNT_ACTIVITY_AFTER_DEADLINE/, "23514");
    // A late event crafted past the event guard still cannot move the deadline (ACTIVITY_LATE).
    const late = randomUUID();
    await unguarded("account_activity_events", () =>
      addEvent(lc, "ORDER", source, { id: late, effective_at: H3 }),
    );
    await rejects(applyActivity(lc.id, late), /ACCOUNT_LIFECYCLE_ACTIVITY_LATE/, "23514");
  });

  it("differential: legacy and rolling subscription snapshot messages are unchanged", async () => {
    const w = await newWorld();
    const sub = await addLegacySubscription(w, "EVALUATION");
    await rejects(
      q(
        "UPDATE weekly_subscriptions SET scope='EVALUATION', plan='ONE_STEP', activated_at=$2 WHERE id=$1",
        [sub, T0],
      ),
      /SUBSCRIPTION_SNAPSHOT_IMMUTABLE/,
      "23514",
    );
    await rejects(
      q(
        "UPDATE weekly_subscriptions SET weekly_fee='50.00000000', unlock_fee='150.00000000' WHERE id=$1",
        [sub],
      ),
      /SUBSCRIPTION_SNAPSHOT_IMMUTABLE/,
      "23514",
    );
    await rejects(
      q("UPDATE weekly_subscriptions SET paid_through='2026-11-02T00:00:00Z' WHERE id=$1", [sub]),
      /SUBSCRIPTION_SNAPSHOT_IMMUTABLE/,
      "23514",
    );
    await rejects(
      q("DELETE FROM weekly_subscriptions WHERE id=$1", [sub]),
      /SUBSCRIPTION_SNAPSHOT_IMMUTABLE/,
      "23514",
    );
    const rolling = randomUUID();
    await insert("weekly_subscriptions", {
      id: rolling,
      user_id: w.userId,
      initial_checkout_id: await newCheckout(w.userId),
      scope: "EVALUATION",
      plan: "ONE_STEP",
      account_size: "100000.00000000",
      weekly_fee: "49.00000000",
      billing_state: "PENDING",
      created_at: T0,
      updated_at: T0,
    });
    await rejects(
      q(
        "UPDATE weekly_subscriptions SET activated_at='2026-11-02T00:00:00Z', paid_through='2026-11-09T00:00:00Z' WHERE id=$1",
        [rolling],
      ),
      /SUBSCRIPTION_PAID_THROUGH_REQUIRES_GRANT/,
      "23514",
    );
    await rejects(
      q("UPDATE weekly_subscriptions SET plan='TWO_STEP' WHERE id=$1", [rolling]),
      /SUBSCRIPTION_SNAPSHOT_IMMUTABLE/,
      "23514",
    );
  });
});

// ---------------------------------------------------------------------------------------------
// T2 generation machine and barriers (one database, walked once to LIVE)
// ---------------------------------------------------------------------------------------------

describe("T2 owner generation machine and legacy billing barriers", () => {
  const SHA = "ab".repeat(32);
  const WATERMARK = { rows: { payments: 0 }, digests: { payments: "0" } };
  let legacySubscription: string;
  let legacyObligation: string;
  let liveObligation: string;
  let livePayment: string;
  let rollingUserId: string;
  let rollingCheckout: string;
  let world: World;
  const phase = async () =>
    must(
      (await q("SELECT phase, generation, version::text AS version FROM lifecycle_authority_state"))
        .rows[0],
    );
  const move = (set: string, params: readonly unknown[] = []) =>
    q(`UPDATE lifecycle_authority_state SET ${set} WHERE singleton`, params);

  let weeksBack = 10;
  const legacyObligationInsert = () => addLegacyObligation(legacySubscription, weeksBack++);
  const legacyBreach = (ruleType: string) =>
    q(
      `INSERT INTO risk_breaches(id,trading_account_id,lifecycle_version,breach_key,profile_type,rule_type,
         observed_balance,observed_equity,evidence,status,detected_at,created_at)
       SELECT gen_random_uuid(),id,version+1,$2,'FUNDED',$3,balance,equity_snapshot,'{}'::jsonb,'PROCESSING',$4,$4
         FROM trading_accounts WHERE id=$1`,
      [world.fundedAccount, `u1-${randomUUID()}`, ruleType, T0],
    );
  const garbagePeriod = (kind: string | null) =>
    legacyQ(
      "INSERT INTO billing_periods(id,subscription_id,kind) VALUES(gen_random_uuid(),$1,$2)",
      [legacySubscription, kind],
    );
  const garbageObligation = (weeks: number | null) =>
    legacyQ(
      "INSERT INTO billing_obligations(id,subscription_id,purchased_weeks) VALUES(gen_random_uuid(),$1,$2)",
      [legacySubscription, weeks],
    );
  const garbagePayment = (obligation: string | null) =>
    q("INSERT INTO payments(id,billing_obligation_id) VALUES(gen_random_uuid(),$1)", [obligation]);

  beforeAll(async () => {
    db = gen;
    await setClock(T0);
    world = await newWorld();
    legacySubscription = await addLegacySubscription(world, "EVALUATION");
    legacyObligation = await addLegacyObligation(legacySubscription, 5);
    liveObligation = await addLegacyObligation(legacySubscription, 6);
    livePayment = await addLegacyPayment(world.userId, liveObligation);
    rollingUserId = (await newWorld()).userId;
    rollingCheckout = await newCheckout(rollingUserId);
  });
  beforeEach(async () => {
    db = gen;
    await setClock(T0);
  });

  it("PREPARING: only PREPARING to FROZEN is legal; every other write is refused", async () => {
    expect(await phase()).toEqual({ phase: "PREPARING", generation: 0, version: "0" });
    await rejects(
      move(
        "phase='LIVE', generation=1, manifest_sha256=$1, watermark=$2::jsonb, frozen_at=now(), switched_at=now(), version=version+1",
        [SHA, JSON.stringify(WATERMARK)],
      ),
      /LIFECYCLE_AUTHORITY_TRANSITION: PREPARING -> LIVE/,
      "23514",
    );
    await rejects(
      move("version=version+1, phase='PREPARING'"),
      /LIFECYCLE_AUTHORITY_TRANSITION: PREPARING -> PREPARING/,
      "23514",
    );
    await rejects(move("phase='FROZEN', frozen_at=now()"), /LIFECYCLE_AUTHORITY_VERSION/, "23514");
    await rejects(
      move("phase='FROZEN', frozen_at=now(), version=version+2"),
      /LIFECYCLE_AUTHORITY_VERSION/,
      "23514",
    );
    await rejects(
      move("phase='FROZEN', generation=1, frozen_at=now(), version=version+1"),
      /lifecycle_authority_state_phase_check/,
      "23514",
    );
    await rejects(
      move("phase='BOGUS', version=version+1"),
      /LIFECYCLE_AUTHORITY_TRANSITION/,
      "23514",
    );
    await rejects(
      q("INSERT INTO lifecycle_authority_state(generation,phase) VALUES(0,'PREPARING')"),
      /duplicate key|lifecycle_authority_state_pkey/,
      "23505",
    );
    await rejects(
      q(
        "INSERT INTO lifecycle_authority_state(singleton,generation,phase) VALUES(false,0,'PREPARING')",
      ),
      /lifecycle_authority_state_singleton_check|duplicate key/,
    );
    await rejects(
      q("DELETE FROM lifecycle_authority_state"),
      /LIFECYCLE_AUTHORITY_IMMUTABLE/,
      "23514",
    );
    await rejects(
      q("TRUNCATE lifecycle_authority_state"),
      /LIFECYCLE_AUTHORITY_IMMUTABLE/,
      "23514",
    );
    expect(await phase()).toEqual({ phase: "PREPARING", generation: 0, version: "0" });
  });

  it("B1 to B5 are inert while PREPARING: legacy-shaped writes are not refused", async () => {
    expect(must((await q("SELECT public.rolling_authority_live() AS live")).rows[0])["live"]).toBe(
      false,
    );
    await legacyObligationInsert();
    await addLegacySubscription(await newWorld(), "EVALUATION");
    await q("UPDATE weekly_subscriptions SET paid_through='2026-11-16T00:00:00Z' WHERE id=$1", [
      legacySubscription,
    ]);
    await legacyBreach("FUNDED_INACTIVITY");
    // a complete legacy payment and period are admitted while PREPARING (B2 and B4 inert)
    const obligation = await legacyObligationInsert();
    const payment = await addLegacyPayment(world.userId, obligation);
    await legacyPeriod(legacySubscription, obligation, payment, weeksBack - 1);
    expect(
      Number(
        must(
          (
            await q("SELECT count(*)::int AS n FROM billing_periods WHERE obligation_id=$1", [
              obligation,
            ])
          ).rows[0],
        )["n"],
      ),
    ).toBe(1);
  });

  it("the test fixture walks the real transitions (FROZEN, abort, FROZEN) and barriers stay inert", async () => {
    await expect(setAuthorityStateForTest(gen, "PREPARING")).resolves.toBeUndefined();
    await setAuthorityStateForTest(gen, "FROZEN");
    expect(await phase()).toEqual({ phase: "FROZEN", generation: 0, version: "1" });
    const frozen = must(
      (await q(`SELECT ${TS("frozen_at")} AS at FROM lifecycle_authority_state`)).rows[0],
    );
    expect(frozen["at"]).toBe(text(T0));
    await expect(assertAuthorityState(gen.client, "FROZEN")).resolves.toMatchObject({
      phase: "FROZEN",
      version: 1n,
    });
    await expect(assertAuthorityLive(gen.client)).rejects.toMatchObject({
      code: "AUTHORITY_GENERATION_MISMATCH",
    });
    await legacyObligationInsert();
    await legacyBreach("FUNDED_INACTIVITY");
    await setAuthorityStateForTest(gen, "PREPARING");
    expect(
      must(
        (
          await q(
            "SELECT phase, manifest_sha256, watermark, frozen_at, version::text AS version FROM lifecycle_authority_state",
          )
        ).rows[0],
      ),
    ).toEqual({
      phase: "PREPARING",
      manifest_sha256: null,
      watermark: null,
      frozen_at: null,
      version: "2",
    });
    await setAuthorityStateForTest(gen, "FROZEN");
    expect(await phase()).toEqual({ phase: "FROZEN", generation: 0, version: "3" });
  });

  it("FROZEN: FROZEN to LIVE needs generation 1, a sha256 and a watermark object; FROZEN to FROZEN is refused", async () => {
    await rejects(
      move("phase='FROZEN', version=version+1"),
      /LIFECYCLE_AUTHORITY_TRANSITION: FROZEN -> FROZEN/,
      "23514",
    );
    const live = (set: string, params: readonly unknown[] = []) =>
      move(`phase='LIVE', version=version+1, ${set}`, params);
    await rejects(
      live("generation=1, watermark=$1::jsonb", [JSON.stringify(WATERMARK)]),
      /lifecycle_authority_state_phase_check/,
      "23514",
    );
    await rejects(
      live("generation=1, manifest_sha256=$1", [SHA]),
      /lifecycle_authority_state_phase_check/,
      "23514",
    );
    await rejects(
      live("generation=1, manifest_sha256='XYZ', watermark=$1::jsonb", [JSON.stringify(WATERMARK)]),
      /lifecycle_authority_state_phase_check/,
      "23514",
    );
    await rejects(
      live("generation=1, manifest_sha256=$1, watermark='[]'::jsonb", [SHA]),
      /lifecycle_authority_state_phase_check/,
      "23514",
    );
    await rejects(
      live("generation=0, manifest_sha256=$1, watermark=$2::jsonb", [
        SHA,
        JSON.stringify(WATERMARK),
      ]),
      /lifecycle_authority_state_phase_check/,
      "23514",
    );
    await rejects(
      live("generation=2, manifest_sha256=$1, watermark=$2::jsonb", [
        SHA,
        JSON.stringify(WATERMARK),
      ]),
      /lifecycle_authority_state_phase_check/,
      "23514",
    );
    expect(await phase()).toEqual({ phase: "FROZEN", generation: 0, version: "3" });
  });

  it("LIVE: the real transition succeeds once, stamps trigger-owned instants and is final", async () => {
    await setClock(AD);
    await move(
      "phase='LIVE', generation=1, manifest_sha256=$1, watermark=$2::jsonb, version=version+1",
      [SHA, JSON.stringify(WATERMARK)],
    );
    const row = must(
      (
        await q(
          `SELECT phase, generation, manifest_sha256, watermark, ${TS("frozen_at")} AS frozen, ${TS("switched_at")} AS switched,
                  ${TS("updated_at")} AS updated, version::text AS version FROM lifecycle_authority_state`,
        )
      ).rows[0],
    );
    expect(row).toEqual({
      phase: "LIVE",
      generation: 1,
      manifest_sha256: SHA,
      watermark: WATERMARK,
      frozen: text(T0),
      switched: text(AD),
      updated: text(AD),
      version: "4",
    });
    expect(must((await q("SELECT public.rolling_authority_live() AS live")).rows[0])["live"]).toBe(
      true,
    );
    const snapshot = await assertAuthorityLive(gen.client);
    expect(snapshot).toMatchObject({
      phase: "LIVE",
      generation: ROLLING_AUTHORITY_GENERATION,
      manifestSha256: SHA,
      version: 4n,
    });
    await assertAuthorityState(gen.client, "LIVE");
    await rejects(assertAuthorityState(gen.client, "FROZEN"), /AUTHORITY_GENERATION_MISMATCH/);
    for (const set of [
      "watermark='{}'::jsonb, version=version+1",
      "phase='PREPARING', generation=0, manifest_sha256=NULL, watermark=NULL, frozen_at=NULL, switched_at=NULL, version=version+1",
      "phase='FROZEN', generation=0, switched_at=NULL, version=version+1",
    ]) {
      await rejects(move(set), /LIFECYCLE_AUTHORITY_FINAL/, "23514");
    }
    await rejects(
      q("DELETE FROM lifecycle_authority_state"),
      /LIFECYCLE_AUTHORITY_IMMUTABLE/,
      "23514",
    );
    await rejects(
      q("TRUNCATE lifecycle_authority_state"),
      /LIFECYCLE_AUTHORITY_IMMUTABLE/,
      "23514",
    );
    await expect(setAuthorityStateForTest(gen, "LIVE")).resolves.toBeUndefined();
    await expect(setAuthorityStateForTest(gen, "FROZEN")).rejects.toBeInstanceOf(
      UnsafeTestDatabaseError,
    );
  });

  it("LIVE: B1 to B5 refuse legacy-shaped writers with LEGACY_BILLING_RETIRED (SQLSTATE 23514)", async () => {
    await rejects(legacyObligationInsert(), /LEGACY_BILLING_RETIRED: billing_obligations/, "23514");
    await rejects(garbageObligation(null), /LEGACY_BILLING_RETIRED: billing_obligations/, "23514");
    await rejects(
      legacyPeriod(legacySubscription, liveObligation, livePayment, 6),
      /LEGACY_BILLING_RETIRED: billing_periods/,
      "23514",
    );
    await rejects(garbagePeriod(null), /BILLING_PERIOD_AUTHORITY_MISMATCH|LEGACY_BILLING_RETIRED/);
    await rejects(
      addLegacySubscription(await newWorldForLive(), "EVALUATION"),
      /LEGACY_BILLING_RETIRED: weekly_subscriptions/,
      "23514",
    );
    await rejects(
      q("UPDATE weekly_subscriptions SET paid_through='2026-11-23T00:00:00Z' WHERE id=$1", [
        legacySubscription,
      ]),
      /LEGACY_BILLING_RETIRED: weekly_subscriptions/,
      "23514",
    );
    await rejects(garbagePayment(legacyObligation), /LEGACY_BILLING_RETIRED: payments/, "23514");
    await rejects(
      addLegacyPayment(world.userId, legacyObligation),
      /LEGACY_BILLING_RETIRED: payments/,
      "23514",
    );
    await rejects(
      legacyBreach("FUNDED_INACTIVITY"),
      /LEGACY_BILLING_RETIRED: risk_breaches/,
      "23514",
    );
  });

  it("LIVE: rolling-shaped and unrelated writes are not touched by the barriers", async () => {
    const rolling = randomUUID();
    await insert("weekly_subscriptions", {
      id: rolling,
      user_id: rollingUserId,
      initial_checkout_id: rollingCheckout,
      scope: "EVALUATION",
      plan: "ONE_STEP",
      account_size: "100000.00000000",
      weekly_fee: "49.00000000",
      billing_state: "PENDING",
      created_at: T0,
      updated_at: T0,
    });
    await q(
      "UPDATE weekly_subscriptions SET paid_through = paid_through, billing_state = billing_state WHERE id=$1",
      [legacySubscription],
    );
    await q("UPDATE weekly_subscriptions SET updated_at = $2 WHERE id=$1", [
      legacySubscription,
      AD,
    ]);
    await legacyBreach("FUNDED_DAILY_LOSS");
    await notBarrier(garbageObligation(1));
    await rejects(garbageObligation(1), /null value|violates/);
    await rejects(
      garbagePeriod("INITIAL"),
      /BILLING_PERIOD_AUTHORITY_MISMATCH|null value|violates/,
    );
    await notBarrier(garbagePeriod("INITIAL"));
    await rejects(garbagePayment(null), /null value|violates/);
  });

  async function newWorldForLive(): Promise<World> {
    // A legacy subscription needs its own challenge; the helper world is created before LIVE-only assertions.
    return newWorld();
  }
});

// ---------------------------------------------------------------------------------------------
// T3 adoption branches of the three replaced guards
// ---------------------------------------------------------------------------------------------

describe("T3 adoption-aware guards", () => {
  beforeAll(() => {
    db = main;
  });
  beforeEach(async () => {
    db = main;
    await setClock(T0);
  });

  it("an ADOPTED order source takes its own created_at as effective_at and moves the deadline from it", async () => {
    const w = await newWorld();
    const order = await orderAt(w.evalAccount, H1);
    const lc = await adoptedLifecycle("EVALUATION", w);
    const event = await addEvent(lc, "ORDER", order);
    expect(await effectiveOf(event)).toBe(text(H1));
    expect(
      must(
        (
          await q(
            "SELECT adopted_at FROM account_lifecycle_adoptions WHERE trading_account_id=$1",
            [w.evalAccount],
          )
        ).rows[0],
      )["adopted_at"],
    ).toEqual(AD);
    await applyActivity(lc.id, event);
    expect(await lifecycleView(lc.id)).toEqual({ last: text(H1), deadline: text(plus(H1, 240)) });
  });

  it("an ADOPTED opening fill and an ADOPTED trader close each take their executed_at", async () => {
    const w = await newWorld();
    const opened = await executionAt(w.evalAccount, H1, "OPEN");
    const closed = await executionAt(w.evalAccount, H2, "CLOSE", "MANUAL");
    const lc = await adoptedLifecycle("EVALUATION", w);
    const first = await addEvent(lc, "OPEN", opened);
    expect(await effectiveOf(first)).toBe(text(H1));
    await applyActivity(lc.id, first);
    const second = await addEvent(lc, "CLOSE", closed);
    expect(await effectiveOf(second)).toBe(text(H2));
    await applyActivity(lc.id, second);
    expect(await lifecycleView(lc.id)).toEqual({ last: text(H2), deadline: text(plus(H2, 240)) });
  });

  it("a source created after adopted_at keeps the database clock (no backdating channel)", async () => {
    const w = await newWorld();
    const lc = await adoptedLifecycle("EVALUATION", w);
    const order = await orderAt(w.evalAccount, POST_SOURCE);
    await setClock(POST_CLOCK);
    const event = await addEvent(lc, "ORDER", order);
    expect(await effectiveOf(event)).toBe(text(POST_CLOCK));
    expect(await effectiveOf(event)).not.toBe(text(POST_SOURCE));
    await applyActivity(lc.id, event);
  });

  it("an event for another lifecycle, account or an account without an ADOPTED row is unchanged", async () => {
    const w = await newWorld();
    const adopted = await adoptedLifecycle("EVALUATION", w);
    expect(adopted.id).toBeTruthy();
    // an adopted account's adoption row never reaches another world's lifecycle
    const w2 = await newWorld();
    const source = await orderAt(w2.evalAccount, H1);
    await setClock(T0);
    const plain = await openLifecycle("EVALUATION", w2, ACT_PAST);
    await setClock(H3);
    expect(await effectiveOf(await addEvent(plain, "ORDER", source))).toBe(text(H3));
  });

  it("a QUARANTINED row or a row of another lifecycle does not enable the branch", async () => {
    const w = await newWorld();
    const source = await orderAt(w.evalAccount, H1);
    await setClock(AD);
    await insert("account_lifecycle_adoptions", {
      trading_account_id: w.evalAccount,
      lifecycle_id: null,
      policy_version: "phase9-u1-test",
      previous_account_status: "ACTIVE",
      disposition: "QUARANTINED",
      reason: "quarantined for the T3 negative case, evidence gap",
      evidence: JSON.stringify({ previousState: {}, valueSources: {} }),
      evidence_sha256: must(
        (
          await q(`SELECT encode(sha256(convert_to($1::jsonb::text,'UTF8')),'hex') AS h`, [
            JSON.stringify({ previousState: {}, valueSources: {} }),
          ])
        ).rows[0],
      )["h"],
    });
    await setClock(T0);
    // account already has an adoption row, so a lifecycle cannot be mapped through the adoption insert path;
    // the lifecycle below is opened normally and must behave as non-adopted.
    const lc = await openLifecycle("EVALUATION", w, ACT_PAST);
    await setClock(H3);
    expect(await effectiveOf(await addEvent(lc, "ORDER", source))).toBe(text(H3));
  });

  it("ACTIVITY_LATE and AFTER_DEADLINE are skipped only for events stamped at or before the adoption", async () => {
    const w = await newWorld();
    const old = await orderAt(w.evalAccount, H1);
    const lc = await adoptedLifecycle("EVALUATION", w, { activatedAt: ACT_OLD });
    // historical event beyond A + 240h: admitted, and the deadline becomes L + 240h
    const event = await addEvent(lc, "ORDER", old);
    expect(await effectiveOf(event)).toBe(text(H1));
    await applyActivity(lc.id, event);
    expect(await lifecycleView(lc.id)).toEqual({ last: text(H1), deadline: text(plus(H1, 240)) });
    // a post-adoption event crafted at/after the (new) deadline still raises ACTIVITY_LATE
    const late = randomUUID();
    const source = await orderAt(w.evalAccount, POST_SOURCE, "LIMIT");
    const lateAt = plus(H1, 241);
    await unguarded("account_activity_events", () =>
      addEvent(lc, "ORDER", source, { id: late, reason_code: "LIMIT", effective_at: lateAt }),
    );
    await rejects(applyActivity(lc.id, late), /ACCOUNT_LIFECYCLE_ACTIVITY_LATE/, "23514");
  });

  it("a historical event before activation is still refused for an ADOPTED account", async () => {
    const w = await newWorld();
    const tooEarly = await orderAt(w.evalAccount, H1);
    const lc = await adoptedLifecycle("EVALUATION", w, { activatedAt: H3 });
    await rejects(addEvent(lc, "ORDER", tooEarly), /ACCOUNT_ACTIVITY_BEFORE_ACTIVATION/, "23514");
  });

  it("a replayed event keeps the existing no-op behaviour and the source checks still apply", async () => {
    const w = await newWorld();
    const rejected = randomUUID();
    await setClock(H1);
    await q(
      `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,
         requested_price,status,created_at,version)
       VALUES($1::uuid,$2,$1::text,'MARKET','BUY','EURUSD',1,NULL,'REJECTED',public.prop_venturas_risk_now(),0)`,
      [rejected, w.evalAccount],
    );
    const lc = await adoptedLifecycle("EVALUATION", w);
    await rejects(addEvent(lc, "ORDER", rejected), /ACCOUNT_ACTIVITY_SOURCE/, "23514");
    const ok = await orderAt(w.evalAccount, H2);
    await setClock(AD);
    const first = await addEvent(lc, "ORDER", ok);
    const again = await addEvent(lc, "ORDER", ok).then(
      () => "inserted",
      (error: Error) => error.message,
    );
    expect(again).toMatch(/duplicate key|account_activity_events_source_unique/);
    expect(await effectiveOf(first)).toBe(text(H2));
  });

  it("a non-shared EVALUATION row upgrades in place inside the adoption transaction", async () => {
    const w = await newWorld();
    const sub = await addLegacySubscription(w, "EVALUATION");
    const before = await subscriptionView(sub);
    const lcId = await newLifecycle("EVALUATION", w);
    await mapAccount(lcId, w.evalAccount);
    await setClock(AD);
    await inTx(async (tx) => {
      await insertAdoption((sql, params = []) => tx.query(sql, params), w.evalAccount, lcId, sub);
      await tx.query(UPGRADE_SQL, [sub]);
    });
    const after = await subscriptionView(sub);
    expect(after).toEqual({
      scope: "EVALUATION",
      plan: "ONE_STEP",
      price_version_id: null,
      activated: "2026-10-19T12:00:00.000000Z",
      paid_through: before["paid_through"],
    });
    expect(before).toMatchObject({ scope: null, plan: null, activated: null });
    // once upgraded the row follows the rolling rules: no second upgrade, no scope or plan change
    await rejects(
      q("UPDATE weekly_subscriptions SET plan='TWO_STEP' WHERE id=$1", [sub]),
      /SUBSCRIPTION_SNAPSHOT_IMMUTABLE/,
      "23514",
    );
  });

  it("the upgrade is refused for a shared row, a changed paid_through, a set price_version_id or a non-adopted row", async () => {
    // shared evaluation-plus-funded row
    const shared = await newWorld();
    const sharedSub = await addLegacySubscription(shared, "SHARED");
    const sharedLc = await newLifecycle("EVALUATION", shared);
    await mapAccount(sharedLc, shared.evalAccount);
    await setClock(AD);
    await rejects(
      inTx(async (tx) => {
        await insertAdoption(
          (sql, params = []) => tx.query(sql, params),
          shared.evalAccount,
          sharedLc,
          sharedSub,
        );
        await tx.query(UPGRADE_SQL, [sharedSub]);
      }),
      /SUBSCRIPTION_SNAPSHOT_IMMUTABLE/,
      "23514",
    );
    expect(await subscriptionView(sharedSub)).toMatchObject({ scope: null, plan: null });

    // changed paid_through
    const w = await newWorld();
    const sub = await addLegacySubscription(w, "EVALUATION");
    const lc = await newLifecycle("EVALUATION", w);
    await mapAccount(lc, w.evalAccount);
    await rejects(
      inTx(async (tx) => {
        await insertAdoption((sql, params = []) => tx.query(sql, params), w.evalAccount, lc, sub);
        await tx.query(
          `UPDATE weekly_subscriptions SET scope='EVALUATION', plan='ONE_STEP', activated_at='2026-10-19T12:00:00Z',
             paid_through='2026-11-16T00:00:00Z' WHERE id=$1`,
          [sub],
        );
      }),
      /SUBSCRIPTION_SNAPSHOT_IMMUTABLE/,
      "23514",
    );
    // a set price_version_id (the guard fires before the foreign key is checked)
    await rejects(
      inTx(async (tx) => {
        await insertAdoption((sql, params = []) => tx.query(sql, params), w.evalAccount, lc, sub);
        await tx.query(
          `UPDATE weekly_subscriptions SET scope='EVALUATION', plan='ONE_STEP', activated_at='2026-10-19T12:00:00Z',
             price_version_id=$2 WHERE id=$1`,
          [sub, randomUUID()],
        );
      }),
      /SUBSCRIPTION_SNAPSHOT_IMMUTABLE/,
      "23514",
    );
    // FUNDED scope, or an activation instant that is not set, is not the adoption shape
    await rejects(
      inTx(async (tx) => {
        await insertAdoption((sql, params = []) => tx.query(sql, params), w.evalAccount, lc, sub);
        await tx.query(
          "UPDATE weekly_subscriptions SET scope='EVALUATION', plan='ONE_STEP' WHERE id=$1",
          [sub],
        );
      }),
      /weekly_subscriptions_rolling_check|SUBSCRIPTION_SNAPSHOT_IMMUTABLE/,
    );
    expect(await subscriptionView(sub)).toMatchObject({
      scope: null,
      plan: null,
      price_version_id: null,
    });

    // a non-adopted row
    const plain = await newWorld();
    const plainSub = await addLegacySubscription(plain, "EVALUATION");
    await rejects(q(UPGRADE_SQL, [plainSub]), /SUBSCRIPTION_SNAPSHOT_IMMUTABLE/, "23514");
  });

  it("the upgrade needs an adoption row of this same transaction that names this subscription", async () => {
    const w = await newWorld();
    const sub = await addLegacySubscription(w, "EVALUATION");
    const lc = await newLifecycle("EVALUATION", w);
    await mapAccount(lc, w.evalAccount);
    await setClock(AD);
    await insertAdoption(q, w.evalAccount, lc, sub); // committed earlier: not the same transaction
    await rejects(q(UPGRADE_SQL, [sub]), /SUBSCRIPTION_SNAPSHOT_IMMUTABLE/, "23514");
    // an adoption row of another subscription does not authorize this row
    const w2 = await newWorld();
    const sub2 = await addLegacySubscription(w2, "EVALUATION");
    const other = await addLegacySubscription(await newWorld(), "EVALUATION");
    const lc2 = await newLifecycle("EVALUATION", w2);
    await mapAccount(lc2, w2.evalAccount);
    await rejects(
      inTx(async (tx) => {
        await insertAdoption(
          (sql, params = []) => tx.query(sql, params),
          w2.evalAccount,
          lc2,
          other,
        );
        await tx.query(UPGRADE_SQL, [sub2]);
      }),
      /SUBSCRIPTION_SNAPSHOT_IMMUTABLE/,
      "23514",
    );
  });
});
