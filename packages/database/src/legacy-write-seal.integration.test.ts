import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readDatabaseRiskNow } from "./operations/account-lifecycle-authority.js";
import {
  grantSubscriptionCoverage,
  lockRollingBillingAuthority,
} from "./operations/subscription-authority.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  plantFundedAccount,
  plantUsers,
  withLegacyHistoryFixture,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { applyMigrations } from "./migrations/migrate.js";
import { withTransaction, type DatabaseTransaction } from "./transactions/index.js";

/**
 * PV-ROLLING-MODEL-002 Phase 10 unit U1: migration 0068 seals the legacy calendar billing write paths.
 * SEAL-1..12 run on a fresh chain (69 migrations); SEAL-UPG-1 (V35) plants legacy history on a chain
 * stopped at 0067, applies 0068 and proves counts and row digests unchanged. The seam
 * (`propfirm.legacy_history_fixture`) is only ever set through `withLegacyHistoryFixture`.
 */

vi.setConfig({ testTimeout: 120_000 });

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const T0 = new Date("2026-11-02T00:00:00.000Z");
const WEEK_MS = 604_800_000;
const WEEK_SECONDS = 604_800;
const SEAL_MESSAGE = (table: string): RegExp =>
  new RegExp(`LEGACY_BILLING_WRITE_RETIRED: ${table}`);

type Row = Record<string, unknown>;
type Query = (text: string, params?: readonly unknown[]) => Promise<{ rows: Row[] }>;
let db: IsolatedTestDatabase;
const q: Query = (text, params = []) => db.client.query<Row>(text, params);
const inTx = <T>(work: (tx: DatabaseTransaction) => Promise<T>): Promise<T> =>
  withTransaction(db.client.pool, work);

const first = <T>(rows: readonly T[]): T => {
  const row = rows[0];
  if (row === undefined) throw new Error("expected a row");
  return row;
};

/** SQLSTATE and message of a refused statement; fails if the statement succeeds. */
async function refusal(promise: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await promise;
  } catch (error: unknown) {
    const failure = error as { code?: unknown; message?: unknown };
    return { code: String(failure.code), message: String(failure.message) };
  }
  throw new Error("expected the statement to be refused");
}
async function expectSealed(promise: Promise<unknown>, table: string): Promise<void> {
  const failure = await refusal(promise);
  expect(failure.code).toBe("23514");
  expect(failure.message).toMatch(SEAL_MESSAGE(table));
}

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

async function weeklyProduct(target: IsolatedTestDatabase): Promise<string> {
  const found = (
    await target.client.query<{ id: string }>(
      "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND account_size=10000 AND status='ACTIVE' LIMIT 1",
      [],
    )
  ).rows[0]?.id;
  if (found !== undefined) return found;
  const id = randomUUID();
  await target.client.query(
    `INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,
       status,billing_kind,created_at,updated_at)
     VALUES($1,1,'ONE_STEP',10000,9,'USD','ACTIVE','WEEKLY',$2,$2)`,
    [id, T0],
  );
  return id;
}

async function newUser(target: IsolatedTestDatabase): Promise<string> {
  const id = randomUUID();
  await plantUsers(target.client, [{ id }], T0);
  return id;
}
async function newCheckout(target: IsolatedTestDatabase, userId: string): Promise<string> {
  return insertChallengeCheckoutFixture(target, {
    userId,
    challengeProductId: await weeklyProduct(target),
    productSnapshot: { fixture: "legacy-write-seal" },
    unitBaseAmount: "14.99000000",
    unitFinalAmount: "14.99000000",
    createdAt: T0,
  });
}
async function newAdmin(target: IsolatedTestDatabase): Promise<string> {
  const id = randomUUID();
  await target.client.query(
    `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
     VALUES($1,$2,$2,'seal admin','SUPER_ADMIN','ACTIVE',$3,$3)`,
    [id, `${id}@admin.test`, T0],
  );
  return id;
}
async function newAffiliate(
  target: IsolatedTestDatabase,
): Promise<{ profileId: string; codeId: string }> {
  const userId = await newUser(target);
  const profileId = randomUUID();
  const codeId = randomUUID();
  await target.client.query(
    "INSERT INTO affiliate_profiles(id,user_id,status,created_at,updated_at) VALUES($1,$2,'ACTIVE',$3,$3)",
    [profileId, userId, T0],
  );
  await target.client.query(
    `INSERT INTO affiliate_codes(id,affiliate_id,code_normalized,code_display,code_source,status,created_at,updated_at)
     VALUES($1,$2,$3,$4,'SYSTEM_GENERATED','ACTIVE',$5,$5)`,
    [
      codeId,
      profileId,
      `C${codeId.replaceAll("-", "").slice(0, 12).toUpperCase()}`,
      `c${codeId.replaceAll("-", "").slice(0, 12)}`,
      T0,
    ],
  );
  return { profileId, codeId };
}

const COUPON_TERMS = (purposes: string[]): string =>
  JSON.stringify({
    productIds: [],
    accountSizes: [],
    allActiveProducts: true,
    purposes,
    firstPurchaseOnly: false,
    customerIds: [],
  });
async function couponColumns(target: IsolatedTestDatabase, over: Row = {}): Promise<Row> {
  const adminId = await newAdmin(target);
  const id = randomUUID();
  const code = `S${id.replaceAll("-", "").slice(0, 10).toUpperCase()}`;
  return {
    id,
    code_normalized: code,
    code_display: code,
    discount_type: "PERCENTAGE",
    discount_value: "10.00000000",
    campaign_name: "seal",
    draft: true,
    active: false,
    terms: COUPON_TERMS(["SUBSCRIPTION_RENEWAL"]),
    reuse_policy: "ONE_TIME_PER_USER",
    created_by_admin_id: adminId,
    created_at: T0,
    updated_at: T0,
    starts_at: new Date("2026-11-03T00:00:00Z"),
    expires_at: new Date("2026-11-20T00:00:00Z"),
    ...over,
  };
}
/** The legacy Monday-calendar campaign shape (period start Monday, window ends at the start). */
const LEGACY_COUPON_OVER: Row = {
  weekly_period_start: new Date("2026-11-09T00:00:00Z"),
  starts_at: new Date("2026-11-07T00:00:00Z"),
  expires_at: new Date("2026-11-09T00:00:00Z"),
  terms: COUPON_TERMS(["SUBSCRIPTION_RENEWAL", "FUNDED_UNLOCK"]),
};
async function insertRow(run: Query, table: string, row: Row): Promise<Row> {
  const columns = Object.keys(row);
  const result = await run(
    `INSERT INTO ${table}(${columns.join(",")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(",")}) RETURNING *`,
    columns.map((column) => row[column]),
  );
  return first(result.rows);
}

