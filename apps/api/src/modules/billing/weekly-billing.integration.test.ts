import { seedVerifiedCalendarFixture } from "@propfirm/database/test-utils";
import type { UserId, ChallengeProductId } from "@propfirm/contracts/ids";
import { CouponService } from "../coupons/coupon-service.js";
import type { CouponWrite } from "../coupons/coupon.schemas.js";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { assertExposureEntitlement, withTransaction } from "@propfirm/database";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  queryBalanceFixture,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { MockPaymentProvider, type PaymentInvoice } from "@propfirm/providers";
import { WeeklyBillingCalendar, type Clock } from "@propfirm/shared/time";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CreateChallengeUseCase } from "../challenges/application/index.js";
import {
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeRiskBootstrap,
  UtcEvaluationTradingDay,
} from "../challenges/infrastructure/index.js";
import { CreateChallengeOrderUseCase } from "../commerce/application/create-challenge-order.js";
import { FulfillPaidChallengeOrderUseCase } from "../commerce/application/fulfill-paid-challenge-order.js";
import { PaymentSettlementService } from "../commerce/application/payment-settlement.js";
import { ReconcilePaymentsUseCase } from "../commerce/application/reconcile-payments.js";
import { ProcessPlisioCallbackUseCase } from "../commerce/application/process-plisio-callback.js";
import { DrizzleCommercePersistence } from "../commerce/infrastructure/drizzle-commerce-persistence.js";
import { DrizzleActiveChallengeRuleResolver } from "../commerce/infrastructure/drizzle-active-challenge-rule-resolver.js";
import { DrizzlePaymentPersistence } from "../commerce/infrastructure/drizzle-payment-persistence.js";
import { DrizzleUniversalPayoutService } from "../payouts/infrastructure/drizzle-universal-payout-service.js";
import { DrizzleUniversalFundedService } from "../funded/infrastructure/drizzle-universal-funded-service.js";
import { seedKycEvidence } from "../compliance/infrastructure/kyc-evidence-fixture.js";
import { WeeklyBillingService } from "./weekly-billing-service.js";
import { BillingReadService } from "./billing-read-service.js";
import { InitiateBillingPayment } from "./initiate-billing-payment.js";

