import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  withLegacyHistoryFixture,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

/**
 * Migration 0064 (design 3.3 item 4): the FUNDED_ACTIVATION purpose (FA-SCHEMA-1..6). One confirmed
 * payment for an unactivated FUNDED subscription starts the first paid interval as an INITIAL grant;
 * free Funded stays forbidden and every legacy purpose keeps its predicate.
 */
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const T0 = new Date("2026-11-03T00:00:00.000Z");
const WEEK = 604_800;
const FP = "b".repeat(64);

let db: IsolatedTestDatabase;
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
}, 30_000);

type Row = Record<string, unknown>;
type Run = (text: string, params?: readonly unknown[]) => Promise<{ rows: Row[] }>;
const q: Run = (text, params = []) => db.client.query<Row>(text, [...params]);
/** Migration 0068 seam: the legacy-shape case keeps exercising the older guards beneath the seal. */
const legacyRun: Run = (text, params = []) =>
  withLegacyHistoryFixture(db, (tx) => tx.query<Row>(text, params));
let displayNumber = 840000;

/** An evaluation challenge (the source of a Funded shell). */
async function challengeFixture(): Promise<{
  userId: string;
  challengeId: string;
  checkoutId: string;
}> {
  const userId = randomUUID();
  const [checkout, order, challengeId] = [randomUUID(), randomUUID(), randomUUID()];
  await q(
    `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
     VALUES($1,$4,$2,$2,'ACTIVE',$3,$3)`,
    [userId, `${userId}@fa.test`, T0, ++displayNumber],
  );
  const product = (
    await q(
      "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND status='ACTIVE' LIMIT 1",
    )
  ).rows[0] as { id: string };
  const model = (
    await q(
      "SELECT m.id::text AS model, v.id::text AS version FROM challenge_models m JOIN challenge_model_rule_versions v ON v.model_id=m.id WHERE v.status='ACTIVE'",
    )
  ).rows[0] as { model: string; version: string };
  await q(
    `INSERT INTO challenge_checkouts(id,public_checkout_id,user_id,challenge_product_id,product_snapshot,quantity,
       unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,total_discount_amount,total_final_amount,
       currency,code_application_type,status,idempotency_key,request_fingerprint,created_at,updated_at,completed_at,version)
     VALUES ($1,$2,$3,$4,'{}',1,10,0,10,10,0,10,'USD','NONE','COMPLETED',$5,$6,$7,$7,$7,0)`,
    [checkout, randomUUID(), userId, product.id, randomUUID(), randomUUID(), T0],
  );
  await q(
    `INSERT INTO challenge_orders(id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
       base_amount,discount_amount,final_amount,currency,code_application_type,status,created_at,updated_at,completed_at,version)
     VALUES ($1,$2,$3,$4,$5,'{}',10,0,10,'USD','NONE','COMPLETED',$6,$6,$6,0)`,
    [order, randomUUID(), checkout, userId, product.id, T0],
  );
  await q(
    `INSERT INTO challenges(id,user_id,challenge_order_id,challenge_type,challenge_model_id,model_rule_version_id,
       original_account_size,product_version,current_phase_number,status,created_at,version)
     VALUES ($1,$2,$3,'ONE_STEP',$4,$5,10000,4,1,'PASSED',$6,0)`,
    [challengeId, userId, order, model.model, model.version, T0],
  );
  return { userId, challengeId, checkoutId: checkout };
}

async function priceId(plan: string, size: number): Promise<string> {
  return String(
    (
      await q(
        "SELECT id FROM subscription_price_versions WHERE plan=$1 AND account_size=$2 AND status='PUBLISHED'",
        [plan, size],
      )
    ).rows[0]!["id"],
  );
}

