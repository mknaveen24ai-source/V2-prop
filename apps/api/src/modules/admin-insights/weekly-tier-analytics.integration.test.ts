import { NowPaymentsTestRig, testPaymentPolicy } from "../commerce/testing/nowpayments-test-rig.js";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { MockPaymentProvider } from "@propfirm/providers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { SubscriptionPriceService } from "../billing/subscription-price-service.js";
import { deployRollingCatalog } from "../commerce/testing/payment-test-database.js";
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
import { CouponService, type RollingCouponWrite } from "../coupons/coupon-service.js";
import { ALLOW_ALL_ELIGIBILITY } from "../billing/billing-port.js";
import { BillingRouter } from "../billing/billing-router.js";
import { LegacyBillingRetirement } from "../billing/legacy-billing-retirement.js";
import { RollingBillingService } from "../billing/rolling-billing-service.js";
import { InitiateBillingPayment } from "../billing/initiate-billing-payment.js";
import { AdminAnalyticsService } from "./admin-analytics.service.js";
import { AdminInsightsService } from "./admin-insights.service.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);
const clock = { now: () => new Date() };

describe("current weekly tier analytics against isolated PostgreSQL", () => {
  let db: IsolatedTestDatabase;
  let insights: AdminInsightsService;
  let billing: RollingBillingService;
  let payments: DrizzlePaymentPersistence;
  let provider: MockPaymentProvider;
  let initiation: InitiateBillingPayment;
  let settlement: NowPaymentsTestRig;
  let productId: string;
  let twoStepProductId: string;
  let display = 920000;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    // The catalog a normal deploy produces (P0-8): the bootstrap retires 9..99 and sells the rolling prices.
    await deployRollingCatalog(db);
    await db.client.query(
      "UPDATE challenge_model_rule_versions SET effective_at=$1 WHERE status='ACTIVE'",
      [new Date("2026-01-01T00:00:00Z")],
    );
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
    const fulfillment = new FulfillPaidChallengeOrderUseCase(commerce, creation, clock);
    billing = new RollingBillingService({
      database: db.client,
      clock,
      orders,
      fulfillment,
      eligibility: ALLOW_ALL_ELIGIBILITY,
    });
    const router = new BillingRouter(new LegacyBillingRetirement(db.client, clock), billing);
    payments = new DrizzlePaymentPersistence(db.client, router);
    provider = new MockPaymentProvider({ clock });
    initiation = new InitiateBillingPayment(router, payments, provider, testPaymentPolicy());
    settlement = new NowPaymentsTestRig({
      persistence: payments,
      provider,
      fulfillment,
      clock: clock,
      billing: router,
    });
    insights = new AdminInsightsService({ database: db.client } as unknown as RuntimeClients);
    const find = async (plan: string) =>
      (
        await db.client.query<{ id: string }>(
          "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND challenge_type=$1 AND account_size=10000 AND status='ACTIVE'",
          [plan],
        )
      ).rows[0]!.id;
    productId = await find("ONE_STEP");
    twoStepProductId = await find("TWO_STEP");
  }, 30000);

  // Retain this factory-created database in the disposable task container for review.
  afterAll(async () => {
    if (db) await db.close();
  });

  async function customer() {
    const id = randomUUID();
    await db.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,$2,$3,$3,'ACTIVE',$4,$4)",
      [id, display++, `${id}@weekly-analytics.test`, clock.now()],
    );
    return id;
  }

  async function purchase(discount?: string, targetProductId = productId) {
    const userId = await customer();
    let couponCode: string | undefined;
    if (discount !== undefined) {
      const adminId = randomUUID();
      await db.client.query(
        "INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at) VALUES($1,$2,$2,'Weekly analytics fixture','SUPER_ADMIN','ACTIVE',$3,$3)",
        [adminId, `${adminId}@weekly-analytics.test`, clock.now()],
      );
      const input: RollingCouponWrite = {
        code: `WEEKLY${display++}`,
        campaignName: "Weekly analytics fixture",
        description: "Task-isolated synthetic test",
        discountType: "PERCENTAGE",
        discountValue: discount,
        active: true,
        draft: false,
        startsAt: new Date(clock.now().getTime() - 12 * 60 * 60_000).toISOString(),
        expiresAt: new Date(clock.now().getTime() + 24 * 60 * 60_000).toISOString(),
        globalUsageLimit: 1,
        budget: null,
        terms: {
          productIds: [targetProductId],
          accountSizes: [],
          allActiveProducts: false,
          purposes: ["SUBSCRIPTION_PURCHASE"],
          firstPurchaseOnly: false,
          customerIds: [],
        },
        reason: "Verify current weekly analytics consideration",
      };
      const campaign = await new CouponService(db.client).writeRolling(input, adminId, true);
      couponCode = campaign.code_display;
    }
    const result = await billing.issue({
      userId,
      kind: "PURCHASE",
      productId: targetProductId,
      weeks: 1,
      idempotencyKey: randomUUID(),
      ...(couponCode === undefined ? {} : { couponCode }),
    });
    if (result.outcome !== "ISSUED") throw new Error("TEST_PURCHASE_NOT_ISSUED");
    const obligation = result.obligation;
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

  const APPROVED = {
    ONE_STEP: ["14.99", "29.99", "49.99", "69.99", "119.99"],
    TWO_STEP: ["11.99", "23.99", "39.99", "55.99", "95.99"],
  } as const;
  const SIZES = ["10000", "25000", "50000", "100000", "200000"];

  it("lists every ACTIVE weekly product of both plans at the published price on a deployed catalog", async () => {
    const result = await insights.weeklyTiers();
    expect(result.items).toHaveLength(10);
    expect(result.items.map((item) => [item.stepType, item.accountSize, item.weeklyPrice])).toEqual(
      (["ONE_STEP", "TWO_STEP"] as const).flatMap((plan) =>
        SIZES.map((size, index) => [plan, `${size}.00000000`, `${APPROVED[plan][index]}000000`]),
      ),
    );
    expect(
      result.items.every(
        (item) => item.purchases === 0 && item.revenue === "0" && item.status === "ACTIVE",
      ),
    ).toBe(true);
    expect(result.items.slice(0, 5).every((i) => i.modelCode === "PROP_VENTURAS_ONE_STEP")).toBe(
      true,
    );
    expect(result.items.slice(5).every((i) => i.modelCode === "PROP_VENTURAS_TWO_STEP")).toBe(true);
    // E: the retired 9..99 One-Step rows exist but are not listed.
    const retired = await db.client.query<{ n: string }>(
      "SELECT COUNT(*)::text AS n FROM challenge_products WHERE billing_kind='WEEKLY' AND status='RETIRED' AND base_price IN (9,19,29,49,99)",
      [],
    );
    expect(Number(retired.rows[0]!.n)).toBeGreaterThan(0);
    expect(
      result.items.some((item) => ["9.00000000", "99.00000000"].includes(item.basePrice)),
    ).toBe(false);
    const inventory = (
      await db.client.query<{ active_models: string; active_products: string; legacy: string }>(
        `SELECT (SELECT COUNT(*)::text FROM challenge_models WHERE status='ACTIVE') AS active_models,
                (SELECT COUNT(*)::text FROM challenge_products WHERE status='ACTIVE' AND billing_kind='WEEKLY') AS active_products,
                (SELECT COUNT(*)::text FROM challenge_products
                  WHERE billing_kind<>'WEEKLY' OR (status='ACTIVE' AND base_price IN (9,19,29,49,99))) AS legacy`,
        [],
      )
    ).rows[0];
    expect(inventory).toEqual({ active_models: "2", active_products: "10", legacy: "0" });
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
    // Rolling unit price 14.99 (one week): one full payment plus a 25% discounted one (11.2425).
    const tier = (await insights.weeklyTiers()).items[0]!;
    expect(tier).toMatchObject({ purchases: 2, revenue: "26.23250000", active: 2 });
  });

  it("counts a free coupon grant as a purchase with zero cash and no payment fabrication", async () => {
    const free = await purchase("100");
    expect(free.obligation).toMatchObject({ state: "PROMOTED", amount: "0.00000000" });
    const tier = (await insights.weeklyTiers()).items[0]!;
    expect(tier).toMatchObject({ purchases: 3, revenue: "26.23250000", active: 3 });
    expect(
      (
        await db.client.query("SELECT id FROM payments WHERE billing_obligation_id=$1", [
          free.obligation.obligationId,
        ])
      ).rows,
    ).toHaveLength(0);
  });

  it("counts a Two-Step purchase on the Two-Step row only", async () => {
    const two = await purchase(undefined, twoStepProductId);
    await pay(two);
    const items = (await insights.weeklyTiers()).items;
    const one = items.find((i) => i.stepType === "ONE_STEP" && i.accountSize === "10000.00000000")!;
    const twoRow = items.find(
      (i) => i.stepType === "TWO_STEP" && i.accountSize === "10000.00000000",
    )!;
    expect(twoRow).toMatchObject({ purchases: 1, revenue: "11.99000000", active: 1 });
    expect(one).toMatchObject({ purchases: 3, revenue: "26.23250000" });
  });

  it("shows the published version 2 price for a plan and size and still lists the row", async () => {
    const adminId = randomUUID();
    await db.client.query(
      "INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at) VALUES($1,$2,$2,'Weekly analytics fixture','SUPER_ADMIN','ACTIVE',$3,$3)",
      [adminId, `${adminId}@weekly-analytics.test`, clock.now()],
    );
    await new SubscriptionPriceService(db.client).publish(adminId, {
      plan: "TWO_STEP",
      size: "25000",
      unitPrice: "21.50000000",
      reason: "P0-8 weekly tier price version 2",
      expectedVersion: 1,
    });
    const items = (await insights.weeklyTiers()).items;
    expect(items).toHaveLength(10);
    const row = items.find((i) => i.stepType === "TWO_STEP" && i.accountSize === "25000.00000000")!;
    expect(row.weeklyPrice).toBe("21.50000000");
    expect(row.basePrice).toBe("23.99000000");
    expect(
      items.find((i) => i.stepType === "ONE_STEP" && i.accountSize === "25000.00000000")!
        .weeklyPrice,
    ).toBe("29.99000000");
  });
});
