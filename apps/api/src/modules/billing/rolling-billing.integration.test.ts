import { NowPaymentsTestRig, testPaymentPolicy } from "../commerce/testing/nowpayments-test-rig.js";
import { deployRollingCatalog } from "../commerce/testing/payment-test-database.js";
/**
 * PV-ROLLING-MODEL-002 Phase 5 (design 7.1): rolling billing service, router and settlement on a real
 * PostgreSQL schema (0063 chain). RB-V01..V04, V22, V37 (D14) and the coupon, discount, commission,
 * held-receipt, correction and inertness cases. The concurrency matrix is `rolling-billing-races`.
 *
 * Rolling grants use the real database clock (the billing-period guard requires `activated_at` within
 * real time), so `setDatabaseRiskClock` is never used. Expired coverage is planted outside the writer
 * with the user triggers of `weekly_subscriptions` off in the disposable database; every grant, hold
 * and release itself runs through the real services, writers and guards.
 */
import { randomUUID } from "node:crypto";
import { withTransaction } from "@propfirm/database";
import { withLegacyHistoryFixture, type IsolatedTestDatabase } from "@propfirm/database/test-utils";
import { MockPaymentProvider, type PaymentInvoice } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AffiliateDiscountService } from "../affiliates/affiliate-discount-service.js";
import {
  openFactoryDatabase,
  seedAdmin,
  seedAffiliate,
  seedUser,
  type SeededAdmin,
  type SeededAffiliate,
} from "../affiliates/affiliate-test-fixtures.js";
import { CreateChallengeUseCase } from "../challenges/application/index.js";
import {
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeRiskBootstrap,
  UtcEvaluationTradingDay,
} from "../challenges/infrastructure/index.js";
import { CreateChallengeOrderUseCase } from "../commerce/application/create-challenge-order.js";
import { FulfillPaidChallengeOrderUseCase } from "../commerce/application/fulfill-paid-challenge-order.js";
import { DrizzleActiveChallengeRuleResolver } from "../commerce/infrastructure/drizzle-active-challenge-rule-resolver.js";
import { DrizzleCommercePersistence } from "../commerce/infrastructure/drizzle-commerce-persistence.js";
import { DrizzlePaymentPersistence } from "../commerce/infrastructure/drizzle-payment-persistence.js";
import { SubscriptionPriceService } from "./subscription-price-service.js";
import { CouponService, type RollingCouponWrite } from "../coupons/coupon-service.js";
import {
  ALLOW_ALL_ELIGIBILITY,
  type IssueResult,
  type RollingEligibilityPort,
  type RollingObligationView,
} from "./billing-port.js";
import { BillingRouter } from "./billing-router.js";
import { InitiateBillingPayment } from "./initiate-billing-payment.js";
import { RollingBillingService } from "./rolling-billing-service.js";
import { LegacyBillingRetirement } from "./legacy-billing-retirement.js";

const WEEK_SECONDS = 604_800;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TS = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

class OffsetClock implements Clock {
  offsetMs = 0;
  fixed: Date | null = null;
  now(): Date {
    return this.fixed !== null ? new Date(this.fixed) : new Date(Date.now() + this.offsetMs);
  }
}

