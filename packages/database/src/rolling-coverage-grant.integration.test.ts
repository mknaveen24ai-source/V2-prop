import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createAccountLifecycleForActivation,
  lockAccountLifecycle,
  openAccountLifecycle,
  readDatabaseRiskNow,
  type DbInstant,
} from "./operations/account-lifecycle-authority.js";
import {
  grantSubscriptionCoverage,
  lockRollingBillingAuthority,
} from "./operations/subscription-authority.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  plantFundedAccount,
  plantTradingAccounts,
  plantUsers,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { withTransaction, type DatabaseTransaction } from "./transactions/index.js";

/**
 * PV-ROLLING-MODEL-002 Phase 5 U3: the single paid_through grant writer and the rolling lock chain
 * against the real 0063 guards (cases RCG-1 .. RCG-16). The database clock is the real one on
 * purpose: the billing_periods guard proves `activated_at` was sampled inside the transaction, so
 * a fixed fake instant would be refused. Expired coverage is therefore planted with the
 * weekly_subscriptions user triggers off (disposable database only) and every grant itself runs
 * through the real writer and the real guards. Race cases prove the lock wait through
 * pg_stat_activity for the waiting backend's pid, never a sleep.
 */

vi.setConfig({ testTimeout: 60_000 });

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const T0 = new Date("2026-10-01T00:00:00.000Z");
const DAY = 86_400_000;
const WEEK_SECONDS = 604_800;

let db: IsolatedTestDatabase;
type Row = Record<string, unknown>;
const q = (sql: string, params: readonly unknown[] = []) => db.client.query<Row>(sql, params);
const inTx = <T>(work: (tx: DatabaseTransaction) => Promise<T>): Promise<T> =>
  withTransaction(db.client.pool, work);
const must = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
};
const TS = (column: string): string =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Text instant plus whole seconds, keeping the microsecond tail (reference arithmetic). */
function addSecondsText(text: string, seconds: number): string {
  const base = new Date(`${text.slice(0, 19)}Z`).getTime() + seconds * 1000;
  return `${new Date(base).toISOString().slice(0, 19)}${text.slice(19)}`;
}
const truncMs = (text: string): number => new Date(`${text.slice(0, 23)}Z`).getTime();

/**
 * Reference model of the documented `extendCoverage` contract (packages/shared
 * rolling-subscription.ts: null -> INITIAL, paid_through > at -> ADVANCE, else LATE, whole-week
 * milliseconds). The database package does not depend on the shared package, so the parity is
 * asserted against this local twin; the API integration suite (U5) asserts the real function.
 */
function referenceExtend(input: { current: Date | null; at: Date; weeks: number }) {
  const addedMs = input.weeks * WEEK_SECONDS * 1000;
  if (input.current === null)
    return { kind: "INITIAL", start: input.at.getTime(), end: input.at.getTime() + addedMs };
  if (input.current.getTime() > input.at.getTime())
    return {
      kind: "ADVANCE",
      start: input.current.getTime(),
      end: input.current.getTime() + addedMs,
    };
  return { kind: "LATE", start: input.at.getTime(), end: input.at.getTime() + addedMs };
}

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

/** Client A: runs `work`, reports its value, then holds the transaction until `release()`. */
function holder<T>(work: (tx: DatabaseTransaction) => Promise<T>) {
  const acquired = deferred<T>();
  const gate = deferred();
  const done = withTransaction(db.client.pool, async (tx) => {
    const value = await work(tx);
    acquired.resolve(value);
    await gate.promise;
  }).catch((error: unknown) => {
    acquired.reject(error);
    throw error;
  });
  return { acquired: acquired.promise, release: () => gate.resolve(), done };
}

/** Polls pg_stat_activity for the given backend pid until it waits on a lock (5 s, then fails). */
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

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

interface World {
  userId: string;
  challengeId: string;
  evalAccount: string;
  subscriptionId: string;
  checkoutId: string;
  priceVersionId: string;
}