interface World {
  userId: string;
  subscriptionId: string;
  priceId: string;
}
/** A FUNDED shell with its unactivated FUNDED subscription (scope FUNDED, no checkout, no evaluation link). */
async function fundedWorld(over: Row = {}, useCheckout = false): Promise<World> {
  const { userId, challengeId, checkoutId } = await challengeFixture();
  const fundedId = randomUUID();
  await q(
    `INSERT INTO funded_accounts(id,user_id,source_challenge_id,public_account_id,public_number,mode,original_funded_size,current_funded_size,status,created_at,updated_at)
     VALUES($1::uuid,$2,$3,$1::text,$4,'UNIVERSAL',10000,10000,'PENDING_ACTIVATION',$5,$5)`,
    [fundedId, userId, challengeId, ++displayNumber, T0],
  );
  const price = await priceId("ONE_STEP", 10000);
  const subscriptionId = randomUUID();
  const row: Row = {
    id: subscriptionId,
    user_id: userId,
    account_size: "10000.00000000",
    weekly_fee: "14.99000000",
    billing_state: "PENDING",
    scope: "FUNDED",
    plan: "ONE_STEP",
    price_version_id: price,
    funded_account_id: fundedId,
    ...(useCheckout ? { initial_checkout_id: checkoutId } : {}),
    created_at: T0,
    updated_at: T0,
    ...over,
  };
  const cols = Object.keys(row);
  await q(
    `INSERT INTO weekly_subscriptions(${cols.join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")})`,
    cols.map((c) => row[c]),
  );
  return { userId, subscriptionId, priceId: price };
}

async function obligation(
  w: World,
  purpose: string,
  weeks = 1,
  over: Row = {},
  run: Run = q,
): Promise<string> {
  const id = randomUUID();
  const amount = (14.99 * weeks).toFixed(8);
  const row: Row = {
    id,
    subscription_id: w.subscriptionId,
    purpose,
    amount,
    commission_basis: amount,
    discount_amount: "0",
    state: "DUE",
    idempotency_key: `fa:${id}`,
    created_at: T0,
    updated_at: T0,
    purchased_weeks: weeks,
    duration_seconds: weeks * WEEK,
    unit_price: "14.99000000",
    price_version_id: w.priceId,
    discount_source: "NONE",
    commission_category: purpose === "FUNDED_ACTIVATION" ? "FIRST_PURCHASE" : "ORDINARY_RENEWAL",
    override_state: "NONE",
    request_fingerprint: FP,
    ...over,
  };
  const cols = Object.keys(row);
  await run(
    `INSERT INTO billing_obligations(${cols.join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")})`,
    cols.map((c) => row[c]),
  );
  return id;
}

async function payment(
  w: World,
  obligationId: string,
  purpose: string,
  over: Row = {},
): Promise<string> {
  const id = randomUUID();
  const row: Row = {
    id,
    public_payment_id: `PAY-${id.slice(0, 12)}`,
    idempotency_key: `fa-pay:${id}`,
    user_id: w.userId,
    purpose,
    challenge_checkout_id: null,
    billing_obligation_id: obligationId,
    asset: "USDT",
    status: "CONFIRMED",
    provider: "plisio",
    created_at: T0,
    updated_at: T0,
    ...over,
  };
  const cols = Object.keys(row);
  await q(
    `INSERT INTO payments(${cols.join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")})`,
    cols.map((c) => row[c]),
  );
  return id;
}