interface LegacyWorld {
  userId: string;
  checkoutId: string;
  subscriptionId: string;
  obligationId: string;
  paymentId: string;
  periodId: string;
  affiliateId: string;
  affiliateCodeId: string;
}
/** Static description of the legacy subscription row (Monday-aligned, unlock fee three times the fee). */
function legacySubscriptionRow(userId: string, checkoutId: string, id: string): Row {
  return {
    id,
    user_id: userId,
    initial_checkout_id: checkoutId,
    account_size: "10000.00000000",
    weekly_fee: "9.00000000",
    unlock_fee: "27.00000000",
    renewal_anchor: T0,
    billing_state: "PENDING",
    created_at: T0,
    updated_at: T0,
  };
}
function legacyObligationRow(subscriptionId: string, id: string, start: Date = T0): Row {
  return {
    id,
    subscription_id: subscriptionId,
    purpose: "SUBSCRIPTION_PURCHASE",
    period_start: start,
    period_end: new Date(start.getTime() + WEEK_MS),
    deadline: start,
    amount: "9.00000000",
    commission_basis: "9.00000000",
    state: "DUE",
    idempotency_key: `legacy:${id}`,
    created_at: T0,
    updated_at: T0,
  };
}
async function legacyPayment(
  run: Query,
  input: { userId: string; checkoutId: string; obligationId: string },
): Promise<string> {
  const id = randomUUID();
  await run(
    `INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,
       billing_obligation_id,asset,status,provider,created_at,updated_at)
     VALUES($1,$2,$3,$4,'SUBSCRIPTION_PURCHASE',$5,$6,'USDT','CONFIRMED','plisio',$7,$7)`,
    [
      id,
      `PAY-${id.slice(0, 12)}`,
      `seal-pay:${id}`,
      input.userId,
      input.checkoutId,
      input.obligationId,
      T0,
    ],
  );
  return id;
}

/**
 * A complete settled legacy Monday-calendar purchase (subscription, obligation, payment, 168 h
 * period, 40 percent commission). Every statement runs inside one seam transaction; on a chain
 * without 0068 the seam setting is inert.
 */