class TestClock implements Clock {
  private currentInstant = new Date("2026-10-17T12:00Z");
  get instant() {
    return new Date(this.currentInstant);
  }
  set instant(value: Date) {
    this.currentInstant = new Date(value);
    // Coupon creation reads Date directly; keep it aligned without faking async timers.
    vi.setSystemTime(this.currentInstant);
  }
  now() {
    return new Date(this.instant);
  }
}
const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);
describe("weekly billing real PostgreSQL financial backend", () => {
  let db: IsolatedTestDatabase,
    clock: TestClock,
    billing: WeeklyBillingService,
    orders: CreateChallengeOrderUseCase,
    payments: DrizzlePaymentPersistence,
    provider: MockPaymentProvider,
    initiation: InitiateBillingPayment,
    settlement: PaymentSettlementService,
    callback: ProcessPlisioCallbackUseCase;
  let user: string,
    product: string,
    display = 900000;
  beforeAll(async () => {
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
  }, 30000);
  afterAll(async () => {
    if (db) {
      await db.close();
      await db.destroy();
    }
  });
  beforeEach(async () => {
    clock = new TestClock();
    // Install the approved BR003 policy before all synthetic historical scenario clocks.
    await db.client.query(
      "UPDATE challenge_model_rule_versions SET effective_at=$1 WHERE status='ACTIVE'",
      [new Date("2026-01-01T00:00:00Z")],
    );
    vi.setSystemTime(clock.now());
    await setDatabaseRiskClock(db, clock.now());
    // DB-05: display counters come only from migration 0049, as on a fresh install.
    const creation = new CreateChallengeUseCase(
      new DrizzleChallengeLifecyclePersistence(db.client),
      new DrizzleChallengeRiskBootstrap(),
      new UtcEvaluationTradingDay(),
      clock,
      { generate: randomUUID },
    );
    const commerce = new DrizzleCommercePersistence(db.client);
    orders = new CreateChallengeOrderUseCase(
      commerce,
      creation,
      new DrizzleActiveChallengeRuleResolver(db.client),
      clock,
      { generate: randomUUID },
    );
    const fulfillment = new FulfillPaidChallengeOrderUseCase(commerce, creation, clock);
    billing = new WeeklyBillingService(db.client, new WeeklyBillingCalendar(clock), orders);
    payments = new DrizzlePaymentPersistence(db.client, billing);
    provider = new MockPaymentProvider({ clock });
    initiation = new InitiateBillingPayment(billing, payments, provider);
    settlement = new PaymentSettlementService(
      payments,
      fulfillment,
      { sourceCurrency: "USD", reconciliationStaleSeconds: 60 },
      clock,
      billing,
    );
    callback = new ProcessPlisioCallbackUseCase(payments, provider, settlement, clock, 65536);
    user = await newUser();
    product = (
      await db.client.query<{ id: string }>(
        "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND account_size=10000 AND status='ACTIVE'",
        [],
      )
    ).rows[0]!.id;
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  async function campaign(patch: Partial<CouponWrite> = {}, approved = true) {
    const admin = randomUUID();
    await db.client.query(
      `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at) VALUES($1,$2,$2,'Synthetic coupon test','SUPER_ADMIN','ACTIVE',$3,$3)`,
      [admin, `${admin}@coupon.test`, clock.now()],
    );
    const input: CouponWrite = {
      code: `FREE${display++}`,
      campaignName: "Synthetic campaign",
      description: "Isolated test only",
      discountType: "PERCENTAGE",
      discountValue: "100",
      active: true,
      draft: false,
      weeklyPeriodStart: billing.calendar.upcomingPeriod().start.toISOString(),
      startsAt: new Date(
        billing.calendar.upcomingPeriod().start.getTime() - 2 * 86400000,
      ).toISOString(),
      expiresAt: billing.calendar.upcomingPeriod().start.toISOString(),
      globalUsageLimit: 1,
      budget: null,
      terms: {
        productIds: [product],
        accountSizes: [],
        allActiveProducts: false,
        purposes: ["SUBSCRIPTION_PURCHASE", "SUBSCRIPTION_RENEWAL", "FUNDED_UNLOCK"],
        firstPurchaseOnly: false,
        customerIds: [],
      },
      reason: "Synthetic coupon integration test",
      ...patch,
    };
    return { c: await new CouponService(db.client).write(input, admin, approved), input, admin };
  }
  async function couponPurchase(couponCode: string, key = randomUUID(), customer = user) {
    return billing.purchase({
      userId: customer,
      productId: product,
      couponCode,
      idempotencyKey: key,
    });
  }
  it("COUPON001 races the final free grant, preserves Monday admission and replays the same account", async () => {
    const { c } = await campaign(),
      other = await newUser(),
      key = randomUUID(),
      otherKey = randomUUID();
    const attempts = await Promise.allSettled([
      couponPurchase(c.code_display, key),
      couponPurchase(c.code_display, otherKey, other),
    ]);
    expect(attempts.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(attempts.filter((r) => r.status === "rejected")).toHaveLength(1);
    const success = attempts.find((r) => r.status === "fulfilled")!;
    if (success.status !== "fulfilled") throw new Error("Race had no winner");
    expect(success.value).toMatchObject({
      amount: "0.00000000",
      state: "PROMOTED",
      periodStart: "2026-10-19T00:00:00.000Z",
    });
    const grants = (
      await db.client.query(
        `SELECT g.*,s.evaluation_challenge_id FROM coupon_grants g JOIN weekly_subscriptions s ON s.id=g.subscription_id WHERE g.coupon_snapshot->>'id'=$1`,
        [c.id],
      )
    ).rows;
    expect(grants).toHaveLength(1);
    expect((await new CouponService(db.client).detail(c.id)).stats).toMatchObject({
      free_evaluation_grants: "1",
      cash: "0",
      redeemed: "1",
    });
    const winner = grants[0]!["user_id"] as string;
    expect(
      (
        await db.client.query("SELECT id FROM payments WHERE billing_obligation_id=$1", [
          success.value.obligationId,
        ])
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await db.client.query("SELECT id FROM ledger_transactions WHERE source_id=$1", [
          grants[0]!["id"],
        ])
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await db.client.query(
          "SELECT qualifying_purchase_count FROM affiliate_customer_links WHERE user_id=$1",
          [winner],
        )
      ).rows,
    ).toHaveLength(0);
    const account = (
      await db.client.query(
        `SELECT t.status FROM trading_accounts t JOIN challenge_phase_attempts a ON a.trading_account_id=t.id JOIN challenge_phases p ON p.id=a.challenge_phase_id WHERE p.challenge_id=$1`,
        [success.value.evaluationChallengeId],
      )
    ).rows[0]!;
    expect(account["status"]).toBe("ACTIVE");
    expect((await billing.eligibility(winner, success.value.subscriptionId)).billingEntitled).toBe(
      false,
    );
    await expect(engineEntitlement(winner)).rejects.toMatchObject({ code: "BILLING_NOT_ENTITLED" });
    expect(
      (await db.client.query("SELECT usage_count FROM coupons WHERE id=$1", [c.id])).rows[0]![
        "usage_count"
      ],
    ).toBe("1");
    await expect(couponPurchase(c.code_display, randomUUID(), await newUser())).rejects.toThrow(
      "COUPON_EXHAUSTED",
    );
    clock.instant = new Date("2026-10-19T00:05Z");
    expect(await couponPurchase(c.code_display, winner === user ? key : otherKey, winner)).toEqual(
      success.value,
    );
  });
  it("COUPON001 paid discount reserves then redeems only after exact settlement, without double cash", async () => {
    const { c } = await campaign({ discountValue: "25", globalUsageLimit: 2 });
    const o = await couponPurchase(c.code_display);
    expect(o).toMatchObject({
      amount: "6.75000000",
      baseAmount: "9.00000000",
      discountAmount: "2.25000000",
      state: "DUE",
    });
    expect(
      (await db.client.query("SELECT usage_count FROM coupons WHERE id=$1", [c.id])).rows[0]![
        "usage_count"
      ],
    ).toBe("0");
    const i = await invoice(o.obligationId);
    expect(i.amount).toBe("6.75000000");
    await complete(i);
    await complete(i);
    expect(
      (await db.client.query("SELECT usage_count FROM coupons WHERE id=$1", [c.id])).rows[0]![
        "usage_count"
      ],
    ).toBe("1");
    expect(
      (
        await db.client.query(
          "SELECT d.id FROM coupon_billing_redemptions d JOIN coupon_reservations r ON r.id=d.reservation_id WHERE r.obligation_id=$1",
          [o.obligationId],
        )
      ).rows,
    ).toHaveLength(1);
    expect(
      (
        await db.client.query(
          `SELECT e.amount FROM ledger_entries e JOIN ledger_transactions l ON l.id=e.ledger_transaction_id JOIN payments p ON p.id=l.source_id WHERE p.billing_obligation_id=$1 AND e.direction='CREDIT'`,
          [o.obligationId],
        )
      ).rows[0]!["amount"],
    ).toBe("6.75000000");
  });

  it("COUPON001 serves multiple customers up to the global cap and prevents duplicate-account claims", async () => {
    const { c } = await campaign({ globalUsageLimit: 3 });
    const attempts = await Promise.allSettled([
      couponPurchase(c.code_display),
      couponPurchase(c.code_display),
    ]);
    expect(attempts.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(attempts.find((r) => r.status === "rejected")).toMatchObject({
      reason: new Error("COUPON_CUSTOMER_LIMIT"),
    });
    await couponPurchase(c.code_display, randomUUID(), await newUser());
    await couponPurchase(c.code_display, randomUUID(), await newUser());
    await expect(couponPurchase(c.code_display, randomUUID(), await newUser())).rejects.toThrow(
      "COUPON_EXHAUSTED",
    );
    expect(
      (await db.client.query("SELECT usage_count FROM coupons WHERE id=$1", [c.id])).rows[0]![
        "usage_count"
      ],
    ).toBe("3");
    expect(
      (await db.client.query("SELECT id FROM challenges WHERE user_id=$1", [user])).rows,
    ).toHaveLength(1);
  });
  it("COUPON001 keeps its weekly assignment immutable and enforces exact start/end instants", async () => {
    const { c, input, admin } = await campaign({
      globalUsageLimit: 10,
      startsAt: "2026-10-17T12:00:00.123Z",
      expiresAt: "2026-10-18T12:00:00.456Z",
    });
    await expect(couponPurchase(c.code_display)).rejects.toThrow("COUPON_SCHEDULED");
    clock.instant = new Date(input.startsAt);
    await couponPurchase(c.code_display);
    clock.instant = new Date("2026-10-18T12:00:00.455Z");
    await couponPurchase(c.code_display, randomUUID(), await newUser());
    clock.instant = new Date(input.expiresAt);
    await expect(couponPurchase(c.code_display, randomUUID(), await newUser())).rejects.toThrow(
      "COUPON_EXPIRED",
    );
    await expect(
      new CouponService(db.client).write(
        {
          ...input,
          version: c.version,
          weeklyPeriodStart: "2026-10-26T00:00:00Z",
          startsAt: "2026-10-24T00:00:00Z",
          expiresAt: "2026-10-26T00:00:00Z",
        },
        admin,
        true,
        c.id,
      ),
    ).rejects.toThrow("COUPON_PERIOD_IMMUTABLE");
    await expect(
      new CouponService(db.client).write(
        { ...input, version: c.version, code: "RENAMED" },
        admin,
        true,
        c.id,
      ),
    ).rejects.toThrow("COUPON_CODE_IMMUTABLE");
    await expect(
      db.client.query(
        "UPDATE coupons SET code_normalized='RENAMED',code_display='RENAMED' WHERE id=$1",
        [c.id],
      ),
    ).rejects.toThrow("COUPON_CODE_IMMUTABLE");
    await expect(
      db.client.query(
        "UPDATE coupons SET weekly_period_start='2026-10-26T00:00Z',starts_at='2026-10-24T00:00Z',expires_at='2026-10-26T00:00Z' WHERE id=$1",
        [c.id],
      ),
    ).rejects.toThrow("COUPON_PERIOD_IMMUTABLE");
  });
  it.each([
    ["2026-10-16T23:59:59.999Z", false],
    ["2026-10-17T00:00:00Z", true],
    ["2026-10-18T23:59:59.999Z", true],
    ["2026-10-19T00:00:00Z", false],
  ])("COUPON001 respects the UTC weekend at %s", async (instant, open) => {
    const { c } = await campaign({ globalUsageLimit: 10 });
    clock.instant = new Date(instant);
    if (open) expect((await couponPurchase(c.code_display)).state).toBe("PROMOTED");
    else
      await expect(couponPurchase(c.code_display)).rejects.toThrow("BILLING_PAYMENT_WINDOW_CLOSED");
  });
  it("COUPON001 rejects a future week's campaign before its payment window", async () => {
    const { c } = await campaign({
      weeklyPeriodStart: "2026-10-26T00:00:00Z",
      startsAt: "2026-10-24T00:00:00Z",
      expiresAt: "2026-10-26T00:00:00Z",
    });
    await expect(couponPurchase(c.code_display)).rejects.toThrow("COUPON_SCHEDULED");
  });
  it("COUPON001 fixed full discount has identical free authority and no Plisio invoice", async () => {
    const { c } = await campaign({ discountType: "FIXED", discountValue: "900" });
    const o = await couponPurchase(c.code_display);
    expect(o.state).toBe("PROMOTED");
    await expect(invoice(o.obligationId)).rejects.toThrow("COUPON_ZERO_CONSIDERATION_NOT_PAYABLE");
  });
  it("COUPON001 refuses unapproved full coupons, expired coupons, changed terms and retired products", async () => {
    await expect(
      campaign({
        weeklyPeriodStart: "2026-10-12T00:00:00Z",
        startsAt: "2026-10-10T00:00:00Z",
        expiresAt: "2026-10-12T00:00:00Z",
      }),
    ).rejects.toThrow("COUPON_PERIOD_NOT_UPCOMING");
    await expect(campaign({}, false)).rejects.toThrow("COUPON_FREE_GRANT_APPROVAL_REQUIRED");
    const expired = await campaign({ expiresAt: "2026-10-17T01:00:00Z" });
    await expect(couponPurchase(expired.c.code_display)).rejects.toThrow("COUPON_EXPIRED");
    const { c } = await campaign();
    await expect(
      billing.purchase({
        userId: user,
        productId: product,
        couponCode: c.code_display,
        couponVersion: "999",
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toThrow("COUPON_CHANGED");
    const other = (
      await db.client.query<{ id: string }>(
        "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND status='ACTIVE' AND id<>$1 LIMIT 1",
        [product],
      )
    ).rows[0]!;
    await expect(
      billing.previewCoupon({
        userId: user,
        productId: other.id,
        purpose: "SUBSCRIPTION_PURCHASE",
        couponCode: c.code_display,
      }),
    ).rejects.toThrow("COUPON_PRODUCT_NOT_ELIGIBLE");
  });
  it("COUPON001 enforces per-customer capacity, idempotency payload binding and campaign edit history", async () => {
    const service = new CouponService(db.client),
      created = await campaign({
        globalUsageLimit: 10,
        terms: {
          productIds: [product],
          accountSizes: [],
          allActiveProducts: false,
          purposes: ["SUBSCRIPTION_PURCHASE"],
          firstPurchaseOnly: false,
          customerIds: [],
        },
      }),
      key = randomUUID();
    const first = await couponPurchase(created.c.code_display, key);
    expect((await couponPurchase(created.c.code_display, key)).evaluationChallengeId).toBe(
      first.evaluationChallengeId,
    );
    await expect(couponPurchase(created.c.code_display)).rejects.toThrow("COUPON_CUSTOMER_LIMIT");
    await expect(
      service.write({ ...created.input, version: "999" }, created.admin, true, created.c.id),
    ).rejects.toThrow("COUPON_VERSION_CONFLICT");
    await service.write(
      {
        ...created.input,
        version: created.c.version,
        active: false,
        reason: "Disable synthetic campaign",
      },
      created.admin,
      true,
      created.c.id,
    );
    expect((await service.history(created.c.id, "audit")).length).toBe(2);
    await expect(
      db.client.query("DELETE FROM coupon_campaign_audit WHERE coupon_id=$1", [created.c.id]),
    ).rejects.toThrow("BILLING_EVIDENCE_IMMUTABLE");
    await expect(
      db.client.query("UPDATE coupon_grants SET consideration=1 WHERE obligation_id=$1", [
        first.obligationId,
      ]),
    ).rejects.toThrow("BILLING_EVIDENCE_IMMUTABLE");
    await expect(
      db.client.query("UPDATE billing_obligations SET amount=1 WHERE id=$1", [first.obligationId]),
    ).rejects.toThrow();
  });
  it("COUPON001 releases abandoned non-invoiced capacity after deadline, retaining historical price", async () => {
    const { c } = await campaign({ discountValue: "25" }),
      first = await couponPurchase(c.code_display);
    clock.instant = new Date("2026-10-24T12:00Z");
    const other = await newUser();
    await new CouponService(db.client).recover(clock.now());
    await expect(couponPurchase(c.code_display, randomUUID(), other)).rejects.toThrow(
      "COUPON_EXPIRED",
    );
    const nextWeek = await campaign({ discountValue: "25" });
    const next = await couponPurchase(nextWeek.c.code_display, randomUUID(), other);
    expect(next.state).toBe("DUE");
    expect(
      (
        await db.client.query("SELECT state FROM coupon_reservations WHERE obligation_id=$1", [
          first.obligationId,
        ])
      ).rows[0]!["state"],
    ).toBe("RELEASED");
    await expect(invoice(first.obligationId)).rejects.toThrow("COUPON_RESERVATION_RELEASED");
  });
  it("COUPON001 gates sticky affiliates on discounted cash and preserves first paid semantics after a free grant", async () => {
    const affiliate = await code();
    await paid(affiliate.value);
    const discounted = await campaign({ discountValue: "25", globalUsageLimit: 3 });
    await expect(couponPurchase(discounted.c.code_display)).rejects.toThrow(
      "COUPON_AFFILIATE_POLICY_REQUIRED",
    );
    user = await newUser();
    const free = await campaign();
    await couponPurchase(free.c.code_display);
    const o = await paid(affiliate.value);
    expect(
      (
        await db.client.query(
          "SELECT rate,basis FROM weekly_affiliate_commissions WHERE obligation_id=$1",
          [o.obligationId],
        )
      ).rows[0],
    ).toMatchObject({ rate: "40.00000000", basis: "9.00000000" });
  });
  it("COUPON001 free and discounted renewals extend the existing subscription without new evaluations", async () => {
    const initial = await paid();
    clock.instant = new Date("2026-10-24T12:00Z");
    const { c } = await campaign({ globalUsageLimit: 10 });
    const o = await billing.createPaymentObligation({
      userId: user,
      subscriptionId: initial.subscriptionId,
      purpose: "SUBSCRIPTION_RENEWAL",
      couponCode: c.code_display,
      idempotencyKey: randomUUID(),
    });
    expect(o.state).toBe("PROMOTED");
    expect(
      (await db.client.query("SELECT id FROM challenges WHERE user_id=$1", [user])).rows,
    ).toHaveLength(1);
    expect(
      (
        await db.client.query("SELECT paid_through FROM weekly_subscriptions WHERE id=$1", [
          initial.subscriptionId,
        ])
      ).rows[0]!["paid_through"],
    ).toEqual(new Date("2026-11-02T00:00Z"));
  });
  it("COUPON001 rolls back the entire free grant when canonical creation fails", async () => {
    const { c } = await campaign();
    const creation = new CreateChallengeUseCase(
      new DrizzleChallengeLifecyclePersistence(db.client),
      {
        bootstrap: () => Promise.reject(new Error("Synthetic grant bootstrap failure")),
      },
      new UtcEvaluationTradingDay(),
      clock,
      { generate: randomUUID },
    );
    const orders = new CreateChallengeOrderUseCase(
      new DrizzleCommercePersistence(db.client),
      creation,
      new DrizzleActiveChallengeRuleResolver(db.client),
      clock,
      { generate: randomUUID },
    );
    billing = new WeeklyBillingService(db.client, new WeeklyBillingCalendar(clock), orders);
    await expect(couponPurchase(c.code_display)).rejects.toThrow(
      "Synthetic grant bootstrap failure",
    );
    expect(
      (await db.client.query("SELECT id FROM weekly_subscriptions WHERE user_id=$1", [user])).rows,
    ).toHaveLength(0);
    expect(
      (await db.client.query("SELECT id FROM coupon_reservations WHERE coupon_id=$1", [c.id])).rows,
    ).toHaveLength(0);
    expect(
      (await db.client.query("SELECT id FROM trading_accounts WHERE user_id=$1", [user])).rows,
    ).toHaveLength(0);
    expect(
      (await db.client.query("SELECT usage_count FROM coupons WHERE id=$1", [c.id])).rows[0]![
        "usage_count"
      ],
    ).toBe("0");
  });
  it("COUPON001 honors an issued discounted invoice after cutoff and campaign deactivation", async () => {
    clock.instant = new Date("2026-10-18T23:59Z");
    const service = new CouponService(db.client),
      { c, input, admin } = await campaign({ discountValue: "25" }),
      o = await couponPurchase(c.code_display),
      i = await invoice(o.obligationId);
    await service.write({ ...input, active: false, version: c.version }, admin, false, c.id);
    clock.instant = new Date("2026-10-19T00:05Z");
    await service.recover(clock.now());
    await complete(i);
    expect(
      (
        await db.client.query("SELECT state,amount FROM billing_obligations WHERE id=$1", [
          o.obligationId,
        ])
      ).rows[0],
    ).toMatchObject({ state: "SETTLED", amount: "6.75000000" });
  });
  it("COUPON001 discounts and grants funded unlock without changing 3x reference or risk status", async () => {
    const initial = await paid();
    await funded(initial.subscriptionId);
    clock.instant = new Date("2026-10-31T12:00Z");
    const { c } = await campaign({ globalUsageLimit: 10 });
    const before = (
      await db.client.query(
        "SELECT f.status,f.original_funded_size FROM funded_accounts f JOIN weekly_subscriptions s ON s.funded_account_id=f.id WHERE s.id=$1",
        [initial.subscriptionId],
      )
    ).rows[0]!;
    const o = await billing.createPaymentObligation({
      userId: user,
      subscriptionId: initial.subscriptionId,
      purpose: "FUNDED_UNLOCK",
      couponCode: c.code_display,
      idempotencyKey: randomUUID(),
    });
    expect(o).toMatchObject({
      state: "PROMOTED",
      amount: "0.00000000",
      baseAmount: "27.00000000",
      discountAmount: "27.00000000",
    });
    expect(
      (
        await db.client.query(
          "SELECT f.status,f.original_funded_size FROM funded_accounts f JOIN weekly_subscriptions s ON s.funded_account_id=f.id WHERE s.id=$1",
          [initial.subscriptionId],
        )
      ).rows[0],
    ).toEqual(before);
    expect(
      (
        await db.client.query("SELECT commission_basis FROM billing_obligations WHERE id=$1", [
          o.obligationId,
        ])
      ).rows[0]!["commission_basis"],
    ).toBe("9.00000000");
    expect(
      (
        await db.client.query("SELECT id FROM payments WHERE billing_obligation_id=$1", [
          o.obligationId,
        ])
      ).rows,
    ).toHaveLength(0);
    expect(
      (await db.client.query("SELECT id FROM challenges WHERE user_id=$1", [user])).rows,
    ).toHaveLength(1);
  });
  it("COUPON001 settles one discounted renewal, rejects next-week reuse and accepts a new coupon", async () => {
    const initial = await paid(),
      terms = {
        productIds: [product],
        accountSizes: [],
        allActiveProducts: false,
        purposes: ["SUBSCRIPTION_RENEWAL"] as ["SUBSCRIPTION_RENEWAL"],
        firstPurchaseOnly: false,
        customerIds: [],
      };
    clock.instant = new Date("2026-10-24T12:00Z");
    const { c } = await campaign({ discountValue: "50", globalUsageLimit: 10, terms });
    const o = await billing.createPaymentObligation({
      userId: user,
      subscriptionId: initial.subscriptionId,
      purpose: "SUBSCRIPTION_RENEWAL",
      couponCode: c.code_display,
      idempotencyKey: randomUUID(),
    });
    expect(o.amount).toBe("4.50000000");
    await complete(await invoice(o.obligationId));
    clock.instant = new Date("2026-10-31T12:00Z");
    await expect(
      billing.createPaymentObligation({
        userId: user,
        subscriptionId: initial.subscriptionId,
        purpose: "SUBSCRIPTION_RENEWAL",
        couponCode: c.code_display,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toThrow("COUPON_EXPIRED");
    const next = await campaign({ discountValue: "50", globalUsageLimit: 10, terms });
    const renewed = await billing.createPaymentObligation({
      userId: user,
      subscriptionId: initial.subscriptionId,
      purpose: "SUBSCRIPTION_RENEWAL",
      couponCode: next.c.code_display,
      idempotencyKey: randomUUID(),
    });
    expect(renewed.amount).toBe("4.50000000");
    await complete(await invoice(renewed.obligationId));
    expect(
      (await db.client.query("SELECT id FROM challenges WHERE user_id=$1", [user])).rows,
    ).toHaveLength(1);
  });
  it("COUPON001 releases a proven failed create, but never an ambiguous create", async () => {
    const service = new CouponService(db.client),
      { c } = await campaign({ discountValue: "25" }),
      o = await couponPurchase(c.code_display);
    const reserved = await billing.reservePayment({
      userId: user,
      obligationId: o.obligationId,
      idempotencyKey: randomUUID(),
    });
    await payments.markCreateUnknown(reserved.id, "SYNTHETIC_AMBIGUOUS_CREATE", clock.now());
    await service.recover(clock.now());
    await expect(couponPurchase(c.code_display, randomUUID(), await newUser())).rejects.toThrow(
      "COUPON_EXHAUSTED",
    );
    await db.client.query(
      "UPDATE payments SET status='MANUAL_REVIEW',manual_review_reason='SYNTHETIC_TEST_TEARDOWN' WHERE id=$1",
      [reserved.id],
    );
    // A separate campaign has a provider-proven non-ambiguous create failure.
    const second = await campaign({ discountValue: "25" }),
      due = await couponPurchase(second.c.code_display);
    const created = await billing.reservePayment({
      userId: user,
      obligationId: due.obligationId,
      idempotencyKey: randomUUID(),
    });
    await payments.markCreateFailed(created.id, "SYNTHETIC_NONAMBIGUOUS_FAILURE", clock.now());
    await service.recover(clock.now());
    expect((await couponPurchase(second.c.code_display, randomUUID(), await newUser())).state).toBe(
      "DUE",
    );
  });
  it("COUPON001 releases terminal expired invoices only after provider validity, with late money held for review", async () => {
    const service = new CouponService(db.client),
      { c } = await campaign({ discountValue: "25" }),
      o = await couponPurchase(c.code_display),
      i = await invoice(o.obligationId);
    await settlement.apply({ invoice: { ...i, status: "expired" }, trigger: "SCHEDULED" });
    await service.recover(clock.now());
    expect(
      (
        await db.client.query("SELECT state FROM coupon_reservations WHERE obligation_id=$1", [
          o.obligationId,
        ])
      ).rows[0]!["state"],
    ).toBe("HELD");
    clock.instant = new Date(i.expiresAt!.getTime() + 1000);
    await service.recover(clock.now());
    expect(
      (
        await db.client.query("SELECT state FROM coupon_reservations WHERE obligation_id=$1", [
          o.obligationId,
        ])
      ).rows[0]!["state"],
    ).toBe("RELEASED");
    expect((await couponPurchase(c.code_display, randomUUID(), await newUser())).state).toBe("DUE");
    await complete(i);
    expect(
      (await db.client.query("SELECT state FROM billing_obligations WHERE id=$1", [o.obligationId]))
        .rows[0]!["state"],
    ).toBe("REVIEW");
    expect(
      (await db.client.query("SELECT usage_count FROM coupons WHERE id=$1", [c.id])).rows[0]![
        "usage_count"
      ],
    ).toBe("0");
  });
  it("COUPON001 settles discounted funded unlock using net cash and the unchanged 3x reference", async () => {
    const initial = await paid();
    await funded(initial.subscriptionId);
    clock.instant = new Date("2026-10-31T12:00Z");
    const { c } = await campaign({ discountValue: "25" });
    const before = (
      await db.client.query(
        "SELECT f.status,f.original_funded_size FROM funded_accounts f JOIN weekly_subscriptions s ON s.funded_account_id=f.id WHERE s.id=$1",
        [initial.subscriptionId],
      )
    ).rows[0];
    const o = await billing.createPaymentObligation({
      userId: user,
      subscriptionId: initial.subscriptionId,
      purpose: "FUNDED_UNLOCK",
      couponCode: c.code_display,
      idempotencyKey: randomUUID(),
    });
    expect(o).toMatchObject({
      amount: "20.25000000",
      baseAmount: "27.00000000",
      discountAmount: "6.75000000",
    });
    const i = await invoice(o.obligationId);
    expect(i.amount).toBe("20.25000000");
    await complete(i);
    expect(
      (
        await db.client.query(
          "SELECT state,commission_basis FROM billing_obligations WHERE id=$1",
          [o.obligationId],
        )
      ).rows[0],
    ).toMatchObject({ state: "SETTLED", commission_basis: "9.00000000" });
    expect(
      (
        await db.client.query(
          "SELECT f.status,f.original_funded_size FROM funded_accounts f JOIN weekly_subscriptions s ON s.funded_account_id=f.id WHERE s.id=$1",
          [initial.subscriptionId],
        )
      ).rows[0],
    ).toEqual(before);
    expect(
      (
        await db.client.query("SELECT id FROM coupon_grants WHERE obligation_id=$1", [
          o.obligationId,
        ])
      ).rows,
    ).toHaveLength(0);
  });
  it("COUPON001 enforces normalized-code collisions, customer scope, first-customer scope, budget and held-capacity edits", async () => {
    const service = new CouponService(db.client),
      first = await campaign();
    await expect(campaign({ code: first.c.code_display.toLowerCase() })).rejects.toThrow(
      "COUPON_CODE_EXISTS",
    );
    const restricted = await campaign({ terms: { ...first.input.terms, customerIds: [user] } });
    await expect(
      couponPurchase(restricted.c.code_display, randomUUID(), await newUser()),
    ).rejects.toThrow("COUPON_CUSTOMER_NOT_ELIGIBLE");
    const budget = await campaign({ budget: "8" });
    await expect(couponPurchase(budget.c.code_display)).rejects.toThrow("COUPON_BUDGET_EXHAUSTED");
    await paid();
    const firstOnly = await campaign({ terms: { ...first.input.terms, firstPurchaseOnly: true } });
    await expect(couponPurchase(firstOnly.c.code_display)).rejects.toThrow(
      "COUPON_FIRST_PURCHASE_ONLY",
    );
    const reserved = await campaign({ discountValue: "25", globalUsageLimit: 2 });
    await couponPurchase(reserved.c.code_display);
    await couponPurchase(reserved.c.code_display, randomUUID(), await newUser());
    await expect(
      service.write(
        { ...reserved.input, version: reserved.c.version, globalUsageLimit: 1 },
        reserved.admin,
        false,
        reserved.c.id,
      ),
    ).rejects.toThrow("COUPON_LIMIT_BELOW_RESERVED");
    await expect(
      service.write(
        { ...reserved.input, version: reserved.c.version, budget: "1" },
        reserved.admin,
        false,
        reserved.c.id,
      ),
    ).rejects.toThrow("COUPON_BUDGET_BELOW_RESERVED");
  });
  it("COUPON001 restricts renewal stages and grants an authorized free funded renewal to the same account", async () => {
    const initial = await paid();
    await funded(initial.subscriptionId);
    clock.instant = new Date("2026-10-24T12:00Z");
    const configured = await campaign();
    const denied = await campaign({
      terms: {
        ...configured.input.terms,
        purposes: ["SUBSCRIPTION_RENEWAL"],
        renewalStages: ["EVALUATION"],
      },
    });
    await expect(
      billing.createPaymentObligation({
        userId: user,
        subscriptionId: initial.subscriptionId,
        purpose: "SUBSCRIPTION_RENEWAL",
        couponCode: denied.c.code_display,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toThrow("COUPON_PURPOSE_NOT_ELIGIBLE");
    const allowed = await campaign({
      terms: {
        ...configured.input.terms,
        purposes: ["SUBSCRIPTION_RENEWAL"],
        renewalStages: ["FUNDED"],
      },
    });
    const o = await billing.createPaymentObligation({
      userId: user,
      subscriptionId: initial.subscriptionId,
      purpose: "SUBSCRIPTION_RENEWAL",
      couponCode: allowed.c.code_display,
      idempotencyKey: randomUUID(),
    });
    expect(o.state).toBe("PROMOTED");
    expect(
      (await db.client.query("SELECT id FROM funded_accounts WHERE user_id=$1", [user])).rows,
    ).toHaveLength(1);
    expect(
      (await db.client.query("SELECT id FROM challenges WHERE user_id=$1", [user])).rows,
    ).toHaveLength(1);
    expect(
      (
        await db.client.query("SELECT id FROM payments WHERE billing_obligation_id=$1", [
          o.obligationId,
        ])
      ).rows,
    ).toHaveLength(0);
  });
  it("COUPON001 rejects repurposing an interrupted ordinary checkout key without repricing history", async () => {
    const { c } = await campaign(),
      key = randomUUID();
    const original = await orders.execute({
      userId: user as UserId,
      challengeProductId: product as ChallengeProductId,
      idempotencyKey: key,
    });
    const before = (
      await db.client.query("SELECT * FROM challenge_checkouts WHERE id=$1", [original.checkoutId])
    ).rows[0];
    await expect(couponPurchase(c.code_display, key)).rejects.toThrow("IDEMPOTENCY_CONFLICT");
    expect(
      (
        await db.client.query("SELECT * FROM challenge_checkouts WHERE id=$1", [
          original.checkoutId,
        ])
      ).rows[0],
    ).toEqual(before);
    expect(
      (await db.client.query("SELECT id FROM coupon_reservations WHERE coupon_id=$1", [c.id])).rows,
    ).toHaveLength(0);
    expect(
      (await db.client.query("SELECT id FROM weekly_subscriptions WHERE user_id=$1", [user])).rows,
    ).toHaveLength(0);
    expect(
      await billing.purchase({ userId: user, productId: product, idempotencyKey: key }),
    ).toMatchObject({ amount: "9.00000000", state: "DUE" });
  });
  it("serves owned subscription, original invoice, affiliate attribution and authorized admin financial evidence", async () => {
    const a = await code(),
      o = await paid(a.value),
      reads = new BillingReadService(db.client, billing);
    const dashboard = await reads.dashboard(user);
    expect(dashboard.rolling).toEqual({ subscriptions: [], obligations: [] });
    expect(dashboard.historical.legacySubscriptions).toHaveLength(1);
    expect(dashboard.historical.legacySubscriptions[0]).toMatchObject({
      historical: true,
      subscriptionId: o.subscriptionId,
      weeklyFee: "9.00000000",
      fundedUnlockFee: "27.00000000",
    });
    expect(dashboard.historical.legacyPayments[0]).toMatchObject({
      historical: true,
      purpose: "SUBSCRIPTION_PURCHASE",
      amount: "9.00000000",
      payment_status: "CONFIRMED",
    });
    expect(await reads.dashboard(await newUser())).toMatchObject({
      rolling: { subscriptions: [], obligations: [] },
      historical: { legacySubscriptions: [], legacyPayments: [] },
    });
    // The rolling own read carries no flat-rate or unlock key (legacy history stays Admin-only).
    expect(await reads.affiliate(user)).toMatchObject({
      attribution: null,
      tier: { achievedTier: 0, currentOrdinaryRate: "5.00000000" },
      protectedRates: { firstPurchase: "40.00000000", reactivation: "10.00000000" },
    });
    expect(await reads.affiliate(user)).not.toHaveProperty("subsequentRate");
    const owner = (
      await db.client.query<{ user_id: string }>(
        "SELECT user_id FROM affiliate_profiles WHERE id=$1",
        [a.affiliate],
      )
    ).rows[0]!.user_id;
    expect(await reads.affiliate(owner)).toMatchObject({
      codes: [{ code: a.value, status: "ACTIVE" }],
      commissions: [],
      balance: { recognized: "0.00000000", available: "0.00000000" },
    });
    const operations = await reads.admin();
    expect(operations.products).toHaveLength(5);
    expect(operations.ledger.some((r) => r["transaction_type"] === "WEEKLY_BILLING_RECEIPT")).toBe(
      true,
    );
    expect(operations.financial).toHaveProperty("subscription_revenue");
    expect(operations.workers).toBeInstanceOf(Array);
  });
  async function installOpenSession(at: Date) {
    await setDatabaseRiskClock(db, at);
    await seedVerifiedCalendarFixture(db, at);
    const start = billing.calendar.weekStart(at),
      end = new Date(start.getTime() + 7 * 86400000),
      close = new Date(start.getTime() + 5 * 86400000 - 3600000);
    const document = {
      symbol: "EURUSD",
      timeZone: "UTC",
      authority: "ISOLATED BILLING REGRESSION",
      reference: "Synthetic fixture",
      approvedBy: "TEST_ONLY",
      verifiedAt: start.toISOString(),
      validFrom: start.toISOString(),
      validUntil: end.toISOString(),
      suspended: false,
      sessions: [
        { opensAt: start.toISOString(), closesAt: close.toISOString(), fridayClose: true },
      ],
    };
    await db.client.query(
      "INSERT INTO instrument_session_schedules(id,symbol,document,verified_at) VALUES($1,'EURUSD',$2::jsonb,$3)",
      [randomUUID(), JSON.stringify(document), start],
    );
  }
  async function engineEntitlement(userId: string) {
    const account = (
      await db.client.query<{ id: string }>(
        "SELECT id FROM trading_accounts WHERE user_id=$1 ORDER BY CASE WHEN purpose='FUNDED' THEN 0 ELSE 1 END,created_at DESC,id LIMIT 1",
        [userId],
      )
    ).rows[0];
    if (!account)
      throw Object.assign(new Error("ACCOUNT_NOT_ACTIVE"), { code: "ACCOUNT_NOT_ACTIVE" });
    return withTransaction(db.client.pool, (tx) =>
      assertExposureEntitlement(tx, account.id, "EURUSD", userId),
    );
  }
  async function newUser() {
    const id = randomUUID();
    await db.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,$2,$3,$3,'ACTIVE',$4,$4)",
      [id, display++, `${id}@billing.test`, clock.now()],
    );
    return id;
  }
  async function code(owner?: string) {
    const affiliate = randomUUID(),
      codeId = randomUUID(),
      value = `CODE${display++}`;
    await db.client.query(
      "INSERT INTO affiliate_profiles(id,user_id,status,created_at,updated_at) VALUES($1,$2,'ACTIVE',$3,$3)",
      [affiliate, owner ?? (await newUser()), clock.now()],
    );
    await db.client.query(
      "INSERT INTO affiliate_codes(id,affiliate_id,code_normalized,code_display,code_source,status,created_at,updated_at) VALUES($1,$2,$3,$3,'CUSTOM','ACTIVE',$4,$4)",
      [codeId, affiliate, value, clock.now()],
    );
    return { affiliate, codeId, value };
  }
  async function purchase(affiliateCode?: string, key = randomUUID()) {
    return billing.purchase({
      userId: user,
      productId: product,
      idempotencyKey: key,
      ...(affiliateCode === undefined ? {} : { affiliateCode }),
    });
  }
  async function invoice(obligationId: string) {
    const result = await initiation.execute({
      userId: user,
      obligationId,
      idempotencyKey: randomUUID(),
    });
    const payment = await payments.getPaymentByPublicId(result.paymentId);
    return await provider.getInvoice(payment.providerReference!);
  }
  async function complete(i: PaymentInvoice) {
    await settlement.apply({
      invoice: { ...i, status: "completed", receivedAmount: "0.001" },
      trigger: "SCHEDULED",
    });
  }
  async function paid(codeValue?: string) {
    const o = await purchase(codeValue);
    const i = await invoice(o.obligationId);
    await complete(i);
    return o;
  }
  async function funded(subscriptionId: string) {
    const s = (
      await db.client.query<{ evaluation_challenge_id: string }>(
        "SELECT evaluation_challenge_id FROM weekly_subscriptions WHERE id=$1",
        [subscriptionId],
      )
    ).rows[0]!;
    await db.client.query("UPDATE challenges SET status='PASSED' WHERE id=$1", [
      s.evaluation_challenge_id,
    ]);
    const kycCaseId = randomUUID();
    await db.client.query(
      "INSERT INTO kyc_cases(id,user_id,trigger_type,source_challenge_id,status,created_at) VALUES($1,$2,'CHALLENGE',$3,'APPROVED',$4)",
      [kycCaseId, user, s.evaluation_challenge_id, clock.now()],
    );
    // F-03: an approved case carries the identity evidence (allowed country, adult DOB) the gates read.
    await seedKycEvidence(db.client, { kycCaseId, submittedAt: clock.now() });
    return new DrizzleUniversalFundedService(db.client).ensureForApprovedChallenge(
      s.evaluation_challenge_id,
      clock.now(),
    );
  }
  async function evidence(subscriptionId: string) {
    return (
      await db.client.query<{
        accounts: unknown;
        journal: unknown;
        periods: number;
        commissions: number;
      }>(
        `SELECT (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM trading_accounts a WHERE a.user_id=$2) AS accounts,(SELECT jsonb_agg(to_jsonb(m) ORDER BY m.trading_account_id,m.balance_version) FROM balance_mutations m JOIN trading_accounts a ON a.id=m.trading_account_id WHERE a.user_id=$2) AS journal,(SELECT count(*)::int FROM billing_periods WHERE subscription_id=$1) AS periods,(SELECT count(*)::int FROM weekly_affiliate_commissions c JOIN payments p ON p.id=c.payment_id WHERE p.user_id=$2) AS commissions`,
        [subscriptionId, user],
      )
    ).rows[0];
  }
  it("provisions once under callback replay and concurrent settlement; activates only Monday", async () => {
    const o = await purchase();
    const i = await invoice(o.obligationId);
    await Promise.all([complete(i), complete(i)]);
    const body = provider.callbackBody({
      ipn_type: "invoice",
      txn_id: i.id,
      order_number: i.orderId,
      status: "completed",
      source_amount: i.amount,
      source_currency: "USD",
    });
    await callback.execute(body);
    await callback.execute(body);
    expect((await evidence(o.subscriptionId))?.periods).toBe(1);
    expect(await billing.eligibility(user, o.subscriptionId)).toMatchObject({
      billingEntitled: false,
      paidThrough: "2026-10-26T00:00:00.000Z",
    });
    expect(
      (await db.client.query("SELECT id FROM challenges WHERE user_id=$1", [user])).rowCount,
    ).toBe(1);
    clock.instant = new Date("2026-10-19T00:00Z");
    expect(await billing.eligibility(user, o.subscriptionId)).toMatchObject({
      billingEntitled: true,
      billingAndRiskStatusAllow: true,
    });
    const ledger = await db.client.query(
      "SELECT direction,sum(amount)::text AS amount FROM ledger_entries e JOIN ledger_transactions l ON l.id=e.ledger_transaction_id WHERE l.source_id=(SELECT id FROM payments WHERE billing_obligation_id=$1) GROUP BY direction ORDER BY direction",
      [o.obligationId],
    );
    expect(ledger.rows).toEqual([
      { direction: "CREDIT", amount: "9.00000000" },
      { direction: "DEBIT", amount: "9.00000000" },
    ]);
  });
  it("retries a signed completion arriving before invoice binding and preserves its timely receipt", async () => {
    const o = await purchase();
    const reserved = await billing.reservePayment({
      userId: user,
      obligationId: o.obligationId,
      idempotencyKey: "early-callback",
    });
    const i = await provider.createInvoice({
      amount: "9.00000000",
      currency: "USD",
      orderId: reserved.public_payment_id,
      publicPaymentId: reserved.public_payment_id,
      publicCheckoutId: o.obligationId,
      orderName: "early completion",
    });
    const body = provider.callbackBody({
      ipn_type: "invoice",
      txn_id: i.id,
      order_number: i.orderId,
      status: "completed",
      source_amount: i.amount,
      source_currency: "USD",
    });
    await expect(callback.execute(body)).rejects.toThrow("BILLING_INVOICE_BINDING_PENDING");
    await expect(
      db.client.query(
        "UPDATE payment_events SET received_at=received_at-interval '1 day' WHERE safe_metadata->>'orderId'=$1",
        [reserved.public_payment_id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      db.client.query("DELETE FROM payment_events WHERE safe_metadata->>'orderId'=$1", [
        reserved.public_payment_id,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
    expect((await payments.getPaymentByPublicId(reserved.public_payment_id)).status).toBe(
      "CREATED",
    );
    clock.instant = new Date("2026-10-17T12:20Z");
    await payments.bindPaymentInvoice({
      paymentId: reserved.id,
      invoice: i,
      boundAt: clock.now(),
      nextReconciliationAt: clock.now(),
    });
    await callback.execute(body);
    expect((await evidence(o.subscriptionId))?.periods).toBe(1);
  });
  it("recovers a lost invoice-create response through the existing scheduled reconciliation claim", async () => {
    const o = await purchase();
    const reserved = await billing.reservePayment({
      userId: user,
      obligationId: o.obligationId,
      idempotencyKey: "lost-invoice",
    });
    const i = await provider.createInvoice({
      amount: "9.00000000",
      currency: "USD",
      orderId: reserved.public_payment_id,
      publicPaymentId: reserved.public_payment_id,
      publicCheckoutId: o.obligationId,
      orderName: "lost creation response",
    });
    provider.putInvoice({ ...i, status: "completed" });
    const reconciliation = new ReconcilePaymentsUseCase(payments, provider, settlement, clock, {
      batchSize: 1000,
      claimTtlSeconds: 60,
      maximumAttempts: 10,
      baseBackoffSeconds: 1,
    });
    expect(await reconciliation.executeBatch()).toMatchObject({ failed: 0 });
    expect((await evidence(o.subscriptionId))?.periods).toBe(1);
    expect(
      (
        await db.client.query("SELECT reconciliation_claim_id FROM payments WHERE id=$1", [
          reserved.id,
        ])
      ).rows[0]?.["reconciliation_claim_id"],
    ).toBe(null);
    expect(provider.createInputs).toHaveLength(1);
  });
  it("rejects unavailable and one-time products and weekday purchases", async () => {
    await expect(
      billing.purchase({ userId: user, productId: randomUUID(), idempotencyKey: randomUUID() }),
    ).rejects.toThrow("WEEKLY_PRODUCT_NOT_SALEABLE");
    // This synthetic negative fixture exists only in the factory-created disposable
    // database. Keeping its current model, tier and price isolates billing-kind rejection.
    const oneTimeProduct = randomUUID();
    await db.client.query(
      `INSERT INTO challenge_products
         (id,model_id,model_rule_version_id,product_version,challenge_type,account_size,
          base_price,billing_kind,currency,status,created_at,updated_at)
       SELECT $1,model_id,model_rule_version_id,product_version+1000,challenge_type,
              account_size,base_price,'ONE_TIME',currency,'ACTIVE',$3,$3
         FROM challenge_products WHERE id=$2`,
      [oneTimeProduct, product, clock.now()],
    );
    await expect(
      billing.purchase({ userId: user, productId: oneTimeProduct, idempotencyKey: randomUUID() }),
    ).rejects.toThrow("WEEKLY_PRODUCT_NOT_SALEABLE");
    clock.instant = new Date("2026-10-19T00:00Z");
    await expect(purchase()).rejects.toThrow("BILLING_PAYMENT_WINDOW_CLOSED");
  });
  it("renews exact next week once, preserves account progress and journal", async () => {
    const o = await paid();
    const before = await evidence(o.subscriptionId);
    clock.instant = new Date("2026-10-24T12:00Z");
    const renewal = await billing.createPaymentObligation({
      userId: user,
      subscriptionId: o.subscriptionId,
      purpose: "SUBSCRIPTION_RENEWAL",
      idempotencyKey: "renew",
    });
    const again = await billing.createPaymentObligation({
      userId: user,
      subscriptionId: o.subscriptionId,
      purpose: "SUBSCRIPTION_RENEWAL",
      idempotencyKey: "renew",
    });
    expect(again).toEqual(renewal);
    const i = await invoice(renewal.obligationId);
    await Promise.all([complete(i), complete(i)]);
    expect(await evidence(o.subscriptionId)).toMatchObject({
      accounts: before?.accounts,
      journal: before?.journal,
      periods: 2,
    });
    expect(await billing.eligibility(user, o.subscriptionId)).toMatchObject({
      paidThrough: "2026-11-02T00:00:00.000Z",
      renewalAnchor: "2026-10-19T00:00:00.000Z",
    });
    await expect(
      billing.createPaymentObligation({
        userId: user,
        subscriptionId: o.subscriptionId,
        purpose: "SUBSCRIPTION_RENEWAL",
        idempotencyKey: "extra",
      }),
    ).rejects.toThrow("BILLING_PERIOD_ALREADY_PAID");
  });
  it("BR003 remains entitled after 31/90/365 days with real weekly renewals, then expires on a missed renewal", async () => {
    const o = await paid();
    const purchaseBefore = (
      await db.client.query(
        "SELECT product_snapshot FROM challenge_checkouts WHERE id=(SELECT initial_checkout_id FROM weekly_subscriptions WHERE id=$1)",
        [o.subscriptionId],
      )
    ).rows;
    const start = Date.parse("2026-10-19T00:00:00Z");
    let nextRenewal = Date.parse("2026-10-24T12:00:00Z");
    for (const days of [31, 90, 365]) {
      const target = start + days * 86400000;
      while (nextRenewal <= target) {
        clock.instant = new Date(nextRenewal);
        const renewal = await billing.createPaymentObligation({
          userId: user,
          subscriptionId: o.subscriptionId,
          purpose: "SUBSCRIPTION_RENEWAL",
          idempotencyKey: randomUUID(),
        });
        await complete(await invoice(renewal.obligationId));
        nextRenewal += 7 * 86400000;
      }
      clock.instant = new Date(target);
      expect(await billing.eligibility(user, o.subscriptionId)).toMatchObject({
        billingEntitled: true,
        billingAndRiskStatusAllow: true,
      });
    }
    const account = (
      await db.client.query<{ id: string }>(
        "SELECT a.trading_account_id AS id FROM weekly_subscriptions s JOIN challenge_phases p ON p.challenge_id=s.evaluation_challenge_id JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id WHERE s.id=$1",
        [o.subscriptionId],
      )
    ).rows[0]!;
    await db.client.query("UPDATE trading_accounts SET status='FAILED' WHERE id=$1", [account.id]);
    expect(await billing.eligibility(user, o.subscriptionId)).toMatchObject({
      billingEntitled: true,
      billingAndRiskStatusAllow: false,
    });
    const eligibility = await billing.eligibility(user, o.subscriptionId);
    clock.instant = new Date(eligibility.paidThrough!);
    await billing.expireDueSubscriptions();
    expect(await billing.eligibility(user, o.subscriptionId)).toMatchObject({
      billingState: "EVALUATION_EXPIRED",
      billingEntitled: false,
    });
    expect(
      (
        await db.client.query(
          "SELECT product_snapshot FROM challenge_checkouts WHERE id=(SELECT initial_checkout_id FROM weekly_subscriptions WHERE id=$1)",
          [o.subscriptionId],
        )
      ).rows,
    ).toEqual(purchaseBefore);
  }, 30_000);

  it("BR003 fails closed if the active sale rule still has a finite duration", async () => {
    await db.client.query(
      "UPDATE challenge_model_rule_versions SET duration_days=30 WHERE status='ACTIVE'",
      [],
    );
    try {
      await expect(
        new DrizzleActiveChallengeRuleResolver(db.client).current(product),
      ).rejects.toThrow("Current challenge rules contradict the approved business model");
    } finally {
      await db.client.query(
        "UPDATE challenge_model_rule_versions SET duration_days=NULL WHERE status='ACTIVE'",
        [],
      );
    }
  });

  it("BR003 provisions unlimited rules and no operational deadline", async () => {
    const o = await paid();
    const result = await db.client.query(
      `SELECT a.deadline_at, rv.duration_days, t.rule_snapshot->'durationDays' AS snapshot_duration
       FROM challenges c JOIN challenge_phases p ON p.challenge_id=c.id
       JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id
       JOIN trading_accounts t ON t.id=a.trading_account_id
       JOIN challenge_model_rule_versions rv ON rv.id=c.model_rule_version_id WHERE c.id=(SELECT evaluation_challenge_id FROM weekly_subscriptions WHERE id=$1)`,
      [o.subscriptionId],
    );
    expect(result.rows).toEqual([
      { deadline_at: null, duration_days: null, snapshot_duration: null },
    ]);
  });

  it("expires evaluations for billing and refuses ordinary funded unlocking", async () => {
    const o = await paid();
    clock.instant = new Date("2026-10-26T00:00Z");
    await billing.expireDueSubscriptions();
    expect(await billing.eligibility(user, o.subscriptionId)).toMatchObject({
      billingState: "EVALUATION_EXPIRED",
      billingEntitled: false,
    });
    clock.instant = new Date("2026-10-31T12:00Z");
    await expect(
      billing.createPaymentObligation({
        userId: user,
        subscriptionId: o.subscriptionId,
        purpose: "FUNDED_UNLOCK",
        idempotencyKey: "unlock",
      }),
    ).rejects.toThrow("FUNDED_UNLOCK_NOT_ELIGIBLE");
    await expect(
      billing.createPaymentObligation({
        userId: user,
        subscriptionId: o.subscriptionId,
        purpose: "SUBSCRIPTION_RENEWAL",
        idempotencyKey: "late",
      }),
    ).rejects.toThrow("SUBSCRIPTION_RENEWAL_NOT_ELIGIBLE");
  });
  it.each([false, true])(
    "restores the same evaluation on a provider-valid late renewal, risk failed=%s",
    async (riskFailed) => {
      const o = await paid();
      clock.instant = new Date("2026-10-25T23:59Z");
      const renewal = await billing.createPaymentObligation({
        userId: user,
        subscriptionId: o.subscriptionId,
        purpose: "SUBSCRIPTION_RENEWAL",
        idempotencyKey: "late-valid",
      });
      const i = await invoice(renewal.obligationId);
      const before = await evidence(o.subscriptionId);
      if (riskFailed)
        await db.client.query("UPDATE trading_accounts SET status='FAILED' WHERE user_id=$1", [
          user,
        ]);
      clock.instant = new Date("2026-10-26T00:05Z");
      await billing.expireDueSubscriptions();
      await complete(i);
      expect(await billing.eligibility(user, o.subscriptionId)).toMatchObject({
        billingState: "PAID",
        billingEntitled: true,
        billingAndRiskStatusAllow: !riskFailed,
      });
      expect(
        (await db.client.query("SELECT id FROM challenges WHERE user_id=$1", [user])).rowCount,
      ).toBe(1);
      expect((await evidence(o.subscriptionId))?.journal).toEqual(before?.journal);
      await installOpenSession(clock.now());
      if (riskFailed)
        await expect(engineEntitlement(user)).rejects.toMatchObject({ code: "ACCOUNT_NOT_ACTIVE" });
      else await expect(engineEntitlement(user)).resolves.toBeUndefined();
    },
  );
  it("retains review when original provider validity is missing or exceeded", async () => {
    const o = await paid();
    clock.instant = new Date("2026-10-25T23:59Z");
    const renewal = await billing.createPaymentObligation({
      userId: user,
      subscriptionId: o.subscriptionId,
      purpose: "SUBSCRIPTION_RENEWAL",
      idempotencyKey: "too-late",
    });
    const i = await invoice(renewal.obligationId);
    clock.instant = new Date("2026-10-26T00:20Z");
    await complete({ ...i, expiresAt: new Date("2027-01-01") });
    expect(await billing.eligibility(user, o.subscriptionId)).toMatchObject({
      billingState: "PAYMENT_REVIEW",
      billingEntitled: false,
    });
    expect((await evidence(o.subscriptionId))?.periods).toBe(1);
  });
  it("carries the paid evaluation week into the existing funded workflow exactly once", async () => {
    const o = await paid();
    const account = await funded(o.subscriptionId);
    const first = await evidence(o.subscriptionId);
    expect(await billing.eligibility(user, o.subscriptionId)).toMatchObject({
      fundedAccountId: account.fundedAccountId,
      paidThrough: "2026-10-26T00:00:00.000Z",
      renewalAnchor: "2026-10-19T00:00:00.000Z",
    });
    await new DrizzleUniversalFundedService(db.client).ensureForApprovedChallenge(
      account.sourceChallengeId,
      clock.now(),
    );
    expect(await evidence(o.subscriptionId)).toEqual(first);
    expect(account.originalFundedSize).toBe("10000.00000000");
  });
  it.each(["2026-10-31T12:00Z", "2026-11-14T12:00Z"])(
    "uses one flat 3x unlock after missed weeks at %s",
    async (time) => {
      const affiliate = await code();
      const o = await paid(affiliate.value);
      const account = await funded(o.subscriptionId);
      const before = await evidence(o.subscriptionId);
      clock.instant = new Date(time);
      await billing.expireDueSubscriptions();
      expect(await billing.eligibility(user, o.subscriptionId)).toMatchObject({
        billingState: "FUNDED_LOCKED",
        billingEntitled: false,
      });
      const unlock = await billing.createPaymentObligation({
        userId: user,
        subscriptionId: o.subscriptionId,
        purpose: "FUNDED_UNLOCK",
        idempotencyKey: "unlock",
      });
      expect(unlock.amount).toBe("27.00000000");
      const i = await invoice(unlock.obligationId);
      await Promise.all([complete(i), complete(i)]);
      expect((await evidence(o.subscriptionId))?.accounts).toEqual(before?.accounts);
      expect((await evidence(o.subscriptionId))?.journal).toEqual(before?.journal);
      expect(
        (
          await db.client.query("SELECT status FROM funded_accounts WHERE id=$1", [
            account.fundedAccountId,
          ])
        ).rows[0]?.["status"],
      ).toBe("ACTIVE");
      const commission = (
        await db.client.query(
          "SELECT rate,basis,amount FROM weekly_affiliate_commissions WHERE obligation_id=$1",
          [unlock.obligationId],
        )
      ).rows[0];
      expect(commission).toEqual({
        rate: "10.00000000",
        basis: "9.00000000",
        amount: "0.90000000",
      });
      expect(await billing.eligibility(user, o.subscriptionId)).toMatchObject({
        billingEntitled: false,
      });
      clock.instant = new Date(unlock.periodStart);
      await installOpenSession(clock.now());
      await expect(engineEntitlement(user)).resolves.toBeUndefined();
      expect(await billing.eligibility(user, o.subscriptionId)).toMatchObject({
        billingEntitled: true,
      });
      clock.instant = new Date(time);
      await expect(
        billing.createPaymentObligation({
          userId: user,
          subscriptionId: o.subscriptionId,
          purpose: "SUBSCRIPTION_RENEWAL",
          idempotencyKey: "extra",
        }),
      ).rejects.toThrow("BILLING_PERIOD_ALREADY_PAID");
    },
  );
  it("waives an outstanding missed renewal when 3x unlock covers the upcoming week", async () => {
    const o = await paid();
    await funded(o.subscriptionId);
    clock.instant = new Date("2026-10-24T12:00Z");
    const missed = await billing.createPaymentObligation({
      userId: user,
      subscriptionId: o.subscriptionId,
      purpose: "SUBSCRIPTION_RENEWAL",
      idempotencyKey: "missed",
    });
    await invoice(missed.obligationId);
    clock.instant = new Date("2026-10-31T12:00Z");
    const unlock = await billing.createPaymentObligation({
      userId: user,
      subscriptionId: o.subscriptionId,
      purpose: "FUNDED_UNLOCK",
      idempotencyKey: "waive",
    });
    await complete(await invoice(unlock.obligationId));
    expect(
      (
        await db.client.query("SELECT state FROM billing_obligations WHERE id=$1", [
          missed.obligationId,
        ])
      ).rows[0]?.["state"],
    ).toBe("WAIVED");
    expect(
      (
        await db.client.query(
          "SELECT waived_from,period_start,amount FROM billing_obligations WHERE id=$1",
          [unlock.obligationId],
        )
      ).rows[0],
    ).toMatchObject({
      waived_from: new Date("2026-10-26T00:00Z"),
      period_start: new Date("2026-11-02T00:00Z"),
      amount: "27.00000000",
    });
    expect((await evidence(o.subscriptionId))?.periods).toBe(2);
  });
  it("rejects the old payment-purpose path even if subscription registration has not completed", async () => {
    const o = await purchase();
    const s = (
      await db.client.query<{ initial_checkout_id: string }>(
        "SELECT initial_checkout_id FROM weekly_subscriptions WHERE id=$1",
        [o.subscriptionId],
      )
    ).rows[0]!;
    const checkout = (
      await db.client.query<{ public_checkout_id: string }>(
        "SELECT public_checkout_id FROM challenge_checkouts WHERE id=$1",
        [s.initial_checkout_id],
      )
    ).rows[0]!;
    await expect(
      payments.reservePaymentIntent({
        id: randomUUID(),
        publicPaymentId: randomUUID(),
        publicCheckoutId: checkout.public_checkout_id,
        userId: user,
        idempotencyKey: randomUUID(),
        createdAt: clock.now(),
      }),
    ).rejects.toThrow("BILLING_PAYMENT_PURPOSE_REQUIRED");
    await expect(
      db.client.query(
        "INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,asset,status,provider,created_at,updated_at) VALUES($1,$2,$2,$3,'CHALLENGE_PURCHASE',$4,'CRYPTO','CREATED','PLISIO',$5,$5)",
        [randomUUID(), randomUUID(), user, s.initial_checkout_id, clock.now()],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
  it("pays first-ever 40%, sticky subsequent 10%, switches code without resetting first eligibility", async () => {
    const a = await code(),
      b = await code();
    const one = await paid(a.value);
    const two = await paid();
    const three = await paid(b.value);
    const four = await paid();
    const rows = await db.client.query(
      "SELECT o.id,c.affiliate_id,c.rate,c.amount FROM weekly_affiliate_commissions c JOIN billing_obligations o ON o.id=c.obligation_id WHERE o.id=ANY($1::uuid[])",
      [[one.obligationId, two.obligationId, three.obligationId, four.obligationId]],
    );
    for (const [id, affiliate, rate, amount] of [
      [one.obligationId, a.affiliate, "40.00000000", "3.60000000"],
      [two.obligationId, a.affiliate, "10.00000000", "0.90000000"],
      [three.obligationId, b.affiliate, "10.00000000", "0.90000000"],
      [four.obligationId, b.affiliate, "10.00000000", "0.90000000"],
    ])
      expect(rows.rows.find((row) => row["id"] === id)).toMatchObject({
        affiliate_id: affiliate,
        rate,
        amount,
      });
    clock.instant = new Date("2026-10-24T12:00Z");
    const renewal = await billing.createPaymentObligation({
      userId: user,
      subscriptionId: one.subscriptionId,
      purpose: "SUBSCRIPTION_RENEWAL",
      idempotencyKey: "sticky",
    });
    await complete(await invoice(renewal.obligationId));
    expect(
      (
        await db.client.query(
          "SELECT affiliate_id,rate FROM weekly_affiliate_commissions WHERE obligation_id=$1",
          [renewal.obligationId],
        )
      ).rows[0],
    ).toEqual({ affiliate_id: b.affiliate, rate: "10.00000000" });
  });
  it("serializes concurrent first purchases and creates no commission without an affiliate", async () => {
    const a = await code();
    const one = await purchase(a.value),
      two = await purchase(a.value);
    const i = await invoice(one.obligationId),
      j = await invoice(two.obligationId);
    await Promise.all([complete(i), complete(j)]);
    expect(
      (
        await db.client.query(
          "SELECT rate,count(*)::int AS count FROM weekly_affiliate_commissions WHERE obligation_id=ANY($1::uuid[]) GROUP BY rate ORDER BY rate",
          [[one.obligationId, two.obligationId]],
        )
      ).rows,
    ).toEqual([
      { rate: "10.00000000", count: 1 },
      { rate: "40.00000000", count: 1 },
    ]);
    user = await newUser();
    const none = await paid();
    expect((await evidence(none.subscriptionId))?.commissions).toBe(0);
    const attached = await paid(a.value);
    expect(
      (
        await db.client.query(
          "SELECT rate FROM weekly_affiliate_commissions WHERE obligation_id=$1",
          [attached.obligationId],
        )
      ).rows[0]?.["rate"],
    ).toBe("10.00000000");
  });
  it("rejects self-referral, invalid codes and cross-account payment ownership", async () => {
    const self = await code(user);
    await expect(purchase(self.value)).rejects.toThrow("AFFILIATE_SELF_REFERRAL");
    await expect(purchase("INVALID")).rejects.toThrow("AFFILIATE_CODE_INVALID");
    const o = await purchase();
    await expect(
      initiation.execute({
        userId: await newUser(),
        obligationId: o.obligationId,
        idempotencyKey: "steal",
      }),
    ).rejects.toThrow("BILLING_OBLIGATION_NOT_FOUND");
  });
  it("rejects wrong USD price or invoice family without granting entitlement", async () => {
    const o = await purchase();
    const i = await invoice(o.obligationId);
    await settlement.apply({
      invoice: { ...i, amount: "1", status: "completed" },
      trigger: "SCHEDULED",
    });
    expect((await evidence(o.subscriptionId))?.periods).toBe(0);
    const other = await purchase();
    const j = await invoice(other.obligationId);
    await expect(complete({ ...j, id: i.id })).rejects.toThrow();
    expect((await evidence(other.subscriptionId))?.periods).toBe(0);
  });
  it("keeps UTC week constraints exact through DST even with a non-UTC PostgreSQL session", async () => {
    const o = await paid();
    await withTransaction(db.client.pool, async (tx) => {
      await tx.query("SET LOCAL TIME ZONE 'America/New_York'", []);
      await tx.query(
        `INSERT INTO billing_obligations(id,subscription_id,purpose,period_start,period_end,deadline,amount,commission_basis,state,idempotency_key,created_at,updated_at) VALUES($1,$2,'SUBSCRIPTION_RENEWAL','2026-10-26T00:00:00Z','2026-11-02T00:00:00Z','2026-10-26T00:00:00Z',9,9,'DUE',$3,$4,$4)`,
        [randomUUID(), o.subscriptionId, randomUUID(), clock.now()],
      );
    });
    expect(
      (
        await db.client.query(
          "SELECT period_end-period_start AS duration FROM billing_obligations WHERE subscription_id=$1 AND purpose='SUBSCRIPTION_RENEWAL'",
          [o.subscriptionId],
        )
      ).rowCount,
    ).toBe(1);
  });
  it("makes invoice validity and paid evidence immutable", async () => {
    const o = await paid();
    await expect(
      db.client.query("UPDATE weekly_subscriptions SET paid_through=NULL WHERE id=$1", [
        o.subscriptionId,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      db.client.query("UPDATE billing_obligations SET amount=1 WHERE id=$1", [o.obligationId]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      db.client.query("DELETE FROM billing_periods WHERE subscription_id=$1", [o.subscriptionId]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      db.client.query("UPDATE weekly_subscriptions SET weekly_fee=1,unlock_fee=3 WHERE id=$1", [
        o.subscriptionId,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
  });
  it("rolls back payment, entitlement, commission and receipt together on a failed financial transaction", async () => {
    const a = await code();
    const o = await purchase(a.value);
    const i = await invoice(o.obligationId);
    await db.client.query(
      `CREATE FUNCTION public.billing_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.aggregate_id='${o.subscriptionId}'::uuid THEN RAISE EXCEPTION 'INJECTED_FAILURE'; END IF; RETURN NEW; END $$; CREATE TRIGGER billing_test_fail BEFORE INSERT ON outbox_messages FOR EACH ROW EXECUTE FUNCTION public.billing_test_fail()`,
      [],
    );
    try {
      await expect(complete(i)).rejects.toThrow("INJECTED_FAILURE");
      expect((await evidence(o.subscriptionId))?.periods).toBe(0);
      expect((await evidence(o.subscriptionId))?.commissions).toBe(0);
      expect((await payments.getPaymentByPublicId(i.orderId!)).status).toBe("AWAITING_PAYMENT");
    } finally {
      await db.client.query(
        "DROP TRIGGER billing_test_fail ON outbox_messages; DROP FUNCTION public.billing_test_fail()",
        [],
      );
    }
    await complete(i);
    expect((await evidence(o.subscriptionId))?.periods).toBe(1);
  });
  it("preserves pending payouts while rejecting new weekday and billing-locked requests", async () => {
    process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"] = Buffer.from(
      Array.from({ length: 32 }, (_, index) => index + 101),
    ).toString("base64");
    const o = await paid();
    const account = await funded(o.subscriptionId);
    const trading = account.tradingAccountId!;
    await queryBalanceFixture(
      db,
      trading,
      "UPDATE trading_accounts SET balance=10300,equity_snapshot=10300 WHERE id=$1",
      [trading],
    );
    const payouts = new DrizzleUniversalPayoutService(db.client);
    const request = (key: string) =>
      payouts.request({
        userId: user,
        fundedAccountId: account.fundedAccountId,
        requestedAmount: "200.00000000",
        destination: {
          asset: "USDT",
          network: "TRON_TRC20",
          wallet: "billing-wallet-12345",
          confirmWallet: "billing-wallet-12345",
        },
        idempotencyKey: key,
        passwordReentryVerified: true,
        requestedAt: clock.now(),
      });
    clock.instant = new Date("2026-10-24T12:00Z");
    const first = await request("billing-payout");
    expect(first).toMatchObject({
      splitTraderPct: "60.00000000",
      traderNetAmount: "120.00000000",
      firmShare: "80.00000000",
    });
    clock.instant = new Date("2026-10-26T00:00Z");
    expect((await request("billing-payout")).id).toBe(first.id);
    await expect(request("weekday-new")).rejects.toThrow("BILLING_PAYMENT_WINDOW_CLOSED");
    clock.instant = new Date("2026-10-31T12:00Z");
    await billing.expireDueSubscriptions();
    await expect(request("locked-new")).rejects.toThrow("PAYOUT_BILLING_LOCKED");
    expect((await payouts.listForTrader(user))[0]?.status).toBe("REQUESTED");
    expect(
      (
        await db.client.query("SELECT starting_balance,balance FROM trading_accounts WHERE id=$1", [
          trading,
        ])
      ).rows[0],
    ).toEqual({ starting_balance: "10000.00000000", balance: "10300.00000000" });
  });
  it("records an unexpected provider reversal once and blocks billing without erasing financial history", async () => {
    const a = await code();
    const o = await paid(a.value);
    const before = await evidence(o.subscriptionId);
    const p = (
      await db.client.query<{ public_payment_id: string; provider_reference: string }>(
        "SELECT public_payment_id,provider_reference FROM payments WHERE billing_obligation_id=$1",
        [o.obligationId],
      )
    ).rows[0]!;
    const i = await provider.getInvoice(p.provider_reference);
    await settlement.apply({ invoice: { ...i, status: "refunded" }, trigger: "SCHEDULED" });
    await settlement.apply({ invoice: { ...i, status: "refunded" }, trigger: "SCHEDULED" });
    expect(await billing.eligibility(user, o.subscriptionId)).toMatchObject({
      billingState: "PAYMENT_REVIEW",
      billingEntitled: false,
    });
    expect(await evidence(o.subscriptionId)).toEqual(before);
    expect(
      (
        await db.client.query("SELECT id FROM ledger_transactions WHERE idempotency_key=$1", [
          `weekly-correction:${(await payments.getPaymentByPublicId(p.public_payment_id)).id}`,
        ])
      ).rowCount,
    ).toBe(1);
    expect((await payments.getPaymentByPublicId(p.public_payment_id)).status).toBe("MANUAL_REVIEW");
  });
  it("coalesces concurrent initial checkout requests with one obligation and refuses a reused payload", async () => {
    const a = await code(),
      b = await code();
    const key = randomUUID();
    const [first, second] = await Promise.all([purchase(a.value, key), purchase(a.value, key)]);
    expect(first).toEqual(second);
    await expect(purchase(b.value, key)).rejects.toThrow();
    expect(
      (await db.client.query("SELECT id FROM weekly_subscriptions WHERE user_id=$1", [user]))
        .rowCount,
    ).toBe(1);
  });
  it("keeps the trading root before funded/subscription locks after an instance ends", async () => {
    const o = await paid();
    const account = await funded(o.subscriptionId);
    await db.client.query("UPDATE trading_accounts SET status='FAILED' WHERE id=$1", [
      account.tradingAccountId,
    ]);
    await db.client.query(
      "UPDATE funded_account_instances SET status='FAILED',ended_at=$2 WHERE funded_account_id=$1",
      [account.fundedAccountId, clock.now()],
    );
    await db.client.query("UPDATE funded_accounts SET status='FAILED' WHERE id=$1", [
      account.fundedAccountId,
    ]);
    const holder = await db.client.pool.connect(),
      probe = await db.client.pool.connect();
    let running: ReturnType<WeeklyBillingService["eligibility"]> | undefined;
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
        account.tradingAccountId,
      ]);
      running = billing.eligibility(user, o.subscriptionId);
      let observed = false;
      for (let count = 0; count < 100; count++) {
        const waiting = await db.client.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%trading_accounts%FOR UPDATE%'",
          [],
        );
        if (waiting.rowCount) {
          observed = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(observed).toBe(true);
      await probe.query("BEGIN");
      await probe.query("SELECT id FROM funded_accounts WHERE id=$1 FOR UPDATE NOWAIT", [
        account.fundedAccountId,
      ]);
      await probe.query(
        "SELECT id FROM funded_account_instances WHERE funded_account_id=$1 FOR UPDATE NOWAIT",
        [account.fundedAccountId],
      );
      await probe.query("SELECT id FROM weekly_subscriptions WHERE id=$1 FOR UPDATE NOWAIT", [
        o.subscriptionId,
      ]);
      await probe.query("ROLLBACK");
      await holder.query("COMMIT");
      expect(await running).toMatchObject({
        independentRiskStatus: "FAILED",
        billingAndRiskStatusAllow: false,
      });
      const replay = await new DrizzleUniversalFundedService(db.client).ensureForApprovedChallenge(
        account.sourceChallengeId,
        clock.now(),
      );
      expect(replay.status).toBe("FAILED");
    } finally {
      await Promise.allSettled([holder.query("ROLLBACK"), probe.query("ROLLBACK")]);
      if (running) await Promise.allSettled([running]);
      holder.release();
      probe.release();
    }
  });
  it("does not lock subscription children before the financial account", async () => {
    const o = await paid();
    const account = await funded(o.subscriptionId);
    clock.instant = new Date("2026-10-31T12:00Z");
    const unlock = await billing.createPaymentObligation({
      userId: user,
      subscriptionId: o.subscriptionId,
      purpose: "FUNDED_UNLOCK",
      idempotencyKey: "lock",
    });
    const i = await invoice(unlock.obligationId);
    const holder = await db.client.pool.connect(),
      probe = await db.client.pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
        account.tradingAccountId,
      ]);
      const running = complete(i);
      let observed = false;
      for (let count = 0; count < 100; count++) {
        const waiting = await db.client.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%trading_accounts%FOR UPDATE%'",
          [],
        );
        if (waiting.rowCount) {
          observed = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(observed).toBe(true);
      await probe.query("BEGIN");
      await probe.query("SELECT id FROM weekly_subscriptions WHERE id=$1 FOR UPDATE NOWAIT", [
        o.subscriptionId,
      ]);
      await probe.query("SELECT id FROM billing_obligations WHERE id=$1 FOR UPDATE NOWAIT", [
        unlock.obligationId,
      ]);
      await probe.query("ROLLBACK");
      await holder.query("COMMIT");
      await running;
    } finally {
      await Promise.allSettled([holder.query("ROLLBACK"), probe.query("ROLLBACK")]);
      holder.release();
      probe.release();
    }
  });
});
