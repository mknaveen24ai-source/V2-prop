import { NowPaymentsTestRig, testPaymentPolicy } from "../commerce/testing/nowpayments-test-rig.js";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { MockPaymentProvider } from "@propfirm/providers";
import { WeeklyBillingCalendar } from "@propfirm/shared/time";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { CreateChallengeUseCase } from "../challenges/application/index.js";
import {
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeRiskBootstrap,
  UtcEvaluationTradingDay,
} from "../challenges/infrastructure/index.js";
import { CreateChallengeOrderUseCase } from "../commerce/application/create-challenge-order.js";
import { FulfillPaidChallengeOrderUseCase } from "../commerce/application/fulfill-paid-challenge-order.js";
import { DrizzleCommercePersistence } from "../commerce/infrastructure/drizzle-commerce-persistence.js";
import { DrizzleActiveChallengeRuleResolver } from "../commerce/infrastructure/drizzle-active-challenge-rule-resolver.js";
import { DrizzlePaymentPersistence } from "../commerce/infrastructure/drizzle-payment-persistence.js";
import { CouponService } from "../coupons/coupon-service.js";
import { WeeklyBillingService } from "../billing/weekly-billing-service.js";
import { InitiateBillingPayment } from "../billing/initiate-billing-payment.js";
import { AdminAnalyticsService } from "./admin-analytics.service.js";
import { AdminInsightsService } from "./admin-insights.service.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);
let purchaseAt: Date;
const clock = { now: () => new Date(purchaseAt) };