describe("rolling billing service on PostgreSQL (RB)", () => {
  let db: IsolatedTestDatabase;
  let admin: SeededAdmin;
  const clock = new OffsetClock();
  let provider: MockPaymentProvider;
  let rolling: RollingBillingService;
  let commercePersistence: DrizzleCommercePersistence;
  let fulfillmentUseCase: FulfillPaidChallengeOrderUseCase;
  let payments: DrizzlePaymentPersistence;
  let initiation: InitiateBillingPayment;
  let settlement: NowPaymentsTestRig;
  let discounts: AffiliateDiscountService;
  let productId: string;
  let serial = 0;
  /** The Phase 6 D17 hook, driven by the tests. */
  const gate = { deny: false };
  const port: RollingEligibilityPort = {
    assertConfirmable: (tx, context) =>
      gate.deny
        ? Promise.resolve({ ok: false as const, reason: "D17_TEST_BLOCK" })
        : ALLOW_ALL_ELIGIBILITY.assertConfirmable(tx, context),
  };

  const q = <T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ) => db.client.query<T>(sql, [...params]);
  const row = async <T extends Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<T> => {
    const found = (await q<T>(sql, params)).rows[0];
    if (found === undefined) throw new Error(`ROW_EXPECTED: ${sql.slice(0, 80)}`);
    return found;
  };
  const count = async (sql: string, params: readonly unknown[] = []) =>
    Number((await row<{ n: string }>(`SELECT count(*)::text AS n FROM (${sql}) t`, params)).n);
  const audited = async (action: string) => ({
    adminId: admin.adminId,
    auditEventId: await admin.audit(action),
  });

  beforeAll(async () => {
    db = await openFactoryDatabase();
    // The deployed catalog (P0-7): production never sells from the pre-flip 9..99 rows.
    await deployRollingCatalog(db);
    admin = await seedAdmin(db, new Date());
    await q("UPDATE challenge_model_rule_versions SET effective_at=$1 WHERE status='ACTIVE'", [
      new Date("2026-01-01T00:00:00Z"),
    ]);
    const creation = new CreateChallengeUseCase(
      new DrizzleChallengeLifecyclePersistence(db.client),
      new DrizzleChallengeRiskBootstrap(),
      new UtcEvaluationTradingDay(),
      clock,
      { generate: randomUUID },
    );
    const commerce = new DrizzleCommercePersistence(db.client);
    const orders = new CreateChallengeOrderUseCase(
      commerce,
      creation,
      new DrizzleActiveChallengeRuleResolver(db.client),
      clock,
      { generate: randomUUID },
    );
    const fulfillment = new FulfillPaidChallengeOrderUseCase(commerce, creation, clock);
    commercePersistence = commerce;
    fulfillmentUseCase = fulfillment;
    discounts = new AffiliateDiscountService(db.client);
    rolling = new RollingBillingService({
      database: db.client,
      clock,
      orders,
      fulfillment,
      eligibility: port,
    });
    const router = new BillingRouter(new LegacyBillingRetirement(db.client, clock), rolling);
    payments = new DrizzlePaymentPersistence(db.client, router);
    provider = new MockPaymentProvider({ clock });
    initiation = new InitiateBillingPayment(router, payments, provider, testPaymentPolicy());
    settlement = new NowPaymentsTestRig({
      persistence: payments,
      provider,
      fulfillment: fulfillment,
      clock: clock,
      billing: router,
    });
    productId = (
      await row<{ id: string }>(
        "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND challenge_type='ONE_STEP' AND account_size=10000 AND status='ACTIVE'",
      )
    ).id;
  }, 120_000);

  afterEach(() => {
    clock.offsetMs = 0;
    clock.fixed = null;
    gate.deny = false;
  });

  afterAll(async () => {
    await db.close();
    await db.destroy();
  });

  // ---------------------------------------------------------------------------------------------
  // Fixtures (through the real services)
  // ---------------------------------------------------------------------------------------------

  const newUser = () => seedUser(db, new Date());
  async function newAffiliate(prefix = "RB"): Promise<SeededAffiliate> {
    serial += 1;
    return seedAffiliate(db, new Date(), `${prefix}${serial}${Date.now() % 100000}`);
  }

  function issued(result: IssueResult): RollingObligationView {
    if (result.outcome !== "ISSUED") throw new Error(`NOT_ISSUED:${JSON.stringify(result)}`);
    return result.obligation;
  }

  const purchase = async (
    userId: string,
    weeks = 1,
    extra: Partial<Parameters<RollingBillingService["issue"]>[0]> = {},
  ) =>
    rolling.issue({
      userId,
      kind: "PURCHASE",
      productId,
      weeks,
      idempotencyKey: randomUUID(),
      ...extra,
    });
  const renewal = async (
    userId: string,
    subscriptionId: string,
    weeks = 1,
    extra: Partial<Parameters<RollingBillingService["issue"]>[0]> = {},
  ) =>
    rolling.issue({
      userId,
      kind: "RENEWAL",
      subscriptionId,
      weeks,
      idempotencyKey: randomUUID(),
      ...extra,
    });

  async function invoiceFor(userId: string, obligationId: string) {
    const created = await initiation.execute({
      userId,
      obligationId,
      idempotencyKey: randomUUID(),
    });
    const payment = await payments.getPaymentByPublicId(created.paymentId);
    return {
      paymentId: payment.id,
      invoice: await provider.getInvoice(payment.providerReference!),
    };
  }
  const complete = (invoice: PaymentInvoice, trigger: "SCHEDULED" | "CALLBACK" = "SCHEDULED") =>
    settlement.apply({
      invoice: { ...invoice, status: "completed", receivedAmount: "0.001" },
      trigger,
    });
  async function pay(userId: string, obligation: RollingObligationView) {
    const due = await invoiceFor(userId, obligation.obligationId);
    await complete(due.invoice);
    return due;
  }
  async function paidPurchase(userId: string, weeks = 1, extra = {}) {
    const obligation = issued(await purchase(userId, weeks, extra));
    const due = await pay(userId, obligation);
    return { obligation, ...due };
  }

  const subscription = (id: string) =>
    row<{
      scope: string;
      plan: string;
      billing_state: string;
      paid_through: string | null;
      activated_at: string | null;
      weekly_fee: string;
      unlock_fee: string | null;
      renewal_anchor: string | null;
      evaluation_challenge_id: string | null;
      price_version_id: string;
    }>(
      `SELECT scope, plan, billing_state, weekly_fee::text, unlock_fee::text, renewal_anchor::text,
              ${TS("paid_through")} AS paid_through, ${TS("activated_at")} AS activated_at,
              evaluation_challenge_id, price_version_id
         FROM weekly_subscriptions WHERE id=$1`,
      [id],
    );
  const periods = async (subscriptionId: string) =>
    (
      await q<{
        id: string;
        kind: string;
        purchased_weeks: number;
        start: string;
        end: string;
        activated: string;
        previous: string | null;
        seconds: string;
        payment_id: string | null;
        grant_id: string | null;
        ledger_transaction_id: string | null;
      }>(
        `SELECT id, kind, purchased_weeks, ${TS("period_start")} AS start, ${TS("period_end")} AS "end",
                ${TS("activated_at")} AS activated, ${TS("previous_paid_through")} AS previous,
                extract(epoch FROM period_end - period_start)::bigint::text AS seconds,
                payment_id, grant_id, ledger_transaction_id
           FROM billing_periods WHERE subscription_id=$1 ORDER BY period_start, id`,
        [subscriptionId],
      )
    ).rows;
  const obligation = (id: string) =>
    row<Record<string, string | number | null>>(
      `SELECT id, state, purpose, purchased_weeks, duration_seconds::text AS duration_seconds,
              unit_price::text AS unit_price, amount::text AS amount, base_amount::text AS base_amount,
              discount_amount::text AS discount_amount, commission_basis::text AS commission_basis,
              discount_source, commission_category, override_state, request_fingerprint, review_reason,
              settlement_identifier, period_start, period_end, deadline, attribution_period_id,
              affiliate_code_id, review_release_audit_event_id
         FROM billing_obligations WHERE id=$1`,
      [id],
    );
  const journal = async (paymentId: string) =>
    (
      await q<{ transaction_type: string; scope: string; direction: string; amount: string }>(
        `SELECT t.transaction_type, e.ledger_scope AS scope, e.direction, e.amount::text AS amount
           FROM ledger_transactions t JOIN ledger_entries e ON e.ledger_transaction_id=t.id
          WHERE t.source_id=$1 ORDER BY t.transaction_type, e.direction`,
        [paymentId],
      )
    ).rows;
  const lifecycleOf = (challengeId: string) =>
    row<{ id: string; state: string; activated: string | null }>(
      `SELECT id, state, ${TS("activated_at")} AS activated FROM account_lifecycles WHERE challenge_id=$1`,
      [challengeId],
    );
  const outboxOf = async (type: string, aggregateId: string) =>
    (
      await q<{ payload: Record<string, unknown> }>(
        "SELECT payload FROM outbox_messages WHERE event_type=$1 AND aggregate_id=$2",
        [type, aggregateId],
      )
    ).rows;

  /** Ages the lifecycle of a challenge (outside the writers, disposable database only). */
  async function plantLifecycleAge(challengeId: string, ageMs: number): Promise<void> {
    await q("ALTER TABLE account_lifecycles DISABLE TRIGGER USER");
    try {
      await q(
        `UPDATE account_lifecycles
            SET activated_at=now() - ($2 || ' milliseconds')::interval,
                inactivity_deadline_at=now() - ($2 || ' milliseconds')::interval + interval '240 hours',
                version=version+1
          WHERE challenge_id=$1`,
        [challengeId, String(ageMs)],
      );
    } finally {
      await q("ALTER TABLE account_lifecycles ENABLE TRIGGER USER");
    }
  }

  async function plantPaidThrough(subscriptionId: string, paidThrough: Date): Promise<void> {
    await q("ALTER TABLE weekly_subscriptions DISABLE TRIGGER USER");
    try {
      await q(
        `UPDATE weekly_subscriptions
            SET paid_through=$2, activated_at=$2::timestamptz - interval '10 days', billing_state='PAID',
                version=version+1
          WHERE id=$1`,
        [subscriptionId, paidThrough],
      );
    } finally {
      await q("ALTER TABLE weekly_subscriptions ENABLE TRIGGER USER");
    }
  }

  /** A FUNDED-scope rolling subscription (Phase 6 creates the real one); paid until `paidThrough`. */
  async function fundedSubscription(
    userId: string,
    plan: "ONE_STEP" | "TWO_STEP",
    paidThrough: Date,
  ): Promise<string> {
    const price = await row<{ id: string; unit_price: string }>(
      "SELECT id, unit_price::text FROM subscription_price_versions WHERE plan=$1 AND account_size=10000 AND status='PUBLISHED'",
      [plan],
    );
    const id = randomUUID();
    await q(
      `INSERT INTO weekly_subscriptions(id,user_id,account_size,weekly_fee,scope,plan,price_version_id,billing_state,created_at,updated_at)
       VALUES($1,$2,10000,$3::numeric,'FUNDED',$4,$5,'PENDING',now(),now())`,
      [id, userId, price.unit_price, plan, price.id],
    );
    await plantPaidThrough(id, paidThrough);
    return id;
  }

  async function rollingCoupon(patch: Partial<RollingCouponWrite> = {}, approved = true) {
    serial += 1;
    const input: RollingCouponWrite = {
      code: `ROLL${serial}X${Date.now() % 1000000}`,
      campaignName: "Rolling integration campaign",
      description: "Isolated test only",
      discountType: "PERCENTAGE",
      discountValue: "25",
      active: true,
      draft: false,
      startsAt: new Date(Date.now() - DAY).toISOString(),
      expiresAt: new Date(Date.now() + 30 * DAY).toISOString(),
      globalUsageLimit: 5,
      budget: null,
      terms: {
        productIds: [productId],
        accountSizes: [],
        allActiveProducts: false,
        purposes: ["SUBSCRIPTION_PURCHASE", "SUBSCRIPTION_RENEWAL"],
        firstPurchaseOnly: false,
        customerIds: [],
      },
      reason: "Rolling coupon integration test",
      ...patch,
    };
    return new CouponService(db.client).writeRolling(input, admin.adminId, approved);
  }

  // ---------------------------------------------------------------------------------------------
  // Issuance
  // ---------------------------------------------------------------------------------------------

  it("RB-ISSUE-1 quotes one allowed week from the published unit price (not the catalog base price) with every rolling column", async () => {
    const userId = await newUser();
    const result = issued(await purchase(userId, 1));
    expect(result).toMatchObject({
      purpose: "SUBSCRIPTION_PURCHASE",
      purchasedWeeks: 1,
      durationSeconds: String(WEEK_SECONDS),
      unitPrice: "14.99000000",
      baseAmount: "14.99000000",
      discountAmount: "0.00000000",
      amount: "14.99000000",
      discountSource: "NONE",
      commissionCategory: "FIRST_PURCHASE",
      state: "DUE",
      currency: "USD",
    });
    const o = await obligation(result.obligationId);
    expect(o).toMatchObject({
      commission_basis: "14.99000000",
      override_state: "NONE",
      period_start: null,
      period_end: null,
      deadline: null,
      attribution_period_id: null,
    });
    expect(String(o["request_fingerprint"])).toMatch(/^[0-9a-f]{64}$/);
    const s = await subscription(result.subscriptionId);
    expect(s).toMatchObject({
      scope: "EVALUATION",
      plan: "ONE_STEP",
      billing_state: "PENDING",
      weekly_fee: "14.99000000",
      unlock_fee: null,
      renewal_anchor: null,
      paid_through: null,
      activated_at: null,
    });
    // The checkout carries the rolling commercial totals (the catalog row's 9.00 is ignored).
    const checkout = await row<{ unit_base_amount: string; total_final_amount: string }>(
      `SELECT c.unit_base_amount::text, c.total_final_amount::text FROM weekly_subscriptions s
         JOIN challenge_checkouts c ON c.id=s.initial_checkout_id WHERE s.id=$1`,
      [result.subscriptionId],
    );
    expect(checkout).toMatchObject({
      unit_base_amount: "14.99000000",
      total_final_amount: "14.99000000",
    });
    // A single week classifies as FIRST_PURCHASE (FD-1).
    expect(issued(await purchase(await newUser(), 1)).commissionCategory).toBe("FIRST_PURCHASE");
  });

  it("RB-ISSUE-2 offers weeks 1 to 4 only, even though the database accepts any positive integer", async () => {
    const userId = await newUser();
    await expect(purchase(userId, 5)).rejects.toMatchObject({ code: "WEEKS_NOT_OFFERED" });
    for (const weeks of [2, 3, 4])
      await expect(purchase(userId, weeks)).rejects.toMatchObject({
        code: "CATEGORY_POLICY_REQUIRED",
      });
    for (const weeks of [1]) {
      const result = issued(await purchase(await newUser(), weeks));
      expect(result.purchasedWeeks).toBe(weeks);
      expect(result.durationSeconds).toBe(String(weeks * WEEK_SECONDS));
    }
  });

  it("RB-ISSUE-3 replays the same key and request untouched and rejects the same key with changed weeks", async () => {
    const userId = await newUser();
    const key = randomUUID();
    const first = issued(await purchase(userId, 1, { idempotencyKey: key }));
    const replay = issued(await purchase(userId, 1, { idempotencyKey: key }));
    expect(replay).toEqual(first);
    await expect(purchase(userId, 3, { idempotencyKey: key })).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
    });
    expect(
      await count("SELECT 1 FROM billing_obligations WHERE idempotency_key=$1", [
        `${userId}:PURCHASE:${key}`,
      ]),
    ).toBe(1);
    expect(await count("SELECT 1 FROM weekly_subscriptions WHERE user_id=$1", [userId])).toBe(1);
    expect(await count("SELECT 1 FROM challenge_checkouts WHERE user_id=$1", [userId])).toBe(1);
  });

  it("RB-ISSUE-4 refuses a stale preview with the server net and writes nothing", async () => {
    const userId = await newUser();
    const stale = await purchase(userId, 1, { expectedNetAmount: "20.00" });
    expect(stale).toEqual({ outcome: "REFUSED", reason: "STALE_PREVIEW", net: "14.99000000" });
    expect(await count("SELECT 1 FROM weekly_subscriptions WHERE user_id=$1", [userId])).toBe(0);
    expect(await count("SELECT 1 FROM challenge_checkouts WHERE user_id=$1", [userId])).toBe(0);
    const ok = issued(await purchase(userId, 1, { expectedNetAmount: "14.99" }));
    expect(ok.amount).toBe("14.99000000");
  });

  it("RB-ISSUE-5 a renewal belongs to its owner, needs an activated rolling subscription and is replay-safe", async () => {
    const owner = await newUser();
    const stranger = await newUser();
    const first = await paidPurchase(owner, 1);
    const subscriptionId = first.obligation.subscriptionId;
    await expect(renewal(stranger, subscriptionId)).rejects.toMatchObject({
      code: "SUBSCRIPTION_NOT_FOUND",
    });
    // An unpaid purchase has no coverage to renew.
    const unpaid = issued(await purchase(owner, 1));
    await expect(renewal(owner, unpaid.subscriptionId)).rejects.toMatchObject({
      code: "SUBSCRIPTION_NOT_ACTIVATED",
    });
    const key = randomUUID();
    const a = issued(await renewal(owner, subscriptionId, 2, { idempotencyKey: key }));
    const b = issued(await renewal(owner, subscriptionId, 2, { idempotencyKey: key }));
    expect(b).toEqual(a);
    expect(a).toMatchObject({
      purpose: "SUBSCRIPTION_RENEWAL",
      commissionCategory: "ORDINARY_RENEWAL",
    });
    await expect(renewal(owner, subscriptionId, 1, { idempotencyKey: key })).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
    });
  });

  // ---------------------------------------------------------------------------------------------
  // V02 / V01: confirmed payment grants, arbitrary-day activation, exact 168 h weeks
  // ---------------------------------------------------------------------------------------------

  it("RB-V02-a grants nothing for created, detected, confirming, mismatch and expired invoices", async () => {
    const userId = await newUser();
    const o = issued(await purchase(userId, 1));
    const due = await invoiceFor(userId, o.obligationId);
    for (const status of ["new", "pending", "pending internal", "mismatch"]) {
      await settlement.apply({
        invoice: { ...due.invoice, status, receivedAmount: status === "new" ? "0" : "0.001" },
        trigger: "SCHEDULED",
      });
      expect(await periods(o.subscriptionId)).toHaveLength(0);
      expect((await subscription(o.subscriptionId)).paid_through).toBeNull();
      expect((await obligation(o.obligationId))["state"]).toBe("DUE");
    }
    expect(await count("SELECT 1 FROM challenges WHERE user_id=$1", [userId])).toBe(0);
    expect(
      await count("SELECT 1 FROM ledger_transactions WHERE source_id=$1", [due.paymentId]),
    ).toBe(0);
    const payment = await row<{ status: string }>("SELECT status FROM payments WHERE id=$1", [
      due.paymentId,
    ]);
    expect(payment.status).toBe("MISMATCH_REVIEW");
  });

  it("RB-V01-a/b RB-V02-b a confirmed payment grants exactly one week from the database instant, and replays do not repeat it", async () => {
    const userId = await newUser();
    const o = issued(await purchase(userId, 1));
    const due = await invoiceFor(userId, o.obligationId);
    await new Promise((resolve) => setTimeout(resolve, 25));
    const before = Date.now();
    await Promise.all([complete(due.invoice), complete(due.invoice)]);
    await settlement.deliver({ ...due.invoice, status: "completed", receivedAmount: "0.001" });
    const after = Date.now();
    const grants = await periods(o.subscriptionId);
    expect(grants).toHaveLength(1);
    const grant = grants[0]!;
    expect(grant).toMatchObject({
      kind: "INITIAL",
      purchased_weeks: 1,
      previous: null,
      seconds: String(WEEK_SECONDS),
    });
    expect(grant.start).toBe(grant.activated);
    // Activation is the settlement database instant: neither the invoice time nor a redirect.
    const activated = Date.parse(grant.activated);
    expect(activated).toBeGreaterThanOrEqual(before - 2000);
    expect(activated).toBeLessThanOrEqual(after + 2000);
    expect(activated).toBeGreaterThan(due.invoice.createdAt!.getTime());
    const s = await subscription(o.subscriptionId);
    expect(s).toMatchObject({
      billing_state: "PAID",
      paid_through: grant.end,
      activated_at: grant.activated,
    });
    expect(await obligation(o.obligationId)).toMatchObject({
      state: "SETTLED",
      settlement_identifier: `MOCK:${due.invoice.id}`,
    });
    // Challenge, trading account and lifecycle exist exactly once; the lifecycle opens at activation.
    expect(await count("SELECT 1 FROM challenges WHERE user_id=$1", [userId])).toBe(1);
    const lifecycle = await lifecycleOf(s.evaluation_challenge_id!);
    expect(lifecycle).toMatchObject({ state: "OPEN", activated: grant.activated });
    // Receipt journal: net USD only.
    expect(await journal(due.paymentId)).toEqual([
      {
        transaction_type: "WEEKLY_BILLING_RECEIPT",
        scope: "SUBSCRIPTION_REVENUE",
        direction: "CREDIT",
        amount: "14.99000000",
      },
      {
        transaction_type: "WEEKLY_BILLING_RECEIPT",
        scope: "PROVIDER_CLEARING",
        direction: "DEBIT",
        amount: "14.99000000",
      },
    ]);
    // One outbox event with the lifecycle envelope; the legacy customer link and commission are not written.
    const events = await outboxOf("SubscriptionActivated", lifecycle.id);
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toMatchObject({
      kind: "INITIAL",
      subscriptionId: o.subscriptionId,
      obligationId: o.obligationId,
      purchasedWeeks: 1,
      periodStart: grant.start,
      periodEnd: grant.end,
      schemaVersion: 1,
    });
    expect(await count("SELECT 1 FROM affiliate_customer_links WHERE user_id=$1", [userId])).toBe(
      0,
    );
    expect(
      await count(
        "SELECT 1 FROM weekly_affiliate_commissions c JOIN payments p ON p.id=c.payment_id WHERE p.user_id=$1",
        [userId],
      ),
    ).toBe(0);
  });

  it("RB-V01-c an advance renewal adds N exact weeks to the unexpired remainder (1 to 4 weeks kept in full)", async () => {
    const userId = await newUser();
    const first = await paidPurchase(userId, 1);
    const subscriptionId = first.obligation.subscriptionId;
    let previousEnd = (await subscription(subscriptionId)).paid_through!;
    for (const weeks of [2, 3, 4, 1]) {
      const renewalObligation = issued(await renewal(userId, subscriptionId, weeks));
      await pay(userId, renewalObligation);
      const grants = await periods(subscriptionId);
      const last = grants[grants.length - 1]!;
      expect(last).toMatchObject({
        kind: "ADVANCE",
        purchased_weeks: weeks,
        seconds: String(weeks * WEEK_SECONDS),
        start: previousEnd,
        previous: previousEnd,
      });
      previousEnd = last.end;
      expect((await subscription(subscriptionId)).paid_through).toBe(previousEnd);
    }
    const lifecycle = await lifecycleOf(
      (await subscription(subscriptionId)).evaluation_challenge_id!,
    );
    expect(await outboxOf("SubscriptionExtended", lifecycle.id)).toHaveLength(4);
    expect(await outboxOf("SubscriptionActivated", lifecycle.id)).toHaveLength(1);
  });

  it("RB-V01-d week arithmetic is exact 604,800 s across the 2026 DST change in both session zones", async () => {
    for (const zone of ["UTC", "America/New_York"]) {
      const result = await db.client.pool.connect();
      try {
        await result.query("BEGIN");
        await result.query(`SET LOCAL TIME ZONE '${zone}'`);
        const out = (
          await result.query<{ a: string; b: string; c: string; d: string }>(
            `SELECT to_char((t1 + make_interval(secs => 604800::double precision)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS a,
                    to_char((t1 + make_interval(secs => 1209600::double precision)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS b,
                    to_char((t2 + make_interval(secs => 604800::double precision)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS c,
                    (extract(epoch FROM (t1 + make_interval(secs => 604800::double precision)) - t1))::bigint::text AS d
               FROM (SELECT '2026-10-28T14:37:00Z'::timestamptz AS t1, '2026-11-06T10:00:00Z'::timestamptz AS t2) x`,
          )
        ).rows[0]!;
        // Activation + 1 week and + 2 weeks across the US DST end (2026-11-01), and a late 2026-11-06 start.
        expect(out).toEqual({
          a: "2026-11-04T14:37:00Z",
          b: "2026-11-11T14:37:00Z",
          c: "2026-11-13T10:00:00Z",
          d: String(WEEK_SECONDS),
        });
      } finally {
        await result.query("ROLLBACK").catch(() => undefined);
        result.release();
      }
    }
    const agedUser = await newUser();
    const aged = await paidPurchase(agedUser, 1);
    await pay(agedUser, issued(await renewal(agedUser, aged.obligation.subscriptionId, 2)));
    const g = (await periods(aged.obligation.subscriptionId))[1]!;
    expect(g.seconds).toBe(String(2 * WEEK_SECONDS));
    expect(Date.parse(g.end) - Date.parse(g.start)).toBe(2 * WEEK_SECONDS * 1000);
  });

  it("RB-V04 a renewal after 3 expired days is a LATE grant at the database instant: no arrears, normal price, the expiry survives", async () => {
    const userId = await newUser();
    const first = await paidPurchase(userId, 1);
    const subscriptionId = first.obligation.subscriptionId;
    await plantPaidThrough(subscriptionId, new Date(Date.now() - 3 * DAY));
    const late = issued(await renewal(userId, subscriptionId, 1));
    expect(late).toMatchObject({
      unitPrice: "14.99000000",
      amount: "14.99000000",
      commissionCategory: "ORDINARY_RENEWAL",
    });
    await pay(userId, late);
    const grants = await periods(subscriptionId);
    const last = grants[grants.length - 1]!;
    expect(last).toMatchObject({ kind: "LATE", purchased_weeks: 1, seconds: String(WEEK_SECONDS) });
    expect(last.start).toBe(last.activated);
    expect(Date.parse(last.start)).toBeGreaterThan(Date.now() - 60_000);
    expect(last.previous).not.toBeNull();
    // No arrears: the interval is exactly the purchased week, starting now.
    expect(Date.parse(last.end) - Date.parse(last.start)).toBe(WEEK_SECONDS * 1000);
    const s = await subscription(subscriptionId);
    expect(s.unlock_fee).toBeNull();
    const lifecycle = await lifecycleOf(s.evaluation_challenge_id!);
    // The expiry hold and liquidation intent were materialized before the grant and survive it.
    const holds = (
      await q<{ reason: string; status: string }>(
        "SELECT reason, status FROM account_lifecycle_holds WHERE lifecycle_id=$1",
        [lifecycle.id],
      )
    ).rows;
    expect(holds).toEqual([{ reason: "SUBSCRIPTION_EXPIRY", status: "ACTIVE" }]);
    expect(
      await count("SELECT 1 FROM account_liquidation_intents WHERE lifecycle_id=$1", [
        lifecycle.id,
      ]),
    ).toBe(1);
    expect(await outboxOf("SubscriptionRenewed", lifecycle.id)).toHaveLength(1);
  });

  it("RB-V22 a Funded-scope renewal uses the origin plan's column, refuses expired reactivation and never gets a free grant", async () => {
    for (const plan of ["ONE_STEP", "TWO_STEP"] as const) {
      const userId = await newUser();
      const active = await fundedSubscription(userId, plan, new Date(Date.now() + 2 * DAY));
      const expected = plan === "ONE_STEP" ? "14.99000000" : "11.99000000";
      const ordinary = issued(await renewal(userId, active, 1));
      expect(ordinary).toMatchObject({
        unitPrice: expected,
        commissionCategory: "ORDINARY_RENEWAL",
      });
      const expiredUser = await newUser();
      const expired = await fundedSubscription(expiredUser, plan, new Date(Date.now() - 2 * DAY));
      await expect(renewal(expiredUser, expired, 1)).rejects.toMatchObject({
        code: "CATEGORY_POLICY_REQUIRED",
      });
      expect(
        await count("SELECT 1 FROM billing_obligations WHERE subscription_id=$1", [expired]),
      ).toBe(0);
    }
    // Settling a Funded renewal (unmapped target) adds to the unexpired remainder.
    const userId = await newUser();
    const funded = await fundedSubscription(userId, "TWO_STEP", new Date(Date.now() + 2 * DAY));
    const before = (await subscription(funded)).paid_through!;
    await pay(userId, issued(await renewal(userId, funded, 2)));
    expect((await periods(funded))[0]).toMatchObject({
      kind: "ADVANCE",
      seconds: String(2 * WEEK_SECONDS),
      start: before,
    });
    // A coupon on a Funded invoice fails closed (no catalog product), leaving nothing behind.
    const coupon = await rollingCoupon({ discountValue: "100" });
    const funder = await newUser();
    const fundedFree = await fundedSubscription(funder, "ONE_STEP", new Date(Date.now() + DAY));
    await expect(
      renewal(funder, fundedFree, 1, { couponCode: coupon.code_display }),
    ).rejects.toThrow("COUPON_PRODUCT_NOT_ELIGIBLE");
    expect(
      await count("SELECT 1 FROM billing_obligations WHERE subscription_id=$1", [fundedFree]),
    ).toBe(0);
  });

  it("RB-V37 (D14) a later published price applies to a new renewal only; the issued obligation and the snapshot are unchanged", async () => {
    const userId = await newUser();
    const first = await paidPurchase(userId, 1);
    const subscriptionId = first.obligation.subscriptionId;
    const pending = issued(await renewal(userId, subscriptionId, 1));
    const prices = new SubscriptionPriceService(db.client);
    const current = (await prices.listEffective()).find(
      (p) => p.plan === "ONE_STEP" && p.accountSize === "10000.00000000",
    )!;
    const v2 = await prices.publish(admin.adminId, {
      plan: "ONE_STEP",
      size: "10000",
      unitPrice: "20.00000000",
      reason: "D14 test",
      expectedVersion: current.version,
    });
    try {
      const fresh = issued(await renewal(userId, subscriptionId, 2));
      expect(fresh).toMatchObject({
        unitPrice: "20.00000000",
        amount: "40.00000000",
        priceVersionId: v2.id,
      });
      expect(await obligation(pending.obligationId)).toMatchObject({
        unit_price: "14.99000000",
        amount: "14.99000000",
      });
      expect((await subscription(subscriptionId)).weekly_fee).toBe("14.99000000");
      // The old obligation still settles at its own price.
      const due = await pay(userId, pending);
      expect(await journal(due.paymentId)).toContainEqual(
        expect.objectContaining({ amount: "14.99000000" }),
      );
    } finally {
      await prices.publish(admin.adminId, {
        plan: "ONE_STEP",
        size: "10000",
        unitPrice: "14.99000000",
        reason: "D14 test restore",
        expectedVersion: v2.version,
      });
    }
  });

  // ---------------------------------------------------------------------------------------------
  // Held receipts (D17 hook), release, terminal targets, invoice validity, corrections
  // ---------------------------------------------------------------------------------------------

  it("RB-V02-c/d a port refusal keeps the money (held receipt, no entitlement); an Admin release starts the full interval at the release instant", async () => {
    const userId = await newUser();
    const o = issued(await purchase(userId, 1));
    const due = await invoiceFor(userId, o.obligationId);
    gate.deny = true;
    await complete(due.invoice);
    expect(await obligation(o.obligationId)).toMatchObject({
      state: "REVIEW",
      review_reason: "D17_TEST_BLOCK",
    });
    expect(
      await row<{ status: string; reason: string }>(
        "SELECT status, manual_review_reason AS reason FROM payments WHERE id=$1",
        [due.paymentId],
      ),
    ).toEqual({
      status: "MANUAL_REVIEW",
      reason: "D17_TEST_BLOCK",
    });
    expect(await journal(due.paymentId)).toEqual([
      {
        transaction_type: "WEEKLY_BILLING_RECEIPT_HELD",
        scope: "SUBSCRIPTION_RECEIVED_UNALLOCATED",
        direction: "CREDIT",
        amount: "14.99000000",
      },
      {
        transaction_type: "WEEKLY_BILLING_RECEIPT_HELD",
        scope: "PROVIDER_CLEARING",
        direction: "DEBIT",
        amount: "14.99000000",
      },
    ]);
    // No entitlement, no commission, no lifecycle, no challenge: D17 time does not start.
    expect(await periods(o.subscriptionId)).toHaveLength(0);
    expect((await subscription(o.subscriptionId)).paid_through).toBeNull();
    expect(await count("SELECT 1 FROM challenges WHERE user_id=$1", [userId])).toBe(0);
    expect(
      await count(
        "SELECT 1 FROM outbox_messages WHERE event_type='WeeklyBillingReviewRequired' AND aggregate_id=$1",
        [o.subscriptionId],
      ),
    ).toBe(1);
    // A repeated observation keeps the review reason and writes nothing more.
    await complete(due.invoice);
    expect((await obligation(o.obligationId))["review_reason"]).toBe("D17_TEST_BLOCK");
    expect(await journal(due.paymentId)).toHaveLength(2);

    // Still ineligible: the release stays held and writes nothing.
    const held = await rolling.releaseHeldReceipt(admin.adminId, o.obligationId, {
      reason: "Still blocked",
      auditEventId: (await audited("billing.release")).auditEventId,
    });
    expect(held).toEqual({ outcome: "STILL_HELD", reason: "D17_TEST_BLOCK" });
    expect((await obligation(o.obligationId))["state"]).toBe("REVIEW");

    gate.deny = false;
    const audit = (await audited("billing.release")).auditEventId;
    const before = Date.now();
    const released = await rolling.releaseHeldReceipt(admin.adminId, o.obligationId, {
      reason: "Eligibility proven by Admin",
      auditEventId: audit,
    });
    expect(released).toMatchObject({ outcome: "GRANTED", kind: "INITIAL", released: true });
    const grant = (await periods(o.subscriptionId))[0]!;
    expect(grant).toMatchObject({
      kind: "INITIAL",
      purchased_weeks: 1,
      seconds: String(WEEK_SECONDS),
    });
    // The full purchased interval starts at the RELEASE instant (not the transfer time).
    expect(Date.parse(grant.start)).toBeGreaterThanOrEqual(before - 2000);
    expect(await obligation(o.obligationId)).toMatchObject({
      state: "SETTLED",
      review_release_audit_event_id: audit,
      settlement_identifier: `MOCK:${due.invoice.id}`,
    });
    expect(
      (await row<{ status: string }>("SELECT status FROM payments WHERE id=$1", [due.paymentId]))
        .status,
    ).toBe("CONFIRMED");
    const types = (await journal(due.paymentId)).map(
      (r) => `${r.transaction_type}:${r.scope}:${r.direction}`,
    );
    expect(types).toContain(
      "WEEKLY_BILLING_RECEIPT_RELEASE:SUBSCRIPTION_RECEIVED_UNALLOCATED:DEBIT",
    );
    expect(types).toContain("WEEKLY_BILLING_RECEIPT_RELEASE:SUBSCRIPTION_REVENUE:CREDIT");
    expect(await count("SELECT 1 FROM challenges WHERE user_id=$1", [userId])).toBe(1);
    // Releasing again is a replay; a settled obligation is not held.
    expect(
      await rolling.releaseHeldReceipt(admin.adminId, o.obligationId, {
        reason: "Replay of release",
        auditEventId: audit,
      }),
    ).toEqual({ outcome: "REPLAYED" });
    await expect(
      rolling.releaseHeldReceipt(admin.adminId, o.obligationId, {
        reason: "Another audit",
        auditEventId: (await audited("billing.release")).auditEventId,
      }),
    ).rejects.toMatchObject({ code: "BILLING_RELEASE_NOT_HELD" });
  });

  it("RB-RELEASE-REFUND a held receipt whose payment the provider later refunded is never released into entitlement", async () => {
    const userId = await newUser();
    const o = issued(await purchase(userId, 1));
    const due = await invoiceFor(userId, o.obligationId);
    gate.deny = true;
    await complete(due.invoice);
    expect(await obligation(o.obligationId)).toMatchObject({
      state: "REVIEW",
      review_reason: "D17_TEST_BLOCK",
    });
    // The provider reports a refund on the held payment: the correction observer takes the review reason.
    await settlement.apply({
      invoice: { ...due.invoice, status: "refunded" },
      trigger: "SCHEDULED",
    });
    expect(
      await row<{ status: string; reason: string; provider: string }>(
        "SELECT status, manual_review_reason AS reason, provider_status AS provider FROM payments WHERE id=$1",
        [due.paymentId],
      ),
    ).toMatchObject({
      status: "MANUAL_REVIEW",
      reason: "BILLING_PROVIDER_CORRECTION_REVIEW_REQUIRED",
    });
    gate.deny = false;
    const journalBefore = await journal(due.paymentId);
    await expect(
      rolling.releaseHeldReceipt(admin.adminId, o.obligationId, {
        reason: "Attempt to release refunded money",
        auditEventId: (await audited("billing.release")).auditEventId,
      }),
    ).rejects.toMatchObject({ code: "BILLING_RELEASE_PAYMENT_REFUNDED" });
    // Nothing moved: still held, no entitlement, no challenge, no new journal, payment untouched.
    expect((await obligation(o.obligationId))["state"]).toBe("REVIEW");
    expect(await periods(o.subscriptionId)).toHaveLength(0);
    expect((await subscription(o.subscriptionId)).paid_through).toBeNull();
    expect(await count("SELECT 1 FROM challenges WHERE user_id=$1", [userId])).toBe(0);
    expect(await journal(due.paymentId)).toEqual(journalBefore);
    expect(
      (await row<{ status: string }>("SELECT status FROM payments WHERE id=$1", [due.paymentId]))
        .status,
    ).toBe("MANUAL_REVIEW");
  });

  it("RB-INVOICE a transfer verified after the invoice validity is held; the coverage state is never consulted", async () => {
    const userId = await newUser();
    const o = issued(await purchase(userId, 1));
    const due = await invoiceFor(userId, o.obligationId);
    clock.offsetMs = 70 * 60_000; // beyond the 60 minute local checkout deadline
    await complete(due.invoice);
    expect(await obligation(o.obligationId)).toMatchObject({
      state: "REVIEW",
      review_reason: "INVOICE_VALIDITY_UNPROVEN",
    });
    expect(await periods(o.subscriptionId)).toHaveLength(0);
    expect((await journal(due.paymentId)).map((r) => r.transaction_type)).toEqual([
      "WEEKLY_BILLING_RECEIPT_HELD",
      "WEEKLY_BILLING_RECEIPT_HELD",
    ]);
    // The binding is immutable once stored, and it never spans a Monday window.
    const bound = await row<{
      issued: string | null;
      until: string | null;
      deadline: string | null;
    }>(
      "SELECT invoice_issued_at::text AS issued, invoice_valid_until::text AS until, deadline::text FROM billing_obligations WHERE id=$1",
      [o.obligationId],
    );
    expect(bound.issued).not.toBeNull();
    expect(bound.until).not.toBeNull();
    expect(bound.deadline).toBeNull();
  });

  it("RB-INVOICE-2 (R1-U2 L3) a provider invoice claiming a later expiry cannot extend the stored invoice validity", async () => {
    const userId = await newUser();
    const o = issued(await purchase(userId, 1));
    const due = await invoiceFor(userId, o.obligationId);
    const stored = () =>
      row<{ until: string | null; payment_expires: string | null }>(
        `SELECT o.invoice_valid_until::text AS until, p.expires_at::text AS payment_expires
           FROM billing_obligations o JOIN payments p ON p.billing_obligation_id=o.id WHERE o.id=$1`,
        [o.obligationId],
      );
    const before = await stored();
    expect(before.until).not.toBeNull();
    clock.offsetMs = 70 * 60_000; // beyond the 60 minute local checkout deadline
    await complete({ ...due.invoice, expiresAt: new Date("2027-01-01T00:00:00.000Z") });
    expect(await stored()).toEqual(before);
    expect(await obligation(o.obligationId)).toMatchObject({
      state: "REVIEW",
      review_reason: "INVOICE_VALIDITY_UNPROVEN",
    });
    expect(await periods(o.subscriptionId)).toHaveLength(0);
  });

  it("RB-TERMINAL a terminal target refuses new money, holds a payment that reaches it and stays held on release", async () => {
    const userId = await newUser();
    const first = await paidPurchase(userId, 1);
    const subscriptionId = first.obligation.subscriptionId;
    const renewalObligation = issued(await renewal(userId, subscriptionId, 1));
    const due = await invoiceFor(userId, renewalObligation.obligationId);
    const before = (await subscription(subscriptionId)).paid_through;
    // The unpaid deadline (previous paid_through + 240 h) has elapsed.
    await plantLifecycleAge(
      (await subscription(subscriptionId)).evaluation_challenge_id!,
      30 * DAY,
    );
    await plantPaidThrough(subscriptionId, new Date(Date.now() - 11 * DAY));
    await complete(due.invoice);
    expect(await obligation(renewalObligation.obligationId)).toMatchObject({
      state: "REVIEW",
      review_reason: "TARGET_TERMINAL",
    });
    expect(before).not.toBeNull();
    const lifecycle = await lifecycleOf(
      (await subscription(subscriptionId)).evaluation_challenge_id!,
    );
    expect(lifecycle.state).toBe("PERMANENTLY_CLOSED");
    expect(await periods(subscriptionId)).toHaveLength(1);
    expect((await journal(due.paymentId)).map((r) => r.transaction_type)).toEqual([
      "WEEKLY_BILLING_RECEIPT_HELD",
      "WEEKLY_BILLING_RECEIPT_HELD",
    ]);
    // New issuance and payment initiation are refused after the terminal marker.
    expect(await renewal(userId, subscriptionId, 1)).toEqual({
      outcome: "REFUSED",
      reason: "ACCOUNT_TERMINAL",
    });
    const release = await rolling.releaseHeldReceipt(
      admin.adminId,
      renewalObligation.obligationId,
      {
        reason: "Try to release a terminal account",
        auditEventId: (await audited("billing.release")).auditEventId,
      },
    );
    expect(release).toEqual({ outcome: "STILL_HELD", reason: "TARGET_TERMINAL" });
    expect(await periods(subscriptionId)).toHaveLength(1);
  });

  it("RB-TERMINAL-2 payment initiation for a terminal target is refused before any payment row exists", async () => {
    const userId = await newUser();
    const first = await paidPurchase(userId, 1);
    const subscriptionId = first.obligation.subscriptionId;
    const pending = issued(await renewal(userId, subscriptionId, 1));
    await plantLifecycleAge(
      (await subscription(subscriptionId)).evaluation_challenge_id!,
      30 * DAY,
    );
    await plantPaidThrough(subscriptionId, new Date(Date.now() - 11 * DAY));
    await expect(
      initiation.execute({
        userId,
        obligationId: pending.obligationId,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "ACCOUNT_TERMINAL" });
    expect(
      await count("SELECT 1 FROM payments WHERE billing_obligation_id=$1", [pending.obligationId]),
    ).toBe(0);
    // The terminal marker is not committed by a thrown refusal; the sweep or the next command writes it.
    expect(
      await initiation
        .execute({ userId, obligationId: pending.obligationId, idempotencyKey: randomUUID() })
        .catch((e: { code?: string }) => e.code),
    ).toBe("ACCOUNT_TERMINAL");
  });

  it("RB-CORRECTION a provider refund marks the payment for review and appends a journal, never shortening entitlement or reversing a commission", async () => {
    const userId = await newUser();
    const paid = await paidPurchase(userId, 1);
    const subscriptionId = paid.obligation.subscriptionId;
    const before = await subscription(subscriptionId);
    await settlement.apply({
      invoice: { ...paid.invoice, status: "refunded" },
      trigger: "SCHEDULED",
    });
    expect(
      await row<{ status: string; reason: string }>(
        "SELECT status, manual_review_reason AS reason FROM payments WHERE id=$1",
        [paid.paymentId],
      ),
    ).toEqual({
      status: "MANUAL_REVIEW",
      reason: "BILLING_PROVIDER_CORRECTION_REVIEW_REQUIRED",
    });
    const types = (await journal(paid.paymentId)).map(
      (r) => `${r.transaction_type}:${r.scope}:${r.direction}`,
    );
    expect(types).toContain("WEEKLY_BILLING_CORRECTION:SUBSCRIPTION_REVENUE:DEBIT");
    expect(types).toContain("WEEKLY_BILLING_CORRECTION:PROVIDER_CLEARING:CREDIT");
    // R1-U2 M3: replaying the same provider reversal writes exactly one correction transaction
    // (two entries) and never a second event, with exact decimal amounts.
    const corrections = () =>
      count(
        "SELECT 1 FROM ledger_transactions WHERE source_id=$1 AND transaction_type='WEEKLY_BILLING_CORRECTION'",
        [paid.paymentId],
      );
    expect(await corrections()).toBe(1);
    const journalBeforeReplay = await journal(paid.paymentId);
    await settlement.apply({
      invoice: { ...paid.invoice, status: "refunded" },
      trigger: "SCHEDULED",
    });
    expect(await corrections()).toBe(1);
    expect(
      await count("SELECT 1 FROM ledger_transactions WHERE idempotency_key=$1", [
        `weekly-correction:${paid.paymentId}`,
      ]),
    ).toBe(1);
    expect(await journal(paid.paymentId)).toEqual(journalBeforeReplay);
    const correctionAmounts = journalBeforeReplay
      .filter((r) => r.transaction_type === "WEEKLY_BILLING_CORRECTION")
      .map((r) => r.amount);
    expect(correctionAmounts).toEqual(["14.99000000", "14.99000000"]);
    expect(await outboxOf("WeeklyBillingCorrectionReviewRequired", subscriptionId)).toHaveLength(1);
    const after = await subscription(subscriptionId);
    expect(after.paid_through).toBe(before.paid_through);
    expect(after.billing_state).toBe("PAID");
    expect(await periods(subscriptionId)).toHaveLength(1);
    expect(await outboxOf("WeeklyBillingCorrectionReviewRequired", subscriptionId)).toHaveLength(1);
    expect((await obligation(paid.obligation.obligationId))["state"]).toBe("SETTLED");
  });

  // ---------------------------------------------------------------------------------------------
  // Affiliate discount, attribution and commission (V40, V44, V45)
  // ---------------------------------------------------------------------------------------------

  it("RB-AFF-1 an attributed purchase binds the affiliate discount, pays 40% of the net and keeps the redemption exactly once", async () => {
    const affiliate = await newAffiliate();
    const global = await discounts.createDraft(
      { adminId: admin.adminId },
      {
        scope: "GLOBAL",
        affiliateCodeId: null,
        fields: {
          discountType: "PERCENTAGE",
          value: "10",
          capKind: "NONE",
          validFrom: new Date("2026-01-01T00:00:00Z"),
          eligiblePlans: ["ONE_STEP"],
          eligibleSizes: ["10000"],
          eligiblePurposes: ["PURCHASE", "RENEWAL", "REACTIVATION"],
        },
        reason: "rolling billing integration",
        expectedLatestVersion: 0,
      },
    );
    await discounts.activate(await audited("discount.activate"), global.id, {
      expectedActiveVersion: null,
    });
    try {
      const buyer = await newUser();
      const obligationView = issued(await purchase(buyer, 1, { affiliateCode: affiliate.code }));
      expect(obligationView).toMatchObject({
        baseAmount: "14.99000000",
        discountAmount: "1.49900000",
        amount: "13.49100000",
        discountSource: "AFFILIATE_GLOBAL",
        commissionCategory: "FIRST_PURCHASE",
      });
      const o = await obligation(obligationView.obligationId);
      expect(o).toMatchObject({
        commission_basis: "13.49100000",
        affiliate_code_id: affiliate.codeId,
      });
      expect(o["attribution_period_id"]).not.toBeNull();
      expect(
        await row<{ state: string; amount: string }>(
          "SELECT state, amount::text FROM affiliate_discount_redemptions WHERE obligation_id=$1",
          [obligationView.obligationId],
        ),
      ).toEqual({ state: "RESERVED", amount: "1.49900000" });

      const due = await invoiceFor(buyer, obligationView.obligationId);
      expect(due.invoice.amount).toBe("13.49100000");
      await complete(due.invoice);
      await complete(due.invoice);
      expect(
        await row<{ state: string; payment_id: string }>(
          "SELECT state, payment_id FROM affiliate_discount_redemptions WHERE obligation_id=$1",
          [obligationView.obligationId],
        ),
      ).toEqual({ state: "COMMITTED", payment_id: due.paymentId });
      const events = (
        await q<{
          category: string;
          basis: string;
          effective_rate: string;
          commission_amount: string;
          counted_weeks: number;
        }>(
          "SELECT category, basis::text, effective_rate::text, commission_amount::text, counted_weeks FROM affiliate_commission_events WHERE payment_id=$1",
          [due.paymentId],
        )
      ).rows;
      // V40/V45: protected 40% of the net after the discount, rounded half-up to 8 dp, written once.
      expect(events).toEqual([
        {
          category: "FIRST_PURCHASE",
          basis: "13.49100000",
          effective_rate: "40.00000000",
          commission_amount: "5.39640000",
          counted_weeks: 0,
        },
      ]);
      const types = (await journal(due.paymentId)).map(
        (r) => `${r.transaction_type}:${r.scope}:${r.direction}:${r.amount}`,
      );
      expect(types).toContain(
        "AFFILIATE_COMMISSION_RECOGNITION:AFFILIATE_COMMISSION_EXPENSE:DEBIT:5.39640000",
      );
      expect(types).toContain(
        "AFFILIATE_COMMISSION_RECOGNITION:AFFILIATE_PAYABLE:CREDIT:5.39640000",
      );
      expect(
        await row<{ commission_recognized: string; lifetime_renewals: string }>(
          "SELECT commission_recognized::text, lifetime_renewals::text FROM affiliate_renewal_progress WHERE affiliate_id=$1",
          [affiliate.affiliateId],
        ),
      ).toEqual({ commission_recognized: "5.39640000", lifetime_renewals: "0" });

      // A renewal keeps the stored attribution: default 5% tier on the discounted net, counting its weeks.
      const renewalView = issued(await renewal(buyer, obligationView.subscriptionId, 2));
      expect(renewalView).toMatchObject({
        amount: "26.98200000",
        commissionCategory: "ORDINARY_RENEWAL",
        discountSource: "AFFILIATE_GLOBAL",
      });
      const renewalDue = await pay(buyer, renewalView);
      const renewalEvent = await row<{
        effective_rate: string;
        commission_amount: string;
        counted_weeks: number;
        count_after: string;
      }>(
        "SELECT effective_rate::text, commission_amount::text, counted_weeks, count_after::text FROM affiliate_commission_events WHERE payment_id=$1",
        [renewalDue.paymentId],
      );
      expect(renewalEvent).toEqual({
        effective_rate: "5.00000000",
        commission_amount: "1.34910000",
        counted_weeks: 2,
        count_after: "2",
      });
    } finally {
      await discounts.disable(await audited("discount.disable"), global.id);
    }
  });

  it("RB-AFF-2 an attributed multiweek first purchase is refused while the category policy is unset (G2); unattributed remains blocked (FD-3)", async () => {
    const affiliate = await newAffiliate();
    const buyer = await newUser();
    await expect(purchase(buyer, 3, { affiliateCode: affiliate.code })).rejects.toMatchObject({
      code: "CATEGORY_POLICY_REQUIRED",
    });
    expect(await count("SELECT 1 FROM weekly_subscriptions WHERE user_id=$1", [buyer])).toBe(0);
    expect(await count("SELECT 1 FROM challenge_checkouts WHERE user_id=$1", [buyer])).toBe(0);
    expect(
      await count("SELECT 1 FROM affiliate_attribution_periods WHERE buyer_user_id=$1", [buyer]),
    ).toBe(0);
    await expect(purchase(buyer, 3)).rejects.toMatchObject({ code: "CATEGORY_POLICY_REQUIRED" });
  });

  it("RB-AFF-3 a self referral and an unknown code are refused", async () => {
    const affiliate = await newAffiliate();
    await expect(
      purchase(affiliate.userId, 1, { affiliateCode: affiliate.code }),
    ).rejects.toMatchObject({ code: "AFFILIATE_SELF_REFERRAL" });
    await expect(
      purchase(await newUser(), 1, { affiliateCode: "NOSUCHCODE9" }),
    ).rejects.toMatchObject({ code: "AFFILIATE_CODE_INVALID" });
  });

  it.each([1, 2])(
    "S6 legacy generic purchase provenance blocks another first purchase (snapshot count %i)",
    async (countSnapshot) => {
      const buyer = await newUser();
      const affiliate = await newAffiliate("S6GEN");
      const old = await paidPurchase(buyer);
      const source = await row<{ order_id: string; challenge_id: string }>(
        "SELECT o.id AS order_id,s.evaluation_challenge_id AS challenge_id FROM weekly_subscriptions s JOIN challenge_orders o ON o.checkout_id=s.initial_checkout_id WHERE s.id=$1",
        [old.obligation.subscriptionId],
      );
      const attributionId = randomUUID();
      await q(
        "INSERT INTO affiliate_attributions(id,affiliate_id,affiliate_code_id,challenge_order_id,buyer_user_id,code_used,attributed_at) VALUES($1,$2,$3,$4,$5,$6,now())",
        [
          attributionId,
          affiliate.affiliateId,
          affiliate.codeId,
          source.order_id,
          buyer,
          affiliate.code,
        ],
      );
      const rate = countSnapshot === 1 ? "40" : "10";
      await q(
        `INSERT INTO affiliate_commissions(id,affiliate_id,challenge_order_id,attribution_id,source_payment_id,source_challenge_id,qualifying_purchase_count_snapshot,tier_rate,applied_rate,commission_basis,commission_amount,currency,recognized_at,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8::numeric,$8::numeric,14.99,round(14.99*$8::numeric/100,8),'USD',now(),now())`,
        [
          randomUUID(),
          affiliate.affiliateId,
          source.order_id,
          attributionId,
          old.paymentId,
          source.challenge_id,
          countSnapshot,
          rate,
        ],
      );
      expect(
        (
          await q<{ eligibility: string }>(
            "SELECT eligibility FROM public.affiliate_first_purchase_evidence($1,$2,NULL)",
            [buyer, affiliate.affiliateId],
          )
        ).rows.map((r) => r.eligibility),
      ).toEqual([countSnapshot === 1 ? "CONSUMED" : "UNPROVEN"]);
      const historyBefore = await row<{ hash: string }>(
        "SELECT md5(row_to_json(c)::text) AS hash FROM affiliate_commissions c WHERE attribution_id=$1",
        [attributionId],
      );
      await expect(purchase(buyer, 1, { affiliateCode: affiliate.code })).rejects.toMatchObject({
        code: "CATEGORY_POLICY_REQUIRED",
      });
      expect(
        await row<{ hash: string }>(
          "SELECT md5(row_to_json(c)::text) AS hash FROM affiliate_commissions c WHERE attribution_id=$1",
          [attributionId],
        ),
      ).toEqual(historyBefore);
      expect(await count("SELECT 1 FROM weekly_subscriptions WHERE user_id=$1", [buyer])).toBe(1);
    },
  );

  it("S6 FD-2 holds a Funded renewal paid after coverage expires and Admin release cannot bypass it", async () => {
    const buyer = await newUser();
    const subscriptionId = await fundedSubscription(
      buyer,
      "ONE_STEP",
      new Date(Date.now() + 2 * DAY),
    );
    const issuedWhileActive = issued(await renewal(buyer, subscriptionId));
    const due = await invoiceFor(buyer, issuedWhileActive.obligationId);
    await plantPaidThrough(subscriptionId, new Date(Date.now() - DAY));
    await complete(due.invoice);
    expect(await obligation(issuedWhileActive.obligationId)).toMatchObject({
      state: "REVIEW",
      review_reason: "FUNDED_REACTIVATION_POLICY_REQUIRED",
    });
    expect(await periods(subscriptionId)).toHaveLength(0);
    expect(await journal(due.paymentId)).toHaveLength(2);
    expect(
      await rolling.releaseHeldReceipt(admin.adminId, issuedWhileActive.obligationId, {
        reason: "Definition remains blocked",
        auditEventId: (await audited("billing.release")).auditEventId,
      }),
    ).toEqual({ outcome: "STILL_HELD", reason: "FUNDED_REACTIVATION_POLICY_REQUIRED" });
  });

  it("S6 FD-1 holds a second preissued receipt with immutable snapshots, refuses new sales, and cannot release it", async () => {
    const buyer = await newUser();
    const affiliate = await newAffiliate("S6");
    const first = issued(await purchase(buyer, 1, { affiliateCode: affiliate.code }));
    const key = randomUUID();
    const second = issued(await purchase(buyer, 1, { idempotencyKey: key }));
    const invoice1 = await invoiceFor(buyer, first.obligationId);
    const invoice2 = await invoiceFor(buyer, second.obligationId);
    const snapshot = () =>
      row<{ snapshot: string }>(
        "SELECT md5(jsonb_build_array(unit_price,price_version_id,purchased_weeks,commission_category,commission_basis,attribution_period_id,affiliate_code_id,invoice_issued_at,invoice_valid_until,request_fingerprint)::text) AS snapshot FROM billing_obligations WHERE id=$1",
        [second.obligationId],
      );
    const before = await snapshot();
    await complete(invoice1.invoice);
    await expect(purchase(buyer)).rejects.toMatchObject({ code: "CATEGORY_POLICY_REQUIRED" });
    const replay = issued(await purchase(buyer, 1, { idempotencyKey: key }));
    expect(replay.obligationId).toBe(second.obligationId);
    expect(replay.policyBlockedReason).toBe("FIRST_PURCHASE_RELATIONSHIP_CONSUMED");
    await expect(invoiceFor(buyer, second.obligationId)).rejects.toMatchObject({
      code: "CATEGORY_POLICY_REQUIRED",
    });
    await complete(invoice2.invoice);
    await complete(invoice2.invoice);
    expect(await snapshot()).toEqual(before);
    expect(await obligation(second.obligationId)).toMatchObject({
      state: "REVIEW",
      review_reason: "FIRST_PURCHASE_RELATIONSHIP_CONSUMED",
    });
    expect(await periods(second.subscriptionId)).toHaveLength(0);
    expect((await subscription(second.subscriptionId)).paid_through).toBeNull();
    expect(
      await count("SELECT 1 FROM affiliate_commission_events WHERE payment_id=$1", [
        invoice2.paymentId,
      ]),
    ).toBe(0);
    expect(await journal(invoice2.paymentId)).toEqual([
      {
        transaction_type: "WEEKLY_BILLING_RECEIPT_HELD",
        scope: "SUBSCRIPTION_RECEIVED_UNALLOCATED",
        direction: "CREDIT",
        amount: "14.99000000",
      },
      {
        transaction_type: "WEEKLY_BILLING_RECEIPT_HELD",
        scope: "PROVIDER_CLEARING",
        direction: "DEBIT",
        amount: "14.99000000",
      },
    ]);
    expect(
      await rolling.releaseHeldReceipt(admin.adminId, second.obligationId, {
        reason: "Policy remains blocked",
        auditEventId: (await audited("billing.release")).auditEventId,
      }),
    ).toEqual({ outcome: "STILL_HELD", reason: "FIRST_PURCHASE_RELATIONSHIP_CONSUMED" });
    expect(await journal(invoice2.paymentId)).toHaveLength(2);
  });

  // ---------------------------------------------------------------------------------------------
  // Rolling coupons (no Monday window), including the writer's coupon-grant branch
  // ---------------------------------------------------------------------------------------------

  it("RB-COUPON-1 a paid rolling coupon reserves, prices on the whole N-week gross, redeems once and never combines with an explicit affiliate code", async () => {
    const coupon = await rollingCoupon({ discountValue: "25" });
    const affiliate = await newAffiliate();
    const buyer = await newUser();
    await expect(
      purchase(buyer, 2, { couponCode: coupon.code_display, affiliateCode: affiliate.code }),
    ).rejects.toMatchObject({ code: "COUPON_AFFILIATE_MUTUALLY_EXCLUSIVE" });

    const view = issued(await purchase(buyer, 1, { couponCode: coupon.code_display }));
    expect(view).toMatchObject({
      baseAmount: "14.99000000",
      discountAmount: "3.74750000",
      amount: "11.24250000",
      discountSource: "COUPON",
    });
    expect(await obligation(view.obligationId)).toMatchObject({
      commission_basis: "11.24250000",
      state: "DUE",
    });
    expect(
      (
        await row<{ state: string }>(
          "SELECT state FROM coupon_reservations WHERE obligation_id=$1",
          [view.obligationId],
        )
      ).state,
    ).toBe("HELD");
    expect(
      Number(
        (
          await row<{ n: string }>("SELECT usage_count::text n FROM coupons WHERE id=$1", [
            coupon.id,
          ])
        ).n,
      ),
    ).toBe(0);
    // The checkout carries the coupon totals.
    expect(
      await row<{ t: string; c: string }>(
        `SELECT c.total_final_amount::text t, c.code_application_type c FROM weekly_subscriptions s
           JOIN challenge_checkouts c ON c.id=s.initial_checkout_id WHERE s.id=$1`,
        [view.subscriptionId],
      ),
    ).toEqual({ t: "11.24250000", c: "COUPON" });

    const due = await invoiceFor(buyer, view.obligationId);
    expect(due.invoice.amount).toBe("11.24250000");
    await complete(due.invoice);
    expect(
      (
        await row<{ state: string }>(
          "SELECT state FROM coupon_reservations WHERE obligation_id=$1",
          [view.obligationId],
        )
      ).state,
    ).toBe("REDEEMED");
    expect(
      Number(
        (
          await row<{ n: string }>("SELECT usage_count::text n FROM coupons WHERE id=$1", [
            coupon.id,
          ])
        ).n,
      ),
    ).toBe(1);
    expect((await journal(due.paymentId))[0]).toMatchObject({ amount: "11.24250000" });
    // One use per customer: the same customer cannot use it again.
    await expect(purchase(buyer, 1, { couponCode: coupon.code_display })).rejects.toMatchObject({
      message: "COUPON_CUSTOMER_LIMIT",
    });
  });

  it("RB-COUPON-2 a coupon with only a stored attribution applies alone; attribution and commission continue on the net", async () => {
    const affiliate = await newAffiliate();
    const coupon = await rollingCoupon({ discountValue: "20" });
    const buyer = await newUser();
    // Record the code first (a code entry); the coupon purchase then carries no explicit code.
    await rolling.recordAttribution(buyer, affiliate.code);
    const view = issued(await purchase(buyer, 1, { couponCode: coupon.code_display }));
    expect(view).toMatchObject({
      discountSource: "COUPON",
      amount: "11.99200000",
      baseAmount: "14.99000000",
    });
    const o = await obligation(view.obligationId);
    expect(o["attribution_period_id"]).not.toBeNull();
    expect(o["affiliate_code_id"]).toBe(affiliate.codeId);
    const due = await invoiceFor(buyer, view.obligationId);
    await complete(due.invoice);
    expect(
      await row<{ basis: string; commission_amount: string }>(
        "SELECT basis::text, commission_amount::text FROM affiliate_commission_events WHERE payment_id=$1",
        [due.paymentId],
      ),
    ).toEqual({ basis: "11.99200000", commission_amount: "4.79680000" });
  });

  it("RB-COUPON-3 an approved free grant for an evaluation purchase provisions the account, grants a week and moves no money", async () => {
    const coupon = await rollingCoupon({ discountValue: "100", globalUsageLimit: 3 });
    const buyer = await newUser();
    const view = issued(await purchase(buyer, 1, { couponCode: coupon.code_display }));
    expect(view).toMatchObject({
      amount: "0.00000000",
      state: "PROMOTED",
      discountSource: "COUPON",
      discountAmount: "14.99000000",
    });
    const s = await subscription(view.subscriptionId);
    expect(s.evaluation_challenge_id).not.toBeNull();
    const grants = await periods(view.subscriptionId);
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({
      kind: "INITIAL",
      payment_id: null,
      ledger_transaction_id: null,
      seconds: String(WEEK_SECONDS),
    });
    expect(grants[0]!.grant_id).not.toBeNull();
    expect(
      await count("SELECT 1 FROM payments WHERE billing_obligation_id=$1", [view.obligationId]),
    ).toBe(0);
    expect(
      await count("SELECT 1 FROM ledger_transactions WHERE source_id=$1", [grants[0]!.grant_id]),
    ).toBe(0);
    expect((await lifecycleOf(s.evaluation_challenge_id!)).state).toBe("OPEN");
    expect(
      (
        await row<{ state: string }>(
          "SELECT state FROM coupon_reservations WHERE obligation_id=$1",
          [view.obligationId],
        )
      ).state,
    ).toBe("REDEEMED");
    expect(
      await count("SELECT 1 FROM coupon_grants WHERE obligation_id=$1", [view.obligationId]),
    ).toBe(1);
    // A renewal grant by a free coupon ADVANCEs the same subscription through the writer's grant branch.
    const second = await rollingCoupon({ discountValue: "100", globalUsageLimit: 3 });
    const renewalView = issued(
      await renewal(buyer, view.subscriptionId, 2, { couponCode: second.code_display }),
    );
    expect(renewalView).toMatchObject({ amount: "0.00000000", state: "PROMOTED" });
    const after = await periods(view.subscriptionId);
    expect(after).toHaveLength(2);
    expect(after[1]).toMatchObject({
      kind: "ADVANCE",
      seconds: String(2 * WEEK_SECONDS),
      start: after[0]!.end,
      payment_id: null,
    });
  });

  it("RB-COUPON-4 a rolling campaign works on any weekday only inside its window and a calendar campaign is unusable", async () => {
    const future = await rollingCoupon({
      startsAt: new Date(Date.now() + DAY).toISOString(),
      expiresAt: new Date(Date.now() + 8 * DAY).toISOString(),
    });
    await expect(purchase(await newUser(), 1, { couponCode: future.code_display })).rejects.toThrow(
      "COUPON_SCHEDULED",
    );
    const open = await rollingCoupon();
    expect(await count("SELECT 1 FROM coupon_reservations WHERE coupon_id=$1", [open.id])).toBe(0);
    // A pre-cutover calendar campaign (Monday period, planted through the history seam) is unusable
    // by a rolling invoice even inside its own window: refused before any reservation exists.
    const calendarId = randomUUID();
    const calendarCode = `CAL${Date.now() % 100000000}`;
    const period = new Date(Date.now() + 14 * DAY);
    period.setUTCDate(period.getUTCDate() - ((period.getUTCDay() + 6) % 7));
    period.setUTCHours(0, 0, 0, 0);
    const windowStart = new Date(period.getTime() - 40 * HOUR);
    const windowEnd = new Date(period.getTime() - HOUR);
    await withLegacyHistoryFixture(db, (tx) =>
      tx.query(
        `INSERT INTO coupons(id,code_normalized,code_display,discount_type,discount_value,active,starts_at,expires_at,
                             global_usage_limit,created_by_admin_id,updated_by_admin_id,created_at,updated_at,campaign_name,
                             description,draft,terms,weekly_period_start,reuse_policy)
         VALUES($1,$2,$2,'PERCENTAGE','25',true,$5,$6,5,$3,$3,now(),now(),'Calendar history','history',false,
                $4::jsonb,$7,'ONE_TIME_PER_USER')`,
        [
          calendarId,
          calendarCode,
          admin.adminId,
          JSON.stringify({
            productIds: [productId],
            accountSizes: [],
            allActiveProducts: false,
            purposes: ["SUBSCRIPTION_PURCHASE", "SUBSCRIPTION_RENEWAL"],
            firstPurchaseOnly: false,
            customerIds: [],
          }),
          windowStart,
          windowEnd,
          period,
        ],
      ),
    );
    await expect(
      withTransaction(db.client.pool, (tx) =>
        new CouponService(db.client).eligible(tx, {
          userId: randomUUID(),
          productId,
          purpose: "SUBSCRIPTION_PURCHASE",
          couponCode: calendarCode,
          baseAmount: "14.99000000",
          at: new Date(period.getTime() - 24 * HOUR),
        }),
      ),
    ).rejects.toThrow("COUPON_PERIOD_NOT_ELIGIBLE");
    expect(await count("SELECT 1 FROM coupon_reservations WHERE coupon_id=$1", [calendarId])).toBe(
      0,
    );
    // Funded unlock is never a rolling purpose.
    await expect(
      rollingCoupon({
        terms: {
          productIds: [productId],
          accountSizes: [],
          allActiveProducts: false,
          purposes: ["FUNDED_UNLOCK"] as never,
          firstPurchaseOnly: false,
          customerIds: [],
        },
      }),
    ).rejects.toThrow();
  });

  it("RB-COUPON-5 an unpaid rolling reservation is released after the hold window and its invoice can no longer be paid", async () => {
    const coupon = await rollingCoupon({ globalUsageLimit: 1 });
    const buyer = await newUser();
    const view = issued(await purchase(buyer, 1, { couponCode: coupon.code_display }));
    const service = new CouponService(db.client, { unpaidHoldSeconds: 3600 });
    await service.recover(new Date(Date.now() + 1800_000));
    expect(
      (
        await row<{ state: string }>(
          "SELECT state FROM coupon_reservations WHERE obligation_id=$1",
          [view.obligationId],
        )
      ).state,
    ).toBe("HELD");
    await service.recover(new Date(Date.now() + 3700_000));
    expect(
      (
        await row<{ state: string }>(
          "SELECT state FROM coupon_reservations WHERE obligation_id=$1",
          [view.obligationId],
        )
      ).state,
    ).toBe("RELEASED");
    await expect(
      initiation.execute({
        userId: buyer,
        obligationId: view.obligationId,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "COUPON_RESERVATION_RELEASED" });
    // The released capacity is available again.
    expect(
      issued(await purchase(await newUser(), 1, { couponCode: coupon.code_display }))
        .discountSource,
    ).toBe("COUPON");
  });

  // ---------------------------------------------------------------------------------------------
  // Phase 10: financial invariants of the retired calendar suite, re-proved on the rolling model
  // ---------------------------------------------------------------------------------------------

  it("RB-COUPON-6 capacity and budget hold under a race, one use per customer, scope and code collisions are refused", async () => {
    // Capacity 1: two simultaneous buyers, whatever the interleaving, exactly one reservation wins.
    const single = await rollingCoupon({ globalUsageLimit: 1 });
    const racers = [await newUser(), await newUser()];
    const outcomes = await Promise.allSettled(
      racers.map((userId) => purchase(userId, 1, { couponCode: single.code_display })),
    );
    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    const lost = outcomes.find((o) => o.status === "rejected") as PromiseRejectedResult;
    expect((lost.reason as Error).message).toBe("COUPON_EXHAUSTED");
    expect(
      await count("SELECT 1 FROM coupon_reservations WHERE coupon_id=$1 AND state<>'RELEASED'", [
        single.id,
      ]),
    ).toBe(1);

    // Budget: a fixed 6.00 discount against a 10.00 budget admits one use only (exact decimals).
    const budgeted = await rollingCoupon({
      discountType: "FIXED",
      discountValue: "6",
      budget: "10",
      globalUsageLimit: 5,
    });
    issued(await purchase(await newUser(), 1, { couponCode: budgeted.code_display }));
    await expect(
      purchase(await newUser(), 1, { couponCode: budgeted.code_display }),
    ).rejects.toThrow("COUPON_BUDGET_EXHAUSTED");

    // Customer scope and first-purchase scope.
    const target = await newUser();
    const scoped = await rollingCoupon({
      terms: {
        productIds: [productId],
        accountSizes: [],
        allActiveProducts: false,
        purposes: ["SUBSCRIPTION_PURCHASE"],
        firstPurchaseOnly: false,
        customerIds: [target],
      },
    });
    await expect(purchase(await newUser(), 1, { couponCode: scoped.code_display })).rejects.toThrow(
      "COUPON_CUSTOMER_NOT_ELIGIBLE",
    );
    issued(await purchase(target, 1, { couponCode: scoped.code_display }));
    const firstOnly = await rollingCoupon({
      terms: {
        productIds: [productId],
        accountSizes: [],
        allActiveProducts: false,
        purposes: ["SUBSCRIPTION_PURCHASE"],
        firstPurchaseOnly: true,
        customerIds: [],
      },
    });
    const returning = await newUser();
    await paidPurchase(returning, 1);
    await expect(purchase(returning, 1, { couponCode: firstOnly.code_display })).rejects.toThrow(
      "COUPON_FIRST_PURCHASE_ONLY",
    );

    // A changed campaign version is refused (COUPON_CHANGED); an unknown code is not found.
    const versioned = await rollingCoupon();
    await expect(
      purchase(await newUser(), 1, {
        couponCode: versioned.code_display,
        couponVersion: String(Number(versioned.version) + 1),
      }),
    ).rejects.toThrow("COUPON_CHANGED");
    await expect(purchase(await newUser(), 1, { couponCode: "NO-SUCH-CODE" })).rejects.toThrow(
      "COUPON_NOT_FOUND",
    );

    // Code collisions are case-insensitive; an elapsed window cannot be created.
    await expect(rollingCoupon({ code: single.code_display.toLowerCase() })).rejects.toThrow(
      "COUPON_CODE_EXISTS",
    );
    await expect(
      rollingCoupon({
        startsAt: new Date(Date.now() - 3 * DAY).toISOString(),
        expiresAt: new Date(Date.now() - DAY).toISOString(),
      }),
    ).rejects.toThrow("COUPON_WINDOW_ELAPSED");
  });

  it("RB-COUPON-7 an issued discounted invoice is honored after the campaign is deactivated", async () => {
    const coupon = await rollingCoupon({ discountValue: "25" });
    const buyer = await newUser();
    const view = issued(await purchase(buyer, 1, { couponCode: coupon.code_display }));
    const due = await invoiceFor(buyer, view.obligationId);
    await q("UPDATE coupons SET active=false, version=version+1 WHERE id=$1", [coupon.id]);
    await complete(due.invoice);
    expect((await obligation(view.obligationId))["state"]).toBe("SETTLED");
    expect(
      (
        await row<{ state: string }>(
          "SELECT state FROM coupon_reservations WHERE obligation_id=$1",
          [view.obligationId],
        )
      ).state,
    ).toBe("REDEEMED");
    expect((await journal(due.paymentId))[0]).toMatchObject({ amount: "11.24250000" });
    // The deactivated campaign admits no further reservation.
    await expect(purchase(await newUser(), 1, { couponCode: coupon.code_display })).rejects.toThrow(
      "COUPON_INACTIVE",
    );
  });

  it("RB-COUPON-8 a proven failed create releases the reservation, an ambiguous create never does", async () => {
    const service = new CouponService(db.client);
    const ambiguous = await rollingCoupon({ discountValue: "25", globalUsageLimit: 1 });
    const first = issued(
      await purchase(await newUser(), 1, { couponCode: ambiguous.code_display }),
    );
    const owner = (
      await row<{ user_id: string }>("SELECT s.user_id FROM weekly_subscriptions s WHERE s.id=$1", [
        first.subscriptionId,
      ])
    ).user_id;
    const reserved = await rolling.reservePayment({
      userId: owner,
      obligationId: first.obligationId,
      idempotencyKey: randomUUID(),
    });
    await payments.markCreateUnknown(reserved.id, "SYNTHETIC_AMBIGUOUS_CREATE", clock.now());
    await service.recover(clock.now());
    await expect(
      purchase(await newUser(), 1, { couponCode: ambiguous.code_display }),
    ).rejects.toThrow("COUPON_EXHAUSTED");

    const proven = await rollingCoupon({ discountValue: "25", globalUsageLimit: 1 });
    const second = issued(await purchase(await newUser(), 1, { couponCode: proven.code_display }));
    const secondOwner = (
      await row<{ user_id: string }>("SELECT s.user_id FROM weekly_subscriptions s WHERE s.id=$1", [
        second.subscriptionId,
      ])
    ).user_id;
    const created = await rolling.reservePayment({
      userId: secondOwner,
      obligationId: second.obligationId,
      idempotencyKey: randomUUID(),
    });
    await payments.markCreateFailed(created.id, "SYNTHETIC_NONAMBIGUOUS_FAILURE", clock.now());
    await service.recover(clock.now());
    expect(
      issued(await purchase(await newUser(), 1, { couponCode: proven.code_display }))
        .discountSource,
    ).toBe("COUPON");
  });

  it("RB-COUPON-9 an expired invoice releases its reservation only after provider validity, and late money is held for review", async () => {
    const service = new CouponService(db.client);
    const coupon = await rollingCoupon({ discountValue: "25", globalUsageLimit: 1 });
    const buyer = await newUser();
    const view = issued(await purchase(buyer, 1, { couponCode: coupon.code_display }));
    const due = await invoiceFor(buyer, view.obligationId);
    await settlement.apply({
      invoice: { ...due.invoice, status: "expired" },
      trigger: "SCHEDULED",
    });
    const state = async () =>
      (
        await row<{ state: string }>(
          "SELECT state FROM coupon_reservations WHERE obligation_id=$1",
          [view.obligationId],
        )
      ).state;
    // Inside the invoice's provider validity the capacity stays held.
    await service.recover(clock.now());
    expect(await state()).toBe("HELD");
    await service.recover(new Date(due.invoice.expiresAt!.getTime() + 1000));
    expect(await state()).toBe("RELEASED");
    expect(
      issued(await purchase(await newUser(), 1, { couponCode: coupon.code_display }))
        .discountSource,
    ).toBe("COUPON");
    // Money that arrives after the provider validity (the reservation is already released) is held
    // for review and redeems nothing.
    clock.offsetMs = due.invoice.expiresAt!.getTime() - Date.now() + 2000;
    await complete(due.invoice);
    expect((await obligation(view.obligationId))["state"]).toBe("REVIEW");
    expect(
      Number(
        (
          await row<{ n: string }>("SELECT usage_count::text n FROM coupons WHERE id=$1", [
            coupon.id,
          ])
        ).n,
      ),
    ).toBe(0);
  });

  it("RB-COUPON-10 a free grant whose account creation fails rolls back every row it wrote", async () => {
    const coupon = await rollingCoupon({ discountValue: "100", globalUsageLimit: 1 });
    const failingCreation = new CreateChallengeUseCase(
      new DrizzleChallengeLifecyclePersistence(db.client),
      {
        bootstrap: () => Promise.reject(new Error("Synthetic grant bootstrap failure")),
      },
      new UtcEvaluationTradingDay(),
      clock,
      { generate: randomUUID },
    );
    const failing = new RollingBillingService({
      database: db.client,
      clock,
      orders: new CreateChallengeOrderUseCase(
        commercePersistence,
        failingCreation,
        new DrizzleActiveChallengeRuleResolver(db.client),
        clock,
        { generate: randomUUID },
      ),
      fulfillment: fulfillmentUseCase,
      eligibility: port,
    });
    const buyer = await newUser();
    await expect(
      failing.issue({
        userId: buyer,
        kind: "PURCHASE",
        productId,
        weeks: 1,
        idempotencyKey: randomUUID(),
        couponCode: coupon.code_display,
      }),
    ).rejects.toThrow("Synthetic grant bootstrap failure");
    expect(await count("SELECT 1 FROM weekly_subscriptions WHERE user_id=$1", [buyer])).toBe(0);
    expect(await count("SELECT 1 FROM coupon_reservations WHERE coupon_id=$1", [coupon.id])).toBe(
      0,
    );
    expect(await count("SELECT 1 FROM trading_accounts WHERE user_id=$1", [buyer])).toBe(0);
    expect(await count("SELECT 1 FROM coupon_grants WHERE user_id=$1", [buyer])).toBe(0);
    expect(
      (await row<{ n: string }>("SELECT usage_count::text n FROM coupons WHERE id=$1", [coupon.id]))
        .n,
    ).toBe("0");
    // The coupon capacity is intact: a healthy service can still grant it.
    expect(
      issued(await purchase(await newUser(), 1, { couponCode: coupon.code_display })).state,
    ).toBe("PROMOTED");
  });

  it("RB-COUPON-11 (R1-U2 M1) renewalStages restricts a renewal coupon to the stage of the subscription, never a purchase", async () => {
    const terms = (renewalStages: ("EVALUATION" | "FUNDED")[]) => ({
      productIds: [productId],
      accountSizes: [],
      allActiveProducts: false,
      purposes: ["SUBSCRIPTION_PURCHASE", "SUBSCRIPTION_RENEWAL"] as (
        "SUBSCRIPTION_PURCHASE" | "SUBSCRIPTION_RENEWAL"
      )[],
      renewalStages,
      firstPurchaseOnly: false,
      customerIds: [],
    });
    const owner = await newUser();
    const paid = await paidPurchase(owner, 1);
    const subscriptionId = paid.obligation.subscriptionId;
    const fundedOnly = await rollingCoupon({ terms: terms(["FUNDED"]) });
    await expect(
      renewal(owner, subscriptionId, 1, { couponCode: fundedOnly.code_display }),
    ).rejects.toThrow("COUPON_PURPOSE_NOT_ELIGIBLE");
    // Nothing was reserved or issued by the refused renewal.
    expect(
      await count("SELECT 1 FROM coupon_reservations WHERE coupon_id=$1", [fundedOnly.id]),
    ).toBe(0);
    expect(
      await count(
        "SELECT 1 FROM billing_obligations WHERE subscription_id=$1 AND purpose='SUBSCRIPTION_RENEWAL'",
        [subscriptionId],
      ),
    ).toBe(0);
    // The restriction does not touch a purchase.
    issued(await purchase(await newUser(), 1, { couponCode: fundedOnly.code_display }));
    // The matching stage is accepted and prices the discount.
    const evaluationOnly = await rollingCoupon({
      terms: terms(["EVALUATION"]),
      discountValue: "20",
    });
    const accepted = issued(
      await renewal(owner, subscriptionId, 1, { couponCode: evaluationOnly.code_display }),
    );
    expect(accepted).toMatchObject({
      baseAmount: "14.99000000",
      discountAmount: "2.99800000",
      amount: "11.99200000",
      discountSource: "COUPON",
    });
  });

  it("RB-COUPON-12 (R1-U2 M2) a same-customer race admits exactly one claim, and a replayed free grant after exhaustion returns the identical grant", async () => {
    for (let round = 0; round < 3; round += 1) {
      const coupon = await rollingCoupon({ globalUsageLimit: 5 });
      const customer = await newUser();
      const outcomes = await Promise.allSettled([
        purchase(customer, 1, { couponCode: coupon.code_display }),
        purchase(customer, 1, { couponCode: coupon.code_display }),
      ]);
      expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
      const lost = outcomes.find((o) => o.status === "rejected") as PromiseRejectedResult;
      expect((lost.reason as Error).message).toBe("COUPON_CUSTOMER_LIMIT");
      expect(
        await count(
          "SELECT 1 FROM coupon_reservations WHERE coupon_id=$1 AND user_id=$2 AND state<>'RELEASED'",
          [coupon.id, customer],
        ),
      ).toBe(1);
    }

    // A free grant on a single-use campaign: the same key replayed after exhaustion is the same grant.
    const free = await rollingCoupon({ discountValue: "100", globalUsageLimit: 1 });
    const buyer = await newUser();
    const key = randomUUID();
    const first = issued(
      await purchase(buyer, 1, { couponCode: free.code_display, idempotencyKey: key }),
    );
    expect(first).toMatchObject({ amount: "0.00000000", state: "PROMOTED" });
    const grantsBefore = await q<{ id: string }>(
      "SELECT id FROM coupon_grants WHERE obligation_id=$1 ORDER BY id",
      [first.obligationId],
    );
    expect(grantsBefore.rows).toHaveLength(1);
    // The campaign is now exhausted: a different customer is refused ...
    await expect(purchase(await newUser(), 1, { couponCode: free.code_display })).rejects.toThrow(
      "COUPON_EXHAUSTED",
    );
    // ... but the replay of the original request returns the identical obligation and grant.
    const replay = issued(
      await purchase(buyer, 1, { couponCode: free.code_display, idempotencyKey: key }),
    );
    expect(replay.obligationId).toBe(first.obligationId);
    expect(replay).toMatchObject({ amount: "0.00000000", state: "PROMOTED" });
    expect(
      (
        await q<{ id: string }>("SELECT id FROM coupon_grants WHERE obligation_id=$1 ORDER BY id", [
          first.obligationId,
        ])
      ).rows,
    ).toEqual(grantsBefore.rows);
    expect(await periods(first.subscriptionId)).toHaveLength(1);
    expect(
      Number(
        (await row<{ n: string }>("SELECT usage_count::text n FROM coupons WHERE id=$1", [free.id]))
          .n,
      ),
    ).toBe(1);
    // A free grant creates no affiliate qualifying link for the customer.
    expect(await count("SELECT 1 FROM affiliate_customer_links WHERE user_id=$1", [buyer])).toBe(0);
  });

  it("RB-COUPON-13 (R1-U2 M2) coupon grant and campaign audit evidence is immutable", async () => {
    const free = await rollingCoupon({ discountValue: "100", globalUsageLimit: 2 });
    const view = issued(await purchase(await newUser(), 1, { couponCode: free.code_display }));
    const grant = await row<{ id: string }>("SELECT id FROM coupon_grants WHERE obligation_id=$1", [
      view.obligationId,
    ]);
    await expect(
      q("UPDATE coupon_grants SET created_at=created_at + interval '1 second' WHERE id=$1", [
        grant.id,
      ]),
    ).rejects.toMatchObject({ code: "23514", message: "BILLING_EVIDENCE_IMMUTABLE" });
    await expect(q("DELETE FROM coupon_grants WHERE id=$1", [grant.id])).rejects.toMatchObject({
      code: "23514",
    });
    expect(
      await count("SELECT 1 FROM coupon_campaign_audit WHERE coupon_id=$1", [free.id]),
    ).toBeGreaterThan(0);
    await expect(
      q("DELETE FROM coupon_campaign_audit WHERE coupon_id=$1", [free.id]),
    ).rejects.toMatchObject({ code: "23514", message: "BILLING_EVIDENCE_IMMUTABLE" });
    await expect(
      q("UPDATE coupon_campaign_audit SET reason='tampered' WHERE coupon_id=$1", [free.id]),
    ).rejects.toMatchObject({ code: "23514" });
    expect(await count("SELECT 1 FROM coupon_grants WHERE id=$1", [grant.id])).toBe(1);
  });

  it("RB-BR003-1 the sale fails closed if the active rule still has a finite duration", async () => {
    await q("UPDATE challenge_model_rule_versions SET duration_days=30 WHERE status='ACTIVE'");
    try {
      await expect(
        new DrizzleActiveChallengeRuleResolver(db.client).current(productId),
      ).rejects.toThrow("Current challenge rules contradict the approved business model");
    } finally {
      await q("UPDATE challenge_model_rule_versions SET duration_days=NULL WHERE status='ACTIVE'");
    }
  });

  it("RB-BR003-2 a paid rolling purchase provisions unlimited rules and no operational deadline", async () => {
    const paid = await paidPurchase(await newUser(), 1);
    const sub = await row<{ evaluation_challenge_id: string }>(
      "SELECT evaluation_challenge_id FROM weekly_subscriptions WHERE id=$1",
      [paid.obligation.subscriptionId],
    );
    const result = await q(
      `SELECT a.deadline_at, rv.duration_days, t.rule_snapshot->'durationDays' AS snapshot_duration
         FROM challenges c JOIN challenge_phases p ON p.challenge_id=c.id
         JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id
         JOIN trading_accounts t ON t.id=a.trading_account_id
         JOIN challenge_model_rule_versions rv ON rv.id=c.model_rule_version_id
        WHERE c.id=$1`,
      [sub.evaluation_challenge_id],
    );
    expect(result.rows).toEqual([
      { deadline_at: null, duration_days: null, snapshot_duration: null },
    ]);
  });

  it("RB-IMM-1 invoice validity and paid evidence are immutable once settled", async () => {
    const paid = await paidPurchase(await newUser(), 1);
    const subscriptionId = paid.obligation.subscriptionId;
    await expect(
      q("UPDATE weekly_subscriptions SET paid_through=NULL WHERE id=$1", [subscriptionId]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      q("UPDATE billing_obligations SET amount=1 WHERE id=$1", [paid.obligation.obligationId]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      q("DELETE FROM billing_periods WHERE subscription_id=$1", [subscriptionId]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      q(
        "UPDATE billing_periods SET period_end=period_end + interval '1 hour' WHERE subscription_id=$1",
        [subscriptionId],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      q("UPDATE weekly_subscriptions SET weekly_fee=1 WHERE id=$1", [subscriptionId]),
    ).rejects.toMatchObject({ code: "23514" });
    // Nothing moved: one grant, the obligation still SETTLED.
    expect(await periods(subscriptionId)).toHaveLength(1);
    expect((await obligation(paid.obligation.obligationId))["state"]).toBe("SETTLED");
  });

  it("RB-NOCOMM-1 a purchase without an affiliate writes no commission and a replay writes none either", async () => {
    const paid = await paidPurchase(await newUser(), 1);
    expect(
      await count("SELECT 1 FROM affiliate_commission_events WHERE obligation_id=$1", [
        paid.obligation.obligationId,
      ]),
    ).toBe(0);
    await complete(paid.invoice);
    expect(
      await count("SELECT 1 FROM affiliate_commission_events WHERE obligation_id=$1", [
        paid.obligation.obligationId,
      ]),
    ).toBe(0);
    expect(await periods(paid.obligation.subscriptionId)).toHaveLength(1);
  });
});

export type { SeededAffiliate };