let weeklyProductId: string | undefined;
async function weeklyProduct(): Promise<string> {
  if (weeklyProductId) return weeklyProductId;
  const found = (
    await q(
      "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND account_size=10000 AND status='ACTIVE' LIMIT 1",
    )
  ).rows[0]?.["id"];
  if (typeof found === "string") return (weeklyProductId = found);
  const id = randomUUID();
  await q(
    `INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,
       status,billing_kind,created_at,updated_at)
     VALUES($1,1,'ONE_STEP',10000,9,'USD','ACTIVE','WEEKLY',$2,$2)`,
    [id, T0],
  );
  return (weeklyProductId = id);
}

/** A user with an evaluation journey, its attempt account and an unpaid rolling subscription. */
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
  const evalAccount = randomUUID();
  await plantTradingAccounts(db.client, [{ id: evalAccount, userId, purpose: "CHALLENGE" }], T0);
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
  const checkoutId = await insertChallengeCheckoutFixture(db, {
    userId,
    challengeProductId: await weeklyProduct(),
    productSnapshot: { fixture: "rolling-coverage-grant" },
    unitBaseAmount: "14.99000000",
    unitFinalAmount: "14.99000000",
    createdAt: T0,
  });
  const priceVersionId = String(
    must(
      (
        await q(
          "SELECT id FROM subscription_price_versions WHERE plan='ONE_STEP' AND account_size=10000 AND status='PUBLISHED'",
        )
      ).rows[0],
    )["id"],
  );
  const subscriptionId = randomUUID();
  await q(
    `INSERT INTO weekly_subscriptions(id,user_id,initial_checkout_id,evaluation_challenge_id,
       account_size,weekly_fee,created_at,updated_at,billing_state,scope,plan,price_version_id,version)
     VALUES($1,$2,$3,$4,'10000.00000000','14.99000000',$5,$5,'PENDING','EVALUATION','ONE_STEP',$6,0)`,
    [subscriptionId, userId, checkoutId, challengeId, T0, priceVersionId],
  );
  return { userId, challengeId, evalAccount, subscriptionId, checkoutId, priceVersionId };
}

/** T01: lifecycle + ordinal-1 mapping through the primitive, opened at `activatedAt`. */
async function activate(w: World, activatedAt: Date): Promise<string> {
  return inTx(async (tx) => {
    await tx.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [w.evalAccount]);
    await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [w.userId]);
    const lifecycle = await createAccountLifecycleForActivation(tx, {
      scope: "EVALUATION",
      challengeId: w.challengeId,
      tradingAccountId: w.evalAccount,
    });
    await openAccountLifecycle(tx, lifecycle, {
      activatedAtText: `${activatedAt.toISOString().slice(0, -1)}000Z`,
    });
    return lifecycle.id;
  });
}

interface GrantRefs {
  obligationId: string;
  paymentId: string;
  ledgerId: string;
}

/** A DUE rolling obligation, its CONFIRMED payment and a ledger header for one grant. */
async function grantRefs(
  w: World,
  weeks: number,
  purpose: "SUBSCRIPTION_PURCHASE" | "SUBSCRIPTION_RENEWAL",
): Promise<GrantRefs> {
  const obligationId = randomUUID();
  const paymentId = randomUUID();
  const ledgerId = randomUUID();
  const amount = (14.99 * weeks).toFixed(8);
  await q(
    `INSERT INTO billing_obligations(id,subscription_id,purpose,amount,commission_basis,discount_amount,
       state,idempotency_key,created_at,updated_at,version,purchased_weeks,duration_seconds,unit_price,
       price_version_id,discount_source,commission_category,override_state,request_fingerprint)
     VALUES($1,$2,$3,$4,$4,0,'DUE',$5,$6,$6,0,$7,$8,'14.99000000',$9,'NONE',$10,'NONE',$11)`,
    [
      obligationId,
      w.subscriptionId,
      purpose,
      amount,
      `rcg:${obligationId}`,
      T0,
      weeks,
      weeks * WEEK_SECONDS,
      w.priceVersionId,
      purpose === "SUBSCRIPTION_PURCHASE" ? "FIRST_PURCHASE" : "ORDINARY_RENEWAL",
      "a".repeat(64),
    ],
  );
  await q(
    `INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,
       billing_obligation_id,asset,status,provider,created_at,updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,'USDT','CONFIRMED','plisio',$8,$8)`,
    [
      paymentId,
      `PAY-${paymentId.slice(0, 12)}`,
      `rcg-pay:${paymentId}`,
      w.userId,
      purpose,
      purpose === "SUBSCRIPTION_PURCHASE" ? w.checkoutId : null,
      obligationId,
      T0,
    ],
  );
  await q(
    `INSERT INTO ledger_transactions(id,transaction_type,source_type,source_id,idempotency_key,status,
       occurred_at,posted_at,created_at)
     VALUES($1,'WEEKLY_BILLING_RECEIPT','PAYMENT',$2,$3,'POSTED',$4,$4,$4)`,
    [ledgerId, paymentId, `rcg-ledger:${ledgerId}`, T0],
  );
  return { obligationId, paymentId, ledgerId };
}