describe("current weekly tier analytics against isolated PostgreSQL", () => {
  let db: IsolatedTestDatabase;
  let insights: AdminInsightsService;
  let billing: WeeklyBillingService;
  let payments: DrizzlePaymentPersistence;
  let provider: MockPaymentProvider;
  let initiation: InitiateBillingPayment;
  let settlement: NowPaymentsTestRig;
  let productId: string;
  let display = 920000;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    const active = (
      await db.client.query<{ effective_at: Date }>(
        "SELECT effective_at FROM challenge_model_rule_versions WHERE status='ACTIVE' AND rule_version=4",
        [],
      )
    ).rows[0]!;
    purchaseAt = new Date(active.effective_at);
    purchaseAt.setUTCDate(purchaseAt.getUTCDate() + ((6 - purchaseAt.getUTCDay() + 7) % 7 || 7));
    purchaseAt.setUTCHours(12, 0, 0, 0);
    expect(purchaseAt.getTime()).toBeGreaterThan(active.effective_at.getTime());
    await setDatabaseRiskClock(db, clock.now());
    await db.client.query(
      "INSERT INTO display_id_counters(namespace,next_value,updated_at) VALUES('CHALLENGE_1S',920000,$1),('FUNDED',920000,$1) ON CONFLICT(namespace) DO NOTHING",
      [clock.now()],
    );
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
    billing = new WeeklyBillingService(db.client, new WeeklyBillingCalendar(clock), orders);
    payments = new DrizzlePaymentPersistence(db.client, billing);
    provider = new MockPaymentProvider({ clock });
    initiation = new InitiateBillingPayment(billing, payments, provider, testPaymentPolicy());
    settlement = new NowPaymentsTestRig({
      persistence: payments,
      provider,
      fulfillment: new FulfillPaidChallengeOrderUseCase(commerce, creation, clock),
      clock: clock,
      billing: billing,
    });
    insights = new AdminInsightsService({ database: db.client } as unknown as RuntimeClients);
    productId = (
      await db.client.query<{ id: string }>(
        "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND account_size=10000 AND status='ACTIVE'",
        [],
      )
    ).rows[0]!.id;
  }, 30000);

  // Retain this factory-created database in the disposable task container for review.
  afterAll(async () => {
    if (db) await db.close();
  });

  beforeEach(() => {
    // Coupon creation reads Date directly; leave asynchronous timers running normally.
    vi.setSystemTime(clock.now());
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function customer() {
    const id = randomUUID();
    await db.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,$2,$3,$3,'ACTIVE',$4,$4)",
      [id, display++, `${id}@weekly-analytics.test`, clock.now()],
    );
    return id;
  }

  async function purchase(discount?: string) {
    const userId = await customer();
    let couponCode: string | undefined;
    if (discount !== undefined) {
      const adminId = randomUUID();
      await db.client.query(
        "INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at) VALUES($1,$2,$2,'Weekly analytics fixture','SUPER_ADMIN','ACTIVE',$3,$3)",
        [adminId, `${adminId}@weekly-analytics.test`, clock.now()],
      );
      const campaign = await new CouponService(db.client).write(
        {
          code: `WEEKLY${display++}`,
          campaignName: "Weekly analytics fixture",
          description: "Task-isolated synthetic test",
          discountType: "PERCENTAGE",
          discountValue: discount,
          active: true,
          draft: false,
          weeklyPeriodStart: new WeeklyBillingCalendar(clock).upcomingPeriod().start.toISOString(),
          startsAt: new Date(clock.now().getTime() - 12 * 60 * 60_000).toISOString(),
          expiresAt: new WeeklyBillingCalendar(clock).upcomingPeriod().deadline.toISOString(),
          globalUsageLimit: 1,
          budget: null,
          terms: {
            productIds: [productId],
            accountSizes: [],
            allActiveProducts: false,
            purposes: ["SUBSCRIPTION_PURCHASE"],
            firstPurchaseOnly: false,
            customerIds: [],
          },
          reason: "Verify current weekly analytics consideration",
        },
        adminId,
        true,
      );
      couponCode = campaign.code_display;
    }
    const obligation = await billing.purchase({
      userId,
      productId,
      idempotencyKey: randomUUID(),
      ...(couponCode === undefined ? {} : { couponCode }),
    });
    return { userId, obligation };
  }

  async function pay(input: Awaited<ReturnType<typeof purchase>>) {
    const initiated = await initiation.execute({
      userId: input.userId,
      obligationId: input.obligation.obligationId,
      idempotencyKey: randomUUID(),
    });
    const payment = await payments.getPaymentByPublicId(initiated.paymentId);
    const invoice = await provider.getInvoice(payment.providerReference!);
    await settlement.apply({
      invoice: { ...invoice, status: "completed", receivedAmount: "0.001" },
      trigger: "SCHEDULED",
    });
  }

  it("returns exactly five current weekly tiers with no retired models or SKUs after fresh initialization", async () => {
    const result = await insights.weeklyTiers();
    expect(result.items.map((item) => [item.accountSize, item.basePrice])).toEqual([
      ["10000.00000000", "9.00000000"],
      ["25000.00000000", "19.00000000"],
      ["50000.00000000", "29.00000000"],
      ["100000.00000000", "49.00000000"],
      ["200000.00000000", "99.00000000"],
    ]);
    expect(result.items.every((item) => item.modelCode === "PROP_VENTURAS_ONE_STEP")).toBe(true);
    expect(result.items.every((item) => item.purchases === 0 && item.revenue === "0")).toBe(true);
    // Migration 0064 stages an inert Two-Step catalog (INACTIVE model, five INACTIVE products). It is not
    // a retired model: the current catalog is exactly one ACTIVE model with five ACTIVE weekly products.
    const inventory = (
      await db.client.query<{
        active_models: string;
        active_products: string;
        legacy: string;
        inert_two_step: string;
      }>(
        `SELECT (SELECT COUNT(*)::text FROM challenge_models WHERE status='ACTIVE') AS active_models,
                (SELECT COUNT(*)::text FROM challenge_products WHERE status='ACTIVE' AND billing_kind='WEEKLY') AS active_products,
                (SELECT COUNT(*)::text FROM challenge_products
                  WHERE billing_kind<>'WEEKLY' OR (status<>'ACTIVE' AND challenge_type<>'TWO_STEP')) AS legacy,
                (SELECT COUNT(*)::text FROM challenge_products
                  WHERE status='INACTIVE' AND challenge_type='TWO_STEP') AS inert_two_step`,
        [],
      )
    ).rows[0];
    expect(inventory).toEqual({
      active_models: "1",
      active_products: "5",
      legacy: "0",
      inert_two_step: "5",
    });
    const analytics = await new AdminAnalyticsService({
      database: db.client,
    } as unknown as RuntimeClients).read({}, clock.now());
    expect(analytics.groups.some((group) => String(group.id) === "AXIS")).toBe(false);
    const metrics = analytics.groups.flatMap((group) => group.metrics);
    expect(metrics.filter((metric) => /^funded_\d+k_accounts$/.test(metric.id))).toHaveLength(5);
  });

  it("counts settled initial purchases once, uses discounted consideration and excludes unpaid obligations", async () => {
    await purchase();
    const paid = await purchase();
    const discounted = await purchase("25");
    await pay(paid);
    await pay(paid);
    await pay(discounted);
    const tier = (await insights.weeklyTiers()).items[0]!;
    expect(tier).toMatchObject({ purchases: 2, revenue: "15.75000000", active: 2 });
  });

  it("counts a free coupon grant as a purchase with zero cash and no payment fabrication", async () => {
    const free = await purchase("100");
    expect(free.obligation).toMatchObject({ state: "PROMOTED", amount: "0.00000000" });
    const tier = (await insights.weeklyTiers()).items[0]!;
    expect(tier).toMatchObject({ purchases: 3, revenue: "15.75000000", active: 3 });
    expect(
      (
        await db.client.query("SELECT id FROM payments WHERE billing_obligation_id=$1", [
          free.obligation.obligationId,
        ])
      ).rows,
    ).toHaveLength(0);
  });
});