/** One grant as the writer performs it: period row, then the subscription cache, one transaction. */
async function grant(
  w: World,
  obligationId: string,
  paymentId: string,
  kind: string,
  previous: string | null = null,
): Promise<void> {
  const client = await db.client.pool.connect();
  try {
    await client.query("BEGIN");
    const clock = await client.query<{ t: string }>(
      "SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS t",
    );
    const now = clock.rows[0]?.t;
    if (now === undefined) throw new Error("Missing database clock sample");
    const ledgerId = randomUUID();
    await client.query(
      `INSERT INTO ledger_transactions(id,transaction_type,source_type,source_id,idempotency_key,status,occurred_at,posted_at,created_at)
       VALUES($1,'WEEKLY_BILLING_RECEIPT','PAYMENT',$2,$3,'POSTED',$4,$4,$4)`,
      [ledgerId, paymentId, `fa-ledger:${ledgerId}`, T0],
    );
    await client.query(
      `INSERT INTO billing_periods(id,subscription_id,obligation_id,payment_id,period_start,period_end,created_at,kind,purchased_weeks,
         duration_seconds,activated_at,previous_paid_through,ledger_transaction_id)
       VALUES($1,$2,$3,$4,$5::timestamptz,$5::timestamptz + ($6::bigint * interval '1 second'),$5::timestamptz,$7,1,$6::bigint,$5::timestamptz,$8::timestamptz,$9)`,
      [
        randomUUID(),
        w.subscriptionId,
        obligationId,
        paymentId,
        now,
        WEEK,
        kind,
        previous,
        ledgerId,
      ],
    );
    await client.query(
      `UPDATE weekly_subscriptions SET paid_through=$2::timestamptz + ($3::bigint * interval '1 second'),
         activated_at=COALESCE(activated_at,$2::timestamptz), billing_state='PAID', version=version+1 WHERE id=$1`,
      [w.subscriptionId, now, WEEK],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

describe("migration 0064 FUNDED_ACTIVATION (FA-SCHEMA-1..6)", () => {
  it("FA-SCHEMA-1 accepts a rolling FUNDED_ACTIVATION obligation and a checkout-less payment, and widens exactly the named checks", async () => {
    const w = await fundedWorld();
    const o = await obligation(w, "FUNDED_ACTIVATION", 2);
    await payment(w, o, "FUNDED_ACTIVATION");
    // a payment of this purpose never carries a checkout
    const w2 = await fundedWorld();
    const o2 = await obligation(w2, "FUNDED_ACTIVATION");
    await expect(
      payment(w2, o2, "FUNDED_ACTIVATION", { challenge_checkout_id: randomUUID() }),
    ).rejects.toThrow(/payments_purpose_relation_check|foreign key/);
    const defs = await q(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname IN
         ('payments_purpose_check','payments_purpose_relation_check','billing_obligations_purpose_check','billing_obligations_rolling_check')`,
    );
    expect(defs.rows).toHaveLength(4);
    for (const d of defs.rows) expect(String(d["def"])).toContain("FUNDED_ACTIVATION");
    expect(
      String(
        (
          await q(
            "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname='challenges_challenge_type_check'",
          )
        ).rows[0]!["def"],
      ),
    ).toContain("TWO_STEP");
  }, 60_000);

  it("FA-SCHEMA-2 refuses the purpose on a legacy-shaped obligation, an evaluation subscription and an activated subscription", async () => {
    const w = await fundedWorld();
    await expect(
      obligation(
        w,
        "FUNDED_ACTIVATION",
        1,
        {
          purchased_weeks: null,
          duration_seconds: null,
          unit_price: null,
          price_version_id: null,
          discount_source: null,
          commission_category: null,
          override_state: null,
          request_fingerprint: null,
          period_start: T0,
          period_end: new Date(T0.getTime() + WEEK * 1000),
          deadline: T0,
        },
        legacyRun,
      ),
    ).rejects.toThrow(
      /billing_obligations_funded_activation_rolling_check|billing_obligations_calendar_check|FUNDED_ACTIVATION_SUBSCRIPTION_INVALID/,
    );
    const evaluation = await fundedWorld({ scope: "EVALUATION", funded_account_id: null }, true);
    await expect(obligation(evaluation, "FUNDED_ACTIVATION")).rejects.toThrow(
      /FUNDED_ACTIVATION_SUBSCRIPTION_INVALID/,
    );
    const activated = await fundedWorld();
    const first = await obligation(activated, "FUNDED_ACTIVATION");
    await grant(activated, first, await payment(activated, first, "FUNDED_ACTIVATION"), "INITIAL");
    await expect(obligation(activated, "FUNDED_ACTIVATION")).rejects.toThrow(
      "FUNDED_ACTIVATION_SUBSCRIPTION_INVALID",
    );
  }, 60_000);

  it("FA-SCHEMA-3 grants the first paid interval as INITIAL and sets paid_through one purchased duration later", async () => {
    const w = await fundedWorld();
    const o = await obligation(w, "FUNDED_ACTIVATION", 1);
    await grant(w, o, await payment(w, o, "FUNDED_ACTIVATION"), "INITIAL");
    const s = (
      await q("SELECT paid_through, activated_at FROM weekly_subscriptions WHERE id=$1", [
        w.subscriptionId,
      ])
    ).rows[0]!;
    expect((s["paid_through"] as Date).getTime() - (s["activated_at"] as Date).getTime()).toBe(
      WEEK * 1000,
    );
  }, 60_000);

  it("FA-SCHEMA-4 pairs INITIAL with the activation and purchase purposes only; renewals keep ADVANCE and LATE", async () => {
    const w = await fundedWorld();
    const o = await obligation(w, "FUNDED_ACTIVATION");
    await expect(grant(w, o, await payment(w, o, "FUNDED_ACTIVATION"), "ADVANCE")).rejects.toThrow(
      "BILLING_PERIOD_AUTHORITY_MISMATCH",
    );
    const w2 = await fundedWorld();
    const renewal = await obligation(w2, "SUBSCRIPTION_RENEWAL");
    await expect(
      grant(w2, renewal, await payment(w2, renewal, "SUBSCRIPTION_RENEWAL"), "INITIAL"),
    ).rejects.toThrow("BILLING_PERIOD_AUTHORITY_MISMATCH");
  }, 60_000);

  it("FA-SCHEMA-5 keeps free Funded forbidden: no grant without a confirmed payment, and no promotion-grant path on FUNDED scope", async () => {
    const w = await fundedWorld();
    const o = await obligation(w, "FUNDED_ACTIVATION");
    const unconfirmed = await payment(w, o, "FUNDED_ACTIVATION", { status: "AWAITING_PAYMENT" });
    await expect(grant(w, o, unconfirmed, "INITIAL")).rejects.toThrow(
      "BILLING_PERIOD_AUTHORITY_MISMATCH",
    );
    const def = String(
      (
        await q(
          "SELECT pg_get_functiondef('public.prop_venturas_billing_period_guard()'::regprocedure) AS d",
        )
      ).rows[0]!["d"],
    );
    expect(def).toContain("s.scope = 'EVALUATION'");
    expect(def).toContain("'FUNDED_ACTIVATION'");
    const coupon = String(
      (
        await q(
          "SELECT pg_get_functiondef('public.prop_venturas_coupon_obligation_evidence()'::regprocedure) AS d",
        )
      ).rows[0]!["d"],
    );
    expect(coupon).toContain("s.scope = 'EVALUATION'");
    expect(coupon).not.toContain("FUNDED_ACTIVATION");
    expect(
      (
        await q("SELECT count(*)::int AS n FROM billing_periods WHERE subscription_id=$1", [
          w.subscriptionId,
        ])
      ).rows,
    ).toEqual([{ n: 0 }]);
  }, 60_000);

  it("FA-SCHEMA-6 leaves the legacy purposes and the weekly service unreachable by the new purpose", async () => {
    const purposes = String(
      (
        await q(
          "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname='billing_obligations_purpose_check'",
        )
      ).rows[0]!["def"],
    );
    for (const p of [
      "SUBSCRIPTION_PURCHASE",
      "SUBSCRIPTION_RENEWAL",
      "FUNDED_UNLOCK",
      "FUNDED_ACTIVATION",
    ])
      expect(purposes).toContain(p);
    expect(
      (
        await q(
          "SELECT has_function_privilege('public','public.guard_funded_activation_obligation()','EXECUTE') AS e",
        )
      ).rows,
    ).toEqual([{ e: false }]);
  }, 60_000);
});