/** The production call shape: lock chain, one post-lock clock read, then the grant. */
async function grantIn(
  tx: DatabaseTransaction,
  w: World,
  refs: GrantRefs,
  weeks: number,
  now?: DbInstant,
) {
  const authority = await lockRollingBillingAuthority(tx, w.subscriptionId);
  return grantSubscriptionCoverage(tx, {
    subscriptionId: w.subscriptionId,
    obligationId: refs.obligationId,
    paymentId: refs.paymentId,
    couponGrantId: null,
    purchasedWeeks: weeks,
    now: now ?? (await readDatabaseRiskNow(tx)),
    ledgerTransactionId: refs.ledgerId,
    locked: authority.subscription,
  });
}
async function grant(
  w: World,
  weeks: number,
  purpose: "SUBSCRIPTION_PURCHASE" | "SUBSCRIPTION_RENEWAL",
) {
  const refs = await grantRefs(w, weeks, purpose);
  return inTx((tx) => grantIn(tx, w, refs, weeks));
}

/** Disposable-database fixture: user triggers of `table` are off while `run` executes. */
async function unguarded<T>(table: string, run: () => Promise<T>): Promise<T> {
  await q(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
  try {
    return await run();
  } finally {
    await q(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
  }
}

/** Plants expired coverage (activated 10 days before `paidThrough`) outside the grant writer. */
async function plantPaidThrough(subscriptionId: string, paidThrough: Date): Promise<void> {
  await unguarded("weekly_subscriptions", () =>
    q(
      `UPDATE weekly_subscriptions SET paid_through=$2, activated_at=$2::timestamptz - interval '10 days',
         billing_state='PAID', version=version+1 WHERE id=$1`,
      [subscriptionId, paidThrough],
    ),
  );
}

async function subscriptionView(id: string) {
  return must(
    (
      await q(
        `SELECT ${TS("paid_through")} AS paid_through, ${TS("activated_at")} AS activated_at,
                billing_state, version::text AS version
           FROM weekly_subscriptions WHERE id=$1`,
        [id],
      )
    ).rows[0],
  ) as { paid_through: string; activated_at: string; billing_state: string; version: string };
}
async function periodsOf(id: string) {
  return (
    await q(
      `SELECT id, kind, purchased_weeks, duration_seconds::text AS duration_seconds,
              ${TS("period_start")} AS start, ${TS("period_end")} AS "end",
              ${TS("activated_at")} AS activated, ${TS("previous_paid_through")} AS previous,
              payment_id, grant_id, ledger_transaction_id
         FROM billing_periods WHERE subscription_id=$1 ORDER BY period_start, id`,
      [id],
    )
  ).rows as {
    id: string;
    kind: string;
    purchased_weeks: number;
    duration_seconds: string;
    start: string;
    end: string;
    activated: string;
    previous: string | null;
    payment_id: string | null;
    grant_id: string | null;
    ledger_transaction_id: string | null;
  }[];
}
async function holdsAndIntents(lifecycleId: string) {
  const holds = (
    await q(
      "SELECT reason, source_operation_key, status FROM account_lifecycle_holds WHERE lifecycle_id=$1",
      [lifecycleId],
    )
  ).rows;
  const intents = (
    await q(
      "SELECT cause, source_generation_key, state FROM account_liquidation_intents WHERE lifecycle_id=$1",
      [lifecycleId],
    )
  ).rows;
  return { holds, intents };
}

beforeAll(async () => {
  db = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
}, 60_000);
afterAll(async () => {
  if (db) {
    await db.close();
    await db.destroy();
  }
});

// ---------------------------------------------------------------------------------------------
// Grant kinds, instants and the stored row
// ---------------------------------------------------------------------------------------------

describe("grantSubscriptionCoverage: kinds and instants", () => {
  it("RCG-1 INITIAL: starts at the single database instant, ends one week later, previous is null", async () => {
    const w = await newWorld();
    const result = await grant(w, 1, "SUBSCRIPTION_PURCHASE");
    expect(result.kind).toBe("INITIAL");
    expect(result.previousPaidThroughText).toBeNull();
    expect(result.endText).toBe(addSecondsText(result.startText, WEEK_SECONDS));
    const [period] = await periodsOf(w.subscriptionId);
    expect(period).toMatchObject({
      id: result.periodId,
      kind: "INITIAL",
      purchased_weeks: 1,
      duration_seconds: String(WEEK_SECONDS),
      start: result.startText,
      end: result.endText,
      activated: result.startText,
      previous: null,
    });
    expect(period?.payment_id).not.toBeNull();
    expect(period?.grant_id).toBeNull();
    expect(period?.ledger_transaction_id).not.toBeNull();
    const view = await subscriptionView(w.subscriptionId);
    expect(view).toMatchObject({
      paid_through: result.endText,
      activated_at: result.startText,
      billing_state: "PAID",
      version: "1",
    });
  });

  it("RCG-2 ADVANCE: starts at the old paid_through and keeps activated_at", async () => {
    const w = await newWorld();
    const first = await grant(w, 2, "SUBSCRIPTION_PURCHASE");
    const second = await grant(w, 1, "SUBSCRIPTION_RENEWAL");
    expect(second.kind).toBe("ADVANCE");
    expect(second.startText).toBe(first.endText);
    expect(second.previousPaidThroughText).toBe(first.endText);
    expect(second.endText).toBe(addSecondsText(first.endText, WEEK_SECONDS));
    const view = await subscriptionView(w.subscriptionId);
    expect(view.paid_through).toBe(second.endText);
    expect(view.activated_at).toBe(first.startText);
    expect(view.version).toBe("2");
    expect((await periodsOf(w.subscriptionId)).map((p) => p.kind)).toEqual(["INITIAL", "ADVANCE"]);
  });

  it("RCG-3 LATE after three expired days: starts at database now, no arrears, expiry materialized first", async () => {
    const w = await newWorld();
    const lifecycleId = await activate(w, new Date(Date.now() - 6 * DAY));
    await plantPaidThrough(w.subscriptionId, new Date(Date.now() - 3 * DAY));
    const before = await subscriptionView(w.subscriptionId);
    const refs = await grantRefs(w, 1, "SUBSCRIPTION_RENEWAL");
    let now: DbInstant | undefined;
    const result = await inTx(async (tx) => {
      now = await readDatabaseRiskNow(tx);
      return grantIn(tx, w, refs, 1, now);
    });
    expect(result.kind).toBe("LATE");
    expect(result.startText).toBe(must(now).text);
    expect(result.endText).toBe(addSecondsText(must(now).text, WEEK_SECONDS));
    expect(result.previousPaidThroughText).toBe(before.paid_through);
    // The expired interval exists as a hold and a duty, created before (and surviving) the grant.
    const { holds, intents } = await holdsAndIntents(lifecycleId);
    expect(holds).toEqual([
      {
        reason: "SUBSCRIPTION_EXPIRY",
        source_operation_key: before.paid_through,
        status: "ACTIVE",
      },
    ]);
    expect(intents).toEqual([
      {
        cause: "SUBSCRIPTION_EXPIRY",
        source_generation_key: before.paid_through,
        state: "REQUIRED",
      },
    ]);
    const view = await subscriptionView(w.subscriptionId);
    expect(view.paid_through).toBe(result.endText);
    expect(view.activated_at).toBe(before.activated_at);
  });

  it("RCG-3b a repeated LATE grant never creates a second expiry generation", async () => {
    const w = await newWorld();
    const lifecycleId = await activate(w, new Date(Date.now() - 6 * DAY));
    await plantPaidThrough(w.subscriptionId, new Date(Date.now() - 2 * DAY));
    await grant(w, 1, "SUBSCRIPTION_RENEWAL");
    await grant(w, 1, "SUBSCRIPTION_RENEWAL");
    const { holds, intents } = await holdsAndIntents(lifecycleId);
    expect(holds).toHaveLength(1);
    expect(intents).toHaveLength(1);
  });

  it.each([1, 2, 3, 4])(
    "RCG-4 %i purchased weeks add exactly that many 604 800 s",
    async (weeks) => {
      const w = await newWorld();
      const result = await grant(w, weeks, "SUBSCRIPTION_PURCHASE");
      expect(result.endText).toBe(addSecondsText(result.startText, weeks * WEEK_SECONDS));
      const [period] = await periodsOf(w.subscriptionId);
      expect(period?.duration_seconds).toBe(String(weeks * WEEK_SECONDS));
      expect(period?.purchased_weeks).toBe(weeks);
    },
  );

  it("RCG-5 the kind and instants match the extendCoverage contract on millisecond truncation", async () => {
    const w = await newWorld();
    const first = await grant(w, 1, "SUBSCRIPTION_PURCHASE");
    expect(first.kind).toBe(
      referenceExtend({ current: null, at: new Date(truncMs(first.startText)), weeks: 1 }).kind,
    );
    expect(truncMs(first.endText)).toBe(
      referenceExtend({ current: null, at: new Date(truncMs(first.startText)), weeks: 1 }).end,
    );
    for (const offsetDays of [4, -4, 0.001]) {
      const sub = await newWorld();
      const planted = new Date(Math.floor(Date.now() / 1000) * 1000 + offsetDays * DAY);
      await plantPaidThrough(sub.subscriptionId, planted);
      const refs = await grantRefs(sub, 2, "SUBSCRIPTION_RENEWAL");
      let now: DbInstant | undefined;
      const result = await inTx(async (tx) => {
        now = await readDatabaseRiskNow(tx);
        return grantIn(tx, sub, refs, 2, now);
      });
      const expected = referenceExtend({
        current: planted,
        at: new Date(truncMs(must(now).text)),
        weeks: 2,
      });
      expect({
        kind: result.kind,
        start: truncMs(result.startText),
        end: truncMs(result.endText),
      }).toEqual(expected);
    }
  });

  it("RCG-6 microseconds survive and the result does not depend on the session time zone or DST", async () => {
    const w = await newWorld();
    const refs = await grantRefs(w, 1, "SUBSCRIPTION_PURCHASE");
    const result = await inTx(async (tx) => {
      await tx.query("SET LOCAL TIME ZONE 'America/New_York'", []);
      return grantIn(tx, w, refs, 1);
    });
    expect(result.startText).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
    expect(result.endText).toBe(addSecondsText(result.startText, WEEK_SECONDS));
    // A week that spans the 2026-11-01 fall-back is still exactly 168 elapsed hours.
    const hours = await q(
      `SELECT ((extract(epoch FROM period_end) - extract(epoch FROM period_start)) / 3600)::text AS h
         FROM billing_periods WHERE id=$1`,
      [result.periodId],
    );
    expect(Number(hours.rows[0]?.["h"])).toBe(168);
  });
});

// ---------------------------------------------------------------------------------------------
// Refusals and the single-writer proof
// ---------------------------------------------------------------------------------------------

describe("grantSubscriptionCoverage: refusals", () => {
  it("RCG-7 the writer is the only path: a direct paid_through update is refused by the guard", async () => {
    const w = await newWorld();
    await expect(
      q(
        `UPDATE weekly_subscriptions SET paid_through=now() + interval '7 days', activated_at=now(),
           version=version+1 WHERE id=$1`,
        [w.subscriptionId],
      ),
    ).rejects.toThrow(/SUBSCRIPTION_PAID_THROUGH_REQUIRES_GRANT/);
    expect((await subscriptionView(w.subscriptionId)).paid_through).toBeNull();
  });

  it("RCG-8 R-NOSP: a grant written inside a savepoint is refused loudly and leaves no coverage", async () => {
    const w = await newWorld();
    const refs = await grantRefs(w, 1, "SUBSCRIPTION_PURCHASE");
    await expect(
      inTx(async (tx) => {
        const authority = await lockRollingBillingAuthority(tx, w.subscriptionId);
        const now = await readDatabaseRiskNow(tx);
        await tx.query("SAVEPOINT grant_attempt", []);
        return grantSubscriptionCoverage(tx, {
          subscriptionId: w.subscriptionId,
          obligationId: refs.obligationId,
          paymentId: refs.paymentId,
          couponGrantId: null,
          purchasedWeeks: 1,
          now,
          ledgerTransactionId: refs.ledgerId,
          locked: authority.subscription,
        });
      }),
    ).rejects.toThrow(/SUBSCRIPTION_PAID_THROUGH_REQUIRES_GRANT/);
    expect((await subscriptionView(w.subscriptionId)).paid_through).toBeNull();
    expect(await periodsOf(w.subscriptionId)).toHaveLength(0);
  });

  it("RCG-9 a PERMANENTLY_CLOSED lifecycle is refused with nothing written", async () => {
    const w = await newWorld();
    const lifecycleId = await activate(w, new Date(Date.now() - 30 * DAY));
    await q("ALTER TABLE account_lifecycles DISABLE TRIGGER USER");
    try {
      await q(
        `UPDATE account_lifecycles SET state='PERMANENTLY_CLOSED', terminal_effective_at=now() - interval '1 hour',
           terminal_recorded_at=now(), terminal_reasons=ARRAY['INACTIVITY']::text[], version=version+1 WHERE id=$1`,
        [lifecycleId],
      );
    } finally {
      await q("ALTER TABLE account_lifecycles ENABLE TRIGGER USER");
    }
    const refs = await grantRefs(w, 1, "SUBSCRIPTION_PURCHASE");
    await expect(inTx((tx) => grantIn(tx, w, refs, 1))).rejects.toThrow("ACCOUNT_TERMINAL");
    expect(await periodsOf(w.subscriptionId)).toHaveLength(0);
    expect((await subscriptionView(w.subscriptionId)).paid_through).toBeNull();
  });

  it("RCG-10 an elapsed unpaid deadline is refused (the terminal marker must be committed first)", async () => {
    const w = await newWorld();
    const lifecycleId = await activate(w, new Date(Date.now() - 30 * DAY));
    await plantPaidThrough(w.subscriptionId, new Date(Date.now() - 11 * DAY));
    const refs = await grantRefs(w, 1, "SUBSCRIPTION_RENEWAL");
    await expect(inTx((tx) => grantIn(tx, w, refs, 1))).rejects.toThrow(
      "ACCOUNT_TERMINAL_DEADLINE_DUE",
    );
    expect(await periodsOf(w.subscriptionId)).toHaveLength(0);
    expect((await holdsAndIntents(lifecycleId)).holds).toHaveLength(0);
  });

  it("RCG-11 a rolled-back grant leaves the subscription, the period and the hold untouched", async () => {
    const w = await newWorld();
    const lifecycleId = await activate(w, new Date(Date.now() - 6 * DAY));
    await plantPaidThrough(w.subscriptionId, new Date(Date.now() - 2 * DAY));
    const before = await subscriptionView(w.subscriptionId);
    const refs = await grantRefs(w, 1, "SUBSCRIPTION_RENEWAL");
    await expect(
      inTx(async (tx) => {
        await grantIn(tx, w, refs, 1);
        throw new Error("ROLL_BACK");
      }),
    ).rejects.toThrow("ROLL_BACK");
    expect(await subscriptionView(w.subscriptionId)).toEqual(before);
    expect(await periodsOf(w.subscriptionId)).toHaveLength(0);
    expect((await holdsAndIntents(lifecycleId)).holds).toHaveLength(0);
  });

  it("RCG-12 one obligation can be granted once (the period row is unique per obligation)", async () => {
    const w = await newWorld();
    const refs = await grantRefs(w, 1, "SUBSCRIPTION_PURCHASE");
    await inTx((tx) => grantIn(tx, w, refs, 1));
    await expect(inTx((tx) => grantIn(tx, w, refs, 1))).rejects.toThrow();
    expect(await periodsOf(w.subscriptionId)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// lockRollingBillingAuthority
// ---------------------------------------------------------------------------------------------

describe("lockRollingBillingAuthority", () => {
  it("RCG-13 a mapped target takes the Phase 3 chain and returns lifecycle and resolved coverage", async () => {
    const w = await newWorld();
    const lifecycleId = await activate(w, new Date(Date.now() - 1 * DAY));
    const first = await grant(w, 1, "SUBSCRIPTION_PURCHASE");
    const locked = await inTx((tx) => lockRollingBillingAuthority(tx, w.subscriptionId));
    expect(locked.lifecycle?.id).toBe(lifecycleId);
    expect(locked.lifecycle?.state).toBe("OPEN");
    expect(locked.subscription.id).toBe(w.subscriptionId);
    expect(locked.coverage).toEqual({
      kind: "RESOLVED",
      subscriptionId: w.subscriptionId,
      paidThroughText: first.endText,
      unpaidDeadlineText: addSecondsText(first.endText, 240 * 3600),
    });
    expect(locked.subscription.trading_account_id).toBe(w.evalAccount);
  });

  it("RCG-14 an unmapped target falls back to the billing chain with null lifecycle and row coverage", async () => {
    const w = await newWorld();
    const locked = await inTx((tx) => lockRollingBillingAuthority(tx, w.subscriptionId));
    expect(locked.lifecycle).toBeNull();
    expect(locked.coverage).toEqual({
      kind: "RESOLVED",
      subscriptionId: w.subscriptionId,
      paidThroughText: null,
      unpaidDeadlineText: null,
    });
    await expect(inTx((tx) => lockRollingBillingAuthority(tx, randomUUID()))).rejects.toThrow(
      "SUBSCRIPTION_NOT_FOUND",
    );
  });

  it("RCG-15 lock wait: the chain waits behind a lifecycle-lock holder, proven by pg_stat_activity", async () => {
    const w = await newWorld();
    await activate(w, new Date(Date.now() - 1 * DAY));
    const holderA = holder((tx) => lockAccountLifecycle(tx, w.evalAccount));
    await holderA.acquired;
    const waiterPid = deferred<number>();
    const waiter = inTx(async (tx) => {
      waiterPid.resolve(
        Number((await tx.query("SELECT pg_backend_pid() AS pid", [])).rows[0]?.["pid"]),
      );
      return lockRollingBillingAuthority(tx, w.subscriptionId);
    });
    await waitForBackendLockWait(await waiterPid.promise);
    let settled = false;
    void waiter.then(() => (settled = true)).catch(() => (settled = true));
    expect(settled).toBe(false);
    holderA.release();
    await holderA.done;
    const locked = await waiter;
    expect(locked.lifecycle).not.toBeNull();
  });

  it("RCG-16 two concurrent grants serialize: the second waits, becomes ADVANCE and adds to the first", async () => {
    const w = await newWorld();
    await activate(w, new Date(Date.now() - 1 * DAY));
    // Fixture rows first: the holder's row locks would block foreign-key checks of new rows.
    const refsA = await grantRefs(w, 1, "SUBSCRIPTION_PURCHASE");
    const refsB = await grantRefs(w, 2, "SUBSCRIPTION_RENEWAL");
    const holderA = holder((tx) => grantIn(tx, w, refsA, 1));
    const first = await holderA.acquired;
    const waiterPid = deferred<number>();
    const waiter = inTx(async (tx) => {
      waiterPid.resolve(
        Number((await tx.query("SELECT pg_backend_pid() AS pid", [])).rows[0]?.["pid"]),
      );
      return grantIn(tx, w, refsB, 2);
    });
    await waitForBackendLockWait(await waiterPid.promise);
    holderA.release();
    await holderA.done;
    const second = await waiter;
    expect(first.kind).toBe("INITIAL");
    expect(second.kind).toBe("ADVANCE");
    expect(second.startText).toBe(first.endText);
    expect(second.endText).toBe(addSecondsText(first.endText, 2 * WEEK_SECONDS));
    expect((await subscriptionView(w.subscriptionId)).paid_through).toBe(second.endText);
    expect(await periodsOf(w.subscriptionId)).toHaveLength(2);
  });
});