async function plantLegacyHistory(target: IsolatedTestDatabase): Promise<LegacyWorld> {
  const userId = await newUser(target);
  const checkoutId = await newCheckout(target, userId);
  const affiliate = await newAffiliate(target);
  const world: LegacyWorld = {
    userId,
    checkoutId,
    subscriptionId: randomUUID(),
    obligationId: randomUUID(),
    paymentId: "",
    periodId: randomUUID(),
    affiliateId: affiliate.profileId,
    affiliateCodeId: affiliate.codeId,
  };
  await withLegacyHistoryFixture(target, async (tx) => {
    const run: Query = (text, params = []) => tx.query<Row>(text, params);
    await insertRow(
      run,
      "weekly_subscriptions",
      legacySubscriptionRow(userId, checkoutId, world.subscriptionId),
    );
    await insertRow(
      run,
      "billing_obligations",
      legacyObligationRow(world.subscriptionId, world.obligationId),
    );
    world.paymentId = await legacyPayment(run, {
      userId,
      checkoutId,
      obligationId: world.obligationId,
    });
    await run(
      `INSERT INTO billing_periods(id,subscription_id,obligation_id,payment_id,period_start,period_end,created_at)
       VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [
        world.periodId,
        world.subscriptionId,
        world.obligationId,
        world.paymentId,
        T0,
        new Date(T0.getTime() + WEEK_MS),
        T0,
      ],
    );
    await run(
      "UPDATE weekly_subscriptions SET paid_through=$2, billing_state='PAID', version=version+1 WHERE id=$1",
      [world.subscriptionId, new Date(T0.getTime() + WEEK_MS)],
    );
    await run(
      "UPDATE billing_obligations SET state='SETTLED', settled_at=$2, settlement_identifier=$1::text WHERE id=$1",
      [world.obligationId, T0],
    );
    await run(
      `INSERT INTO weekly_affiliate_commissions(id,payment_id,obligation_id,affiliate_id,affiliate_code_id,rate,basis,amount,created_at)
       VALUES($1,$2,$3,$4,$5,10,'9.00000000','0.90000000',$6)`,
      [
        randomUUID(),
        world.paymentId,
        world.obligationId,
        world.affiliateId,
        world.affiliateCodeId,
        T0,
      ],
    );
    await insertRow(run, "coupons", await couponColumns(target, LEGACY_COUPON_OVER));
  });
  return world;
}

interface RollingWorld {
  userId: string;
  checkoutId: string;
  subscriptionId: string;
  priceVersionId: string;
}
async function priceVersion(target: IsolatedTestDatabase): Promise<string> {
  const row = first(
    (
      await target.client.query<{ id: string }>(
        "SELECT id FROM subscription_price_versions WHERE plan='ONE_STEP' AND account_size=10000 AND status='PUBLISHED'",
        [],
      )
    ).rows,
  );
  return row.id;
}
/** An unpaid rolling EVALUATION subscription (scope set). */
async function newRollingWorld(): Promise<RollingWorld> {
  const userId = await newUser(db);
  const checkoutId = await newCheckout(db, userId);
  const challengeId = await newEvaluationChallenge(userId);
  const priceVersionId = await priceVersion(db);
  const subscriptionId = randomUUID();
  await q(
    `INSERT INTO weekly_subscriptions(id,user_id,initial_checkout_id,evaluation_challenge_id,
       account_size,weekly_fee,created_at,updated_at,billing_state,scope,plan,price_version_id,version)
     VALUES($1,$2,$3,$4,'10000.00000000','14.99000000',$5,$5,'PENDING','EVALUATION','ONE_STEP',$6,0)`,
    [subscriptionId, userId, checkoutId, challengeId, T0, priceVersionId],
  );
  return { userId, checkoutId, subscriptionId, priceVersionId };
}
async function newEvaluationChallenge(userId: string): Promise<string> {
  const fundedId = await plantFundedAccount(db.client, { userId, size: "10000.00000000" }, T0);
  return String(
    first(
      (
        await q("SELECT source_challenge_id::text AS id FROM funded_accounts WHERE id=$1", [
          fundedId,
        ])
      ).rows,
    )["id"],
  );
}
async function rollingObligation(
  w: RollingWorld,
  weeks: number,
  purpose: "SUBSCRIPTION_PURCHASE" | "SUBSCRIPTION_RENEWAL" = "SUBSCRIPTION_PURCHASE",
): Promise<string> {
  const id = randomUUID();
  const amount = (14.99 * weeks).toFixed(8);
  await q(
    `INSERT INTO billing_obligations(id,subscription_id,purpose,amount,commission_basis,discount_amount,
       state,idempotency_key,created_at,updated_at,version,purchased_weeks,duration_seconds,unit_price,
       price_version_id,discount_source,commission_category,override_state,request_fingerprint)
     VALUES($1,$2,$3,$4,$4,0,'DUE',$5,$6,$6,0,$7,$8,'14.99000000',$9,'NONE',$10,'NONE',$11)`,
    [
      id,
      w.subscriptionId,
      purpose,
      amount,
      `seal:${id}`,
      T0,
      weeks,
      weeks * WEEK_SECONDS,
      w.priceVersionId,
      purpose === "SUBSCRIPTION_PURCHASE" ? "FIRST_PURCHASE" : "ORDINARY_RENEWAL",
      "a".repeat(64),
    ],
  );
  return id;
}
async function rollingPayment(
  w: RollingWorld,
  obligationId: string,
  provider: string,
  purpose: "SUBSCRIPTION_PURCHASE" | "SUBSCRIPTION_RENEWAL" = "SUBSCRIPTION_PURCHASE",
  status = "CONFIRMED",
): Promise<string> {
  const id = randomUUID();
  await q(
    `INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,
       billing_obligation_id,asset,network,status,provider,intent_fingerprint,created_at,updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,'CRYPTO',$8,$9,$10,$11,$12,$12)`,
    [
      id,
      `PAY-${id.slice(0, 12)}`,
      `seal-rolling:${id}`,
      w.userId,
      purpose,
      purpose === "SUBSCRIPTION_PURCHASE" ? w.checkoutId : null,
      obligationId,
      provider === "NOWPAYMENTS" ? "NOWPAYMENTS_HOSTED" : "MOCK_HOSTED",
      status,
      provider,
      provider === "NOWPAYMENTS" ? id.replaceAll("-", "").padEnd(64, "0") : null,
      T0,
    ],
  );
  return id;
}
async function ledgerHeader(sourceId: string): Promise<string> {
  const id = randomUUID();
  await q(
    `INSERT INTO ledger_transactions(id,transaction_type,source_type,source_id,idempotency_key,status,
       occurred_at,posted_at,created_at)
     VALUES($1,'WEEKLY_BILLING_RECEIPT','PAYMENT',$2,$3,'POSTED',$4,$4,$4)`,
    [id, sourceId, `seal-ledger:${id}`, T0],
  );
  return id;
}

// ---------------------------------------------------------------------------------------------
// Fresh chain: SEAL-1 .. SEAL-12
// ---------------------------------------------------------------------------------------------

beforeAll(async () => {
  db = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
}, 120_000);
afterAll(async () => {
  if (db) {
    await db.close();
    await db.destroy();
  }
});

describe("0068 legacy billing seal on a fresh chain", () => {
  it("SEAL-1 weekly_subscriptions: a rolling row is accepted, a calendar row (scope NULL) is refused", async () => {
    const rolling = await newRollingWorld();
    expect(
      first(
        (await q("SELECT scope FROM weekly_subscriptions WHERE id=$1", [rolling.subscriptionId]))
          .rows,
      )["scope"],
    ).toBe("EVALUATION");
    const userId = await newUser(db);
    const checkoutId = await newCheckout(db, userId);
    await expectSealed(
      insertRow(q, "weekly_subscriptions", legacySubscriptionRow(userId, checkoutId, randomUUID())),
      "weekly_subscriptions",
    );
  });

  it("SEAL-2 billing_obligations: a rolling quote is accepted, a calendar obligation (purchased_weeks NULL) is refused", async () => {
    const w = await newRollingWorld();
    await rollingObligation(w, 2);
    const legacySubscription = randomUUID();
    const userId = await newUser(db);
    const checkoutId = await newCheckout(db, userId);
    await withLegacyHistoryFixture(db, (tx) =>
      insertRow(
        (text, params = []) => tx.query<Row>(text, params),
        "weekly_subscriptions",
        legacySubscriptionRow(userId, checkoutId, legacySubscription),
      ),
    );
    await expectSealed(
      insertRow(q, "billing_obligations", legacyObligationRow(legacySubscription, randomUUID())),
      "billing_obligations",
    );
    // a FUNDED_UNLOCK obligation is calendar-shaped too
    await expectSealed(
      insertRow(q, "billing_obligations", {
        ...legacyObligationRow(legacySubscription, randomUUID()),
        purpose: "FUNDED_UNLOCK",
        amount: "27.00000000",
      }),
      "billing_obligations",
    );
  });

  it("SEAL-3 billing_periods: a rolling grant writes its period, a 168 h calendar period (kind NULL) is refused", async () => {
    const w = await newRollingWorld();
    const obligationId = await rollingObligation(w, 1);
    const paymentId = await rollingPayment(w, obligationId, "NOWPAYMENTS");
    const ledgerId = await ledgerHeader(paymentId);
    const granted = await inTx(async (tx) => {
      const authority = await lockRollingBillingAuthority(tx, w.subscriptionId);
      return grantSubscriptionCoverage(tx, {
        subscriptionId: w.subscriptionId,
        obligationId,
        paymentId,
        couponGrantId: null,
        purchasedWeeks: 1,
        now: await readDatabaseRiskNow(tx),
        ledgerTransactionId: ledgerId,
        locked: authority.subscription,
      });
    });
    expect(granted.kind).toBe("INITIAL");
    const periods = (
      await q("SELECT kind, purchased_weeks FROM billing_periods WHERE subscription_id=$1", [
        w.subscriptionId,
      ])
    ).rows;
    expect(periods).toEqual([{ kind: "INITIAL", purchased_weeks: 1 }]);

    const legacy = await plantLegacyHistory(db);
    await expectSealed(
      q(
        `INSERT INTO billing_periods(id,subscription_id,obligation_id,payment_id,period_start,period_end,created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [
          randomUUID(),
          legacy.subscriptionId,
          legacy.obligationId,
          legacy.paymentId,
          new Date(T0.getTime() + WEEK_MS),
          new Date(T0.getTime() + 2 * WEEK_MS),
          T0,
        ],
      ),
      "billing_periods",
    );
  });

  it("SEAL-4 weekly_affiliate_commissions: every insert is refused; rolling commissions live in affiliate_commission_events, which carries no seal", async () => {
    const legacy = await plantLegacyHistory(db);
    for (const rate of [10, 40]) {
      await expectSealed(
        q(
          `INSERT INTO weekly_affiliate_commissions(id,payment_id,obligation_id,affiliate_id,affiliate_code_id,rate,basis,amount,created_at)
           VALUES($1,$2,$3,$4,$5,$6,'9.00000000',$7,$8)`,
          [
            randomUUID(),
            legacy.paymentId,
            legacy.obligationId,
            legacy.affiliateId,
            legacy.affiliateCodeId,
            rate,
            rate === 10 ? "0.90000000" : "3.60000000",
            T0,
          ],
        ),
        "weekly_affiliate_commissions",
      );
    }
    const sealed = (
      await q(
        `SELECT c.relname FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
          WHERE t.tgname LIKE 'a0_legacy_seal_%' ORDER BY c.relname`,
      )
    ).rows.map((row) => row["relname"]);
    expect(sealed).not.toContain("affiliate_commission_events");
  });

  it("SEAL-5 trigger inventory: seven seal triggers, all enabled, BEFORE INSERT (funded and coupons also UPDATE), functions revoked from PUBLIC with a pinned search_path", async () => {
    const triggers = (
      await q(
        `SELECT t.tgname, c.relname, t.tgenabled, (t.tgtype & 2) <> 0 AS before_row,
                (t.tgtype & 4) <> 0 AS on_insert, (t.tgtype & 16) <> 0 AS on_update, p.proname
           FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_proc p ON p.oid=t.tgfoid
          WHERE t.tgname LIKE 'a0_legacy_seal_%' ORDER BY t.tgname`,
      )
    ).rows;
    expect(triggers.map((row) => row["relname"])).toEqual([
      "billing_obligations",
      "billing_periods",
      "coupons",
      "funded_accounts",
      "payments",
      "weekly_affiliate_commissions",
      "weekly_subscriptions",
    ]);
    for (const trigger of triggers) {
      expect(trigger["tgenabled"]).toBe("O");
      expect(trigger["before_row"]).toBe(true);
      expect(trigger["on_insert"]).toBe(true);
      expect(trigger["on_update"]).toBe(
        trigger["relname"] === "funded_accounts" || trigger["relname"] === "coupons",
      );
    }
    const functions = (
      await q(
        `SELECT proname, proacl::text AS acl, proconfig::text AS config, prosecdef
           FROM pg_proc WHERE pronamespace='public'::regnamespace
            AND proname IN ('legacy_history_fixture_allowed','guard_no_new_legacy_billing_row','guard_funded_legacy_deadline_pair')
          ORDER BY proname`,
      )
    ).rows;
    expect(functions).toHaveLength(3);
    for (const fn of functions) {
      expect(String(fn["config"])).toContain("search_path=pg_catalog, public");
      expect(fn["prosecdef"]).toBe(false);
      // REVOKE ALL FROM PUBLIC leaves only the owner's grant (no `=X/` PUBLIC entry)
      expect(String(fn["acl"])).not.toMatch(/(^|[{,])=/);
    }
  });

  it("SEAL-6 error contract: SQLSTATE 23514 and LEGACY_BILLING_WRITE_RETIRED naming the table, for all seven guards", async () => {
    const legacy = await plantLegacyHistory(db);
    const attempts: [string, Promise<unknown>][] = [
      [
        "weekly_subscriptions",
        insertRow(
          q,
          "weekly_subscriptions",
          legacySubscriptionRow(legacy.userId, legacy.checkoutId, randomUUID()),
        ),
      ],
      [
        "billing_obligations",
        insertRow(
          q,
          "billing_obligations",
          legacyObligationRow(
            legacy.subscriptionId,
            randomUUID(),
            new Date(T0.getTime() + WEEK_MS),
          ),
        ),
      ],
      [
        "weekly_affiliate_commissions",
        q(
          `INSERT INTO weekly_affiliate_commissions(id,payment_id,obligation_id,affiliate_id,affiliate_code_id,rate,basis,amount,created_at)
           VALUES($1,$2,$3,$4,$5,10,'9.00000000','0.90000000',$6)`,
          [
            randomUUID(),
            legacy.paymentId,
            legacy.obligationId,
            legacy.affiliateId,
            legacy.affiliateCodeId,
            T0,
          ],
        ),
      ],
      [
        "coupons",
        couponColumns(db, LEGACY_COUPON_OVER).then((row) => insertRow(q, "coupons", row)),
      ],
    ];
    for (const [table, attempt] of attempts) await expectSealed(attempt, table);
  });

  it("SEAL-7 payments: FUNDED_UNLOCK is refused; renewal, purchase and NOWPAYMENTS or MOCK providers are accepted (0067 stays intact)", async () => {
    const legacy = await plantLegacyHistory(db);
    await expectSealed(
      q(
        `INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,billing_obligation_id,asset,status,provider,created_at,updated_at)
         VALUES($1,$2,$3,$4,'FUNDED_UNLOCK',$5,'USDT','CREATED','plisio',$6,$6)`,
        [
          randomUUID(),
          `PAY-${randomUUID().slice(0, 12)}`,
          `seal-unlock:${randomUUID()}`,
          legacy.userId,
          legacy.obligationId,
          T0,
        ],
      ),
      "payments",
    );
    const w = await newRollingWorld();
    const purchase = await rollingObligation(w, 1);
    const nowpayments = await rollingPayment(
      w,
      purchase,
      "NOWPAYMENTS",
      "SUBSCRIPTION_PURCHASE",
      "CREATED",
    );
    const renewal = await rollingObligation(w, 1, "SUBSCRIPTION_RENEWAL");
    const mock = await rollingPayment(
      w,
      renewal,
      "MOCK",
      "SUBSCRIPTION_RENEWAL",
      "AWAITING_PAYMENT",
    );
    expect(
      (
        await q("SELECT provider FROM payments WHERE id = ANY($1::uuid[]) ORDER BY provider", [
          [nowpayments, mock],
        ])
      ).rows,
    ).toEqual([{ provider: "MOCK" }, { provider: "NOWPAYMENTS" }]);
  });

  it("SEAL-7b NOWPayments writes survive the seal: invoice evidence, inbox rows and the 0067 guards", async () => {
    const w = await newRollingWorld();
    const obligation = await rollingObligation(w, 1);
    const paymentId = await rollingPayment(
      w,
      obligation,
      "NOWPAYMENTS",
      "SUBSCRIPTION_PURCHASE",
      "AWAITING_PAYMENT",
    );
    await q(
      `INSERT INTO payment_provider_invoices
         (id,payment_id,provider,provider_transaction_id,provider_order_id,relationship,provider_status,
          provider_invoice_id,first_seen_at,last_seen_at)
       VALUES ($1,$2::uuid,'NOWPAYMENTS','np-seal-1',$2::text,'ROOT','waiting','inv-seal',$3,$3)`,
      [randomUUID(), paymentId, T0],
    );
    const sha = (n: number): string => n.toString(16).padStart(64, "0");
    for (const provider of ["NOWPAYMENTS", "MOCK"]) {
      await q(
        `INSERT INTO payment_provider_inbox
           (id,provider,raw_body_sha256,financial_identity,signature_profile,provider_payment_id,payment_id,evidence,body_bytes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'{}',2)`,
        [
          randomUUID(),
          provider,
          sha(provider === "MOCK" ? 11 : 21),
          sha(provider === "MOCK" ? 12 : 22),
          provider === "MOCK" ? null : "SORTED_RECURSIVE_RAW_TOKENS",
          `seal-${provider}`,
          paymentId,
        ],
      );
    }
    expect(
      first(
        (
          await q("SELECT count(*)::int AS n FROM payment_provider_inbox WHERE payment_id=$1", [
            paymentId,
          ])
        ).rows,
      )["n"],
    ).toBe(2);
    const guards = (
      await q(
        `SELECT tgname FROM pg_trigger WHERE tgname IN
           ('payments_intent_fingerprint_guard','payment_provider_invoices_identity_guard','payment_provider_inbox_evidence_guard')
          ORDER BY tgname`,
      )
    ).rows.map((row) => row["tgname"]);
    expect(guards).toEqual([
      "payment_provider_inbox_evidence_guard",
      "payment_provider_invoices_identity_guard",
      "payments_intent_fingerprint_guard",
    ]);
    // the fingerprint guard still refuses a rewrite
    await expect(
      q("UPDATE payments SET intent_fingerprint=$2 WHERE id=$1", [paymentId, "b".repeat(64)]),
    ).rejects.toThrow(/PAYMENT_INTENT_FINGERPRINT_IMMUTABLE/);
  });

  it("SEAL-8 coupons: a rolling campaign is accepted; a calendar campaign and FUNDED_UNLOCK purposes are refused by the seal first", async () => {
    const adminId = await newAdmin(db);
    await insertRow(q, "coupons", await couponColumns(db, { created_by_admin_id: adminId }));
    await expectSealed(
      couponColumns(db, LEGACY_COUPON_OVER).then((row) => insertRow(q, "coupons", row)),
      "coupons",
    );
    const unlockOnly = await couponColumns(db, { terms: COUPON_TERMS(["FUNDED_UNLOCK"]) });
    await expectSealed(insertRow(q, "coupons", unlockOnly), "coupons");
    const mixed = await couponColumns(db, {
      terms: COUPON_TERMS(["SUBSCRIPTION_RENEWAL", "FUNDED_UNLOCK"]),
    });
    await expectSealed(insertRow(q, "coupons", mixed), "coupons");
    // through the seam the old CHECK still refuses the purposes-only shape: the seal is an extra layer, not a replacement
    const viaSeam = await withLegacyHistoryFixture(db, (tx) =>
      refusal(insertRow((text, params = []) => tx.query<Row>(text, params), "coupons", unlockOnly)),
    );
    expect(viaSeam.message).toMatch(/coupons_v2_terms_check/);
    expect(viaSeam.message).not.toMatch(/LEGACY_BILLING_WRITE_RETIRED/);
  });

  it("SEAL-8b coupons UPDATE: a rolling coupon cannot be turned legacy (period start, FUNDED_UNLOCK); the seam allows it; an already-legacy row stays updatable", async () => {
    const rolling = await insertRow(q, "coupons", await couponColumns(db));
    const id = String(rolling["id"]);
    const shape = (): Promise<Row> =>
      q("SELECT weekly_period_start, terms FROM coupons WHERE id=$1", [id]).then((r) =>
        first(r.rows),
      );
    const before = await shape();
    expect(before["weekly_period_start"]).toBeNull();
    // rolling coupon to a calendar period start: refused (the seal fires before the CHECK)
    await expectSealed(
      q("UPDATE coupons SET weekly_period_start=$2 WHERE id=$1", [
        id,
        LEGACY_COUPON_OVER["weekly_period_start"],
      ]),
      "coupons",
    );
    // rolling coupon to a FUNDED_UNLOCK purpose: refused
    await expectSealed(
      q("UPDATE coupons SET terms=$2::jsonb WHERE id=$1", [
        id,
        COUPON_TERMS(["SUBSCRIPTION_RENEWAL", "FUNDED_UNLOCK"]),
      ]),
      "coupons",
    );
    await expectSealed(
      q("UPDATE coupons SET terms=$2::jsonb WHERE id=$1", [id, COUPON_TERMS(["FUNDED_UNLOCK"])]),
      "coupons",
    );
    expect(await shape()).toEqual(before);
    // an unrelated update of the rolling coupon is untouched by the seal
    await q("UPDATE coupons SET campaign_name='seal renamed', updated_at=$2 WHERE id=$1", [
      id,
      new Date("2026-11-03T00:00:00Z"),
    ]);
    // the fixture seam allows the legacy shape (the CHECK still has to hold, so the full calendar shape is written)
    await withLegacyHistoryFixture(db, (tx) =>
      tx.query(
        "UPDATE coupons SET weekly_period_start=$2, starts_at=$3, expires_at=$4, terms=$5::jsonb WHERE id=$1",
        [
          id,
          LEGACY_COUPON_OVER["weekly_period_start"],
          LEGACY_COUPON_OVER["starts_at"],
          LEGACY_COUPON_OVER["expires_at"],
          LEGACY_COUPON_OVER["terms"],
        ],
      ),
    );
    expect((await shape())["weekly_period_start"]).not.toBeNull();
    // the row is now legacy: a later ordinary UPDATE (outside the seam) is not refused by the seal
    await q("UPDATE coupons SET campaign_name='legacy renamed' WHERE id=$1", [id]);
    await q("UPDATE coupons SET terms=$2::jsonb WHERE id=$1", [
      id,
      COUPON_TERMS(["SUBSCRIPTION_RENEWAL", "FUNDED_UNLOCK"]),
    ]);
  });

  it("SEAL-9 funded deadline pair: non-NULL insert refused, any change refused, NULL to NULL and other columns still update", async () => {
    const userId = await newUser(db);
    const fundedId = await plantFundedAccount(db.client, { userId, size: "10000.00000000" }, T0);
    const pair = (): Promise<Row> =>
      q("SELECT last_closed_trade_at, inactivity_deadline_at FROM funded_accounts WHERE id=$1", [
        fundedId,
      ]).then((r) => first(r.rows));
    expect(await pair()).toEqual({ last_closed_trade_at: null, inactivity_deadline_at: null });
    // NULL to NULL (the Phase 9 activation rewrite) and an unrelated column are not changes
    await q(
      "UPDATE funded_accounts SET last_closed_trade_at=NULL, inactivity_deadline_at=NULL, version=version+1 WHERE id=$1",
      [fundedId],
    );
    await q("UPDATE funded_accounts SET updated_at=$2, version=version+1 WHERE id=$1", [
      fundedId,
      T0,
    ]);
    // setting either column is refused
    for (const set of [
      "last_closed_trade_at=$2",
      "inactivity_deadline_at=$2",
      "last_closed_trade_at=$2, inactivity_deadline_at=$2",
    ])
      await expectSealed(
        q(`UPDATE funded_accounts SET ${set} WHERE id=$1`, [fundedId, T0]),
        "funded_accounts.deadline_pair",
      );
    expect(await pair()).toEqual({ last_closed_trade_at: null, inactivity_deadline_at: null });
    // a populated legacy pair (seeded through the seam) is frozen, including the move to NULL
    await withLegacyHistoryFixture(db, (tx) =>
      tx.query(
        "UPDATE funded_accounts SET last_closed_trade_at=$2, inactivity_deadline_at=$3 WHERE id=$1",
        [fundedId, T0, new Date(T0.getTime() + 30 * 86_400_000)],
      ),
    );
    await expectSealed(
      q("UPDATE funded_accounts SET inactivity_deadline_at=NULL WHERE id=$1", [fundedId]),
      "funded_accounts.deadline_pair",
    );
    await expectSealed(
      q("UPDATE funded_accounts SET last_closed_trade_at=$2 WHERE id=$1", [
        fundedId,
        new Date(T0.getTime() + 1000),
      ]),
      "funded_accounts.deadline_pair",
    );
    await q("UPDATE funded_accounts SET updated_at=$2, version=version+1 WHERE id=$1", [
      fundedId,
      new Date(T0.getTime() + 5000),
    ]);
    // an INSERT carrying either value is refused (a real second journey supplies the challenge FK)
    const second = await newUser(db);
    const secondFunded = await plantFundedAccount(
      db.client,
      { userId: second, size: "10000.00000000" },
      T0,
    );
    const secondChallenge = String(
      first(
        (
          await q("SELECT source_challenge_id::text AS id FROM funded_accounts WHERE id=$1", [
            secondFunded,
          ])
        ).rows,
      )["id"],
    );
    await q("DELETE FROM funded_accounts WHERE id=$1", [secondFunded]);
    for (const column of ["last_closed_trade_at", "inactivity_deadline_at"]) {
      await expectSealed(
        q(
          `INSERT INTO funded_accounts(id,user_id,source_challenge_id,public_account_id,public_number,mode,
             original_funded_size,current_funded_size,status,activated_at,${column},created_at,updated_at)
           VALUES($1,$2,$3,$4,(SELECT COALESCE(MAX(public_number),0)+1 FROM funded_accounts),'UNIVERSAL',
             '10000.00000000','10000.00000000','ACTIVE',$5,$5,$5,$5)`,
          [randomUUID(), second, secondChallenge, `FD-${randomUUID().slice(0, 12)}`, T0],
        ),
        "funded_accounts.deadline_pair",
      );
    }
  });

  it("SEAL-10 seam: unset, off and a leaked session setting refuse; on allows only inside the transaction; the regex is in the function", async () => {
    const userId = await newUser(db);
    const sub = async (): Promise<Row> =>
      legacySubscriptionRow(userId, await newCheckout(db, userId), randomUUID());
    // unset
    await expectSealed(
      sub().then((row) => insertRow(q, "weekly_subscriptions", row)),
      "weekly_subscriptions",
    );
    // off
    await expectSealed(
      inTx(async (tx) => {
        await tx.query("SELECT set_config('propfirm.legacy_history_fixture','off',true)", []);
        return insertRow(
          (text, params = []) => tx.query<Row>(text, params),
          "weekly_subscriptions",
          await sub(),
        );
      }),
      "weekly_subscriptions",
    );
    // any value other than the exact string 'on'
    for (const value of ["ON", "true", "1", "on "]) {
      await expectSealed(
        inTx(async (tx) => {
          await tx.query("SELECT set_config('propfirm.legacy_history_fixture',$1,true)", [value]);
          return insertRow(
            (text, params = []) => tx.query<Row>(text, params),
            "weekly_subscriptions",
            await sub(),
          );
        }),
        "weekly_subscriptions",
      );
    }
    // on, through the helper: allowed, and the setting does not outlive the transaction
    const allowed = await sub();
    await withLegacyHistoryFixture(db, (tx) =>
      insertRow(
        (text, params = []) => tx.query<Row>(text, params),
        "weekly_subscriptions",
        allowed,
      ),
    );
    await expectSealed(
      sub().then((row) => insertRow(q, "weekly_subscriptions", row)),
      "weekly_subscriptions",
    );
    expect(
      first((await q("SELECT current_setting('propfirm.legacy_history_fixture', true) AS v")).rows)[
        "v"
      ],
    ).not.toBe("on");
    // the helper also accepts an open transaction
    const nested = await sub();
    await inTx((tx) =>
      withLegacyHistoryFixture(tx, (inner) =>
        insertRow(
          (text, params = []) => inner.query<Row>(text, params),
          "weekly_subscriptions",
          nested,
        ),
      ),
    );
    // the isolated-database name regex is inside the function and a production-style name cannot satisfy it
    const definition = String(
      first(
        (
          await q(
            "SELECT pg_get_functiondef('public.legacy_history_fixture_allowed()'::regprocedure) AS def",
          )
        ).rows,
      )["def"],
    );
    expect(definition).toContain("_test_vitest_[a-f0-9]{16}$");
    expect(definition).toContain("current_database()");
    const regex = "_test_vitest_[a-f0-9]{16}$";
    const verdicts = (
      await q(
        `SELECT n, n ~ $1 AS isolated FROM unnest(ARRAY['propfirm','propfirm_test','propfirm_production','propfirm_test_vitest_0123456789abcdef','propfirm_test_vitest_0123456789abcdeg']) AS n`,
        [regex],
      )
    ).rows.map((row) => [row["n"], row["isolated"]]);
    expect(verdicts).toEqual([
      ["propfirm", false],
      ["propfirm_test", false],
      ["propfirm_production", false],
      ["propfirm_test_vitest_0123456789abcdef", true],
      ["propfirm_test_vitest_0123456789abcdeg", false],
    ]);
    expect(db.databaseName).toMatch(/_test_vitest_[a-f0-9]{16}$/);
  });

  it("SEAL-11 the immutable-row triggers are untouched: seeded history can still not be updated or deleted", async () => {
    const legacy = await plantLegacyHistory(db);
    const names = (
      await q(
        `SELECT tgname, tgenabled FROM pg_trigger
          WHERE tgname IN ('billing_periods_immutable','weekly_affiliate_commissions_immutable',
                           'weekly_subscriptions_snapshot_guard','billing_obligations_snapshot_guard')
          ORDER BY tgname`,
      )
    ).rows;
    expect(names).toEqual([
      { tgname: "billing_obligations_snapshot_guard", tgenabled: "O" },
      { tgname: "billing_periods_immutable", tgenabled: "O" },
      { tgname: "weekly_affiliate_commissions_immutable", tgenabled: "O" },
      { tgname: "weekly_subscriptions_snapshot_guard", tgenabled: "O" },
    ]);
    // seeding through the seam does not open them: the seam is only read by the insert guards
    await withLegacyHistoryFixture(db, async (tx) => {
      const run: Query = (text, params = []) => tx.query<Row>(text, params);
      expect(
        (
          await refusal(
            run("UPDATE billing_periods SET created_at=$2 WHERE id=$1", [legacy.periodId, T0]),
          )
        ).message,
      ).toBeTruthy();
    });
    await expect(
      q("UPDATE billing_periods SET created_at=$2 WHERE id=$1", [legacy.periodId, T0]),
    ).rejects.toThrow();
    await expect(q("DELETE FROM billing_periods WHERE id=$1", [legacy.periodId])).rejects.toThrow();
    await expect(
      q("DELETE FROM weekly_affiliate_commissions WHERE payment_id=$1", [legacy.paymentId]),
    ).rejects.toThrow();
    await expect(
      q("UPDATE weekly_affiliate_commissions SET amount='0.01000000' WHERE payment_id=$1", [
        legacy.paymentId,
      ]),
    ).rejects.toThrow();
    await expect(
      q("DELETE FROM weekly_subscriptions WHERE id=$1", [legacy.subscriptionId]),
    ).rejects.toThrow();
  });

  it("SEAL-12 legacy rows seeded through the seam satisfy every CHECK, stay readable and keep their Monday shape", async () => {
    const legacy = await plantLegacyHistory(db);
    const unvalidated = (
      await q(
        `SELECT conrelid::regclass::text AS tbl, conname FROM pg_constraint
          WHERE contype='c' AND NOT convalidated AND connamespace='public'::regnamespace`,
      )
    ).rows;
    expect(unvalidated).toEqual([]);
    const read = first(
      (
        await q(
          `SELECT s.billing_state, s.unlock_fee::text AS unlock_fee, o.state AS obligation_state, o.purchased_weeks, p.kind AS period_kind,
                  extract(epoch FROM (p.period_end - p.period_start))::int AS period_seconds,
                  extract(isodow FROM s.renewal_anchor AT TIME ZONE 'UTC')::int AS anchor_dow
             FROM weekly_subscriptions s
             JOIN billing_obligations o ON o.subscription_id=s.id
             JOIN billing_periods p ON p.obligation_id=o.id
            WHERE s.id=$1`,
          [legacy.subscriptionId],
        )
      ).rows,
    );
    expect(read).toEqual({
      billing_state: "PAID",
      unlock_fee: "27.00000000",
      obligation_state: "SETTLED",
      purchased_weeks: null,
      period_kind: null,
      period_seconds: 168 * 3600,
      anchor_dow: 1,
    });
    expect(
      first(
        (
          await q(
            "SELECT count(*)::int AS n FROM weekly_affiliate_commissions WHERE payment_id=$1",
            [legacy.paymentId],
          )
        ).rows,
      )["n"],
    ).toBe(1);
  });

  it("SEAL-13 the legacy columns carry the read-only comment and no column was dropped", async () => {
    const comments = (
      await q(
        `SELECT c.relname || '.' || a.attname AS col, col_description(c.oid, a.attnum) AS note
           FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
          WHERE c.relnamespace='public'::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
            AND col_description(c.oid, a.attnum) = 'LEGACY history (PV-ROLLING-MODEL-002): read only'
          ORDER BY 1`,
      )
    ).rows.map((row) => row["col"]);
    expect(comments).toEqual([
      "affiliate_customer_links.qualifying_purchase_count",
      "affiliate_profiles.qualifying_purchase_count_projection",
      "billing_obligations.deadline",
      "billing_obligations.period_end",
      "billing_obligations.period_start",
      "billing_obligations.waived_from",
      "coupons.weekly_period_start",
      "funded_accounts.inactivity_deadline_at",
      "funded_accounts.last_closed_trade_at",
      "weekly_subscriptions.renewal_anchor",
      "weekly_subscriptions.unlock_fee",
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// SEAL-UPG-1 (V35): populated upgrade across 0068
// ---------------------------------------------------------------------------------------------

async function createChainFolder(lastIdx: number): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "legacy-seal-"));
  await mkdir(join(folder, "meta"));
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
  ) as {
    entries: { idx: number; tag: string }[];
  };
  const entries = journal.entries.filter(({ idx }) => idx <= lastIdx);
  await Promise.all(
    entries.map(({ tag }) =>
      copyFile(join(migrationsFolder, `${tag}.sql`), join(folder, `${tag}.sql`)),
    ),
  );
  await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  return folder;
}

const SNAPSHOT_TABLES = [
  "weekly_subscriptions",
  "billing_obligations",
  "billing_periods",
  "weekly_affiliate_commissions",
  "payments",
  "coupons",
  "funded_accounts",
  "challenge_checkouts",
  "users",
];

describe("SEAL-UPG-1 populated upgrade (V35)", () => {
  let upg: IsolatedTestDatabase;
  let chain67: string;
  const uq: Query = (text, params = []) => upg.client.query<Row>(text, params);

  beforeAll(async () => {
    chain67 = await createChainFolder(67);
    upg = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: chain67,
    });
  }, 120_000);
  afterAll(async () => {
    if (upg) {
      await upg.close();
      await upg.destroy();
    }
    await rm(chain67, { recursive: true, force: true });
  });

  async function snapshot(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const table of SNAPSHOT_TABLES) {
      const row = first(
        (
          await uq(
            `SELECT count(*)::int AS n, md5(coalesce(string_agg(t::text, '|' ORDER BY t.id::text), '')) AS digest FROM ${table} t`,
          )
        ).rows,
      );
      out[table] = `${String(row["n"])}:${String(row["digest"])}`;
    }
    return out;
  }
  const tableNames = async (): Promise<string[]> =>
    (
      await uq(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`,
      )
    ).rows.map((row) => String(row["table_name"]));
  const historyDigest = async (): Promise<string> =>
    String(
      first(
        (
          await uq(
            "SELECT md5(string_agg(id::text || ':' || hash || ':' || created_at::text, '|' ORDER BY id)) AS d FROM drizzle.__drizzle_migrations",
          )
        ).rows,
      )["d"],
    );

  it("applies 0068 over populated legacy and rolling history without changing a single row", async () => {
    expect(
      first((await uq("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations")).rows)["n"],
    ).toBe(68);
    expect(
      first(
        (await uq("SELECT to_regproc('public.guard_no_new_legacy_billing_row()')::text AS f")).rows,
      )["f"],
    ).toBeNull();

    // legacy history: two settled Monday purchases, an unpaid legacy obligation, a funded account with a frozen-to-be pair
    const one = await plantLegacyHistory(upg);
    const two = await plantLegacyHistory(upg);
    await withLegacyHistoryFixture(upg, (tx) =>
      insertRow(
        (text, params = []) => tx.query<Row>(text, params),
        "billing_obligations",
        legacyObligationRow(two.subscriptionId, randomUUID(), new Date(T0.getTime() + WEEK_MS)),
      ),
    );
    const fundedUser = await newUser(upg);
    const fundedId = await plantFundedAccount(
      upg.client,
      { userId: fundedUser, size: "10000.00000000" },
      T0,
    );
    await uq(
      "UPDATE funded_accounts SET last_closed_trade_at=$2, inactivity_deadline_at=$3 WHERE id=$1",
      [fundedId, T0, new Date(T0.getTime() + 30 * 86_400_000)],
    );
    // rolling history on the same chain: a rolling subscription with an obligation and a NOWPAYMENTS-era payment
    const rollingUser = await newUser(upg);
    const rollingCheckout = await newCheckout(upg, rollingUser);
    const rollingChallenge = String(
      first(
        (
          await uq("SELECT source_challenge_id::text AS id FROM funded_accounts WHERE id=$1", [
            await plantFundedAccount(
              upg.client,
              { userId: rollingUser, size: "10000.00000000" },
              T0,
            ),
          ])
        ).rows,
      )["id"],
    );
    const price = await priceVersion(upg);
    const rollingSubscription = randomUUID();
    await uq(
      `INSERT INTO weekly_subscriptions(id,user_id,initial_checkout_id,evaluation_challenge_id,
         account_size,weekly_fee,created_at,updated_at,billing_state,scope,plan,price_version_id,version)
       VALUES($1,$2,$3,$4,'10000.00000000','14.99000000',$5,$5,'PENDING','EVALUATION','ONE_STEP',$6,0)`,
      [rollingSubscription, rollingUser, rollingCheckout, rollingChallenge, T0, price],
    );
    expect(one.subscriptionId).not.toBe(two.subscriptionId);

    const before = await snapshot();
    const tablesBefore = await tableNames();
    const historyBefore = await historyDigest();
    for (const table of [
      "weekly_subscriptions",
      "billing_obligations",
      "billing_periods",
      "weekly_affiliate_commissions",
      "payments",
      "coupons",
      "funded_accounts",
    ])
      expect(Number(before[table]?.split(":")[0]), table).toBeGreaterThan(0);

    await applyMigrations({ database: upg.client.db, migrationsFolder });

    expect(
      first((await uq("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations")).rows)["n"],
    ).toBe(69);
    expect(await snapshot()).toEqual(before);
    expect(await tableNames()).toEqual(tablesBefore);
    // the applied history rows 1..68 are byte-identical
    expect(
      String(
        first(
          (
            await uq(
              "SELECT md5(string_agg(id::text || ':' || hash || ':' || created_at::text, '|' ORDER BY id)) AS d FROM drizzle.__drizzle_migrations WHERE id <= 68",
            )
          ).rows,
        )["d"],
      ),
    ).toBe(historyBefore);
    const journal = JSON.parse(
      await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    expect(journal.entries.at(-1)?.tag).toBe("0068_retire_legacy_billing_write_paths");

    // no orphan relationships after the upgrade
    const orphans = first(
      (
        await uq(
          `SELECT
             (SELECT count(*)::int FROM billing_obligations o LEFT JOIN weekly_subscriptions s ON s.id=o.subscription_id WHERE s.id IS NULL) AS obligations,
             (SELECT count(*)::int FROM billing_periods p LEFT JOIN billing_obligations o ON o.id=p.obligation_id WHERE p.obligation_id IS NOT NULL AND o.id IS NULL) AS periods,
             (SELECT count(*)::int FROM weekly_affiliate_commissions c LEFT JOIN payments p ON p.id=c.payment_id WHERE p.id IS NULL) AS commissions,
             (SELECT count(*)::int FROM payments p LEFT JOIN billing_obligations o ON o.id=p.billing_obligation_id WHERE p.billing_obligation_id IS NOT NULL AND o.id IS NULL) AS payments`,
        )
      ).rows,
    );
    expect(orphans).toEqual({ obligations: 0, periods: 0, commissions: 0, payments: 0 });

    // the seal is live on the upgraded database, the planted history is still readable
    await expectSealed(
      uq(
        "INSERT INTO weekly_affiliate_commissions(id,payment_id,obligation_id,affiliate_id,affiliate_code_id,rate,basis,amount,created_at) VALUES($1,$2,$3,$4,$5,10,'9.00000000','0.90000000',$6)",
        [randomUUID(), one.paymentId, one.obligationId, one.affiliateId, one.affiliateCodeId, T0],
      ),
      "weekly_affiliate_commissions",
    );
    await expectSealed(
      uq("UPDATE funded_accounts SET inactivity_deadline_at=NULL WHERE id=$1", [fundedId]),
      "funded_accounts.deadline_pair",
    );
    expect(
      first(
        (
          await uq("SELECT billing_state FROM weekly_subscriptions WHERE id=$1", [
            one.subscriptionId,
          ])
        ).rows,
      )["billing_state"],
    ).toBe("PAID");
    expect(
      first(
        (
          await uq(
            "SELECT count(*)::int AS n FROM weekly_subscriptions WHERE id=$1 AND scope IS NULL",
            [two.subscriptionId],
          )
        ).rows,
      )["n"],
    ).toBe(1);
  });
});
