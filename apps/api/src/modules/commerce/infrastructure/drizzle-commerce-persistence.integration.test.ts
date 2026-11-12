import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import type { ChallengeProductId, UserId } from "@propfirm/contracts/ids";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
  withLegacyHistoryFixture,
} from "@propfirm/database/test-utils";
import type { Clock } from "@propfirm/shared/time";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CreateChallengeUseCase,
  type BrokerTradingDayPort,
  type ChallengeRiskBootstrapPort,
  type IdGenerator,
} from "../../challenges/application/index.js";
import {
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeRiskBootstrap,
} from "../../challenges/infrastructure/index.js";
import {
  CreateChallengeOrderUseCase,
  FulfillPaidChallengeOrderUseCase,
} from "../application/index.js";
import { DrizzleActiveChallengeRuleResolver } from "./drizzle-active-challenge-rule-resolver.js";
import { deployRollingCatalog } from "../testing/payment-test-database.js";
import { DrizzleCommercePersistence } from "./drizzle-commerce-persistence.js";

const USER_ID = "50000000-0000-4000-8000-000000000001" as UserId;
const SECOND_USER_ID = "50000000-0000-4000-8000-000000000002" as UserId;
const ADMIN_ID = "50000000-0000-4000-8000-000000000003";
/** The deployed ACTIVE One-Step 10000 product (P0-7), read after the catalog flip in `beforeEach`. */
let PRODUCT_ID: ChallengeProductId;
const NOW = new Date("2026-08-31T10:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

class FixedClock implements Clock {
  now(): Date {
    return new Date(NOW);
  }
}

class RandomIds implements IdGenerator {
  generate(): string {
    return randomUUID();
  }
}

class FixedBrokerDay implements BrokerTradingDayPort {
  forInstant(): Promise<string> {
    return Promise.resolve("2026-08-31");
  }
}

class FailingBootstrap implements ChallengeRiskBootstrapPort {
  bootstrap(): Promise<void> {
    return Promise.reject(new Error("forced bootstrap failure"));
  }
}

class FailingBootstrapOnCall implements ChallengeRiskBootstrapPort {
  private calls = 0;

  constructor(private readonly failingCall: number) {}

  bootstrap(): Promise<void> {
    this.calls += 1;
    return this.calls === this.failingCall
      ? Promise.reject(new Error(`forced bootstrap failure on child ${this.failingCall}`))
      : Promise.resolve();
  }
}

interface Counts extends Record<string, unknown> {
  readonly affiliate_attributions: number;
  readonly affiliate_commissions: number;
  readonly challenges: number;
  readonly challenge_phases: number;
  readonly challenge_phase_attempts: number;
  readonly checkouts: number;
  readonly coupon_redemptions: number;
  readonly ledger_entries: number;
  readonly ledger_transactions: number;
  readonly orders: number;
  readonly outbox_messages: number;
  readonly payments: number;
  readonly trading_accounts: number;
}

describe("Day 17 Commerce persistence against PostgreSQL", () => {
  let testDatabase: IsolatedTestDatabase;
  beforeEach(async () => {
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    // The deployed catalog (P0-7): production never sells from the pre-flip 9..99 rows.
    await deployRollingCatalog(testDatabase);
    PRODUCT_ID = (
      await testDatabase.client.query<{ id: string }>(
        "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND challenge_type='ONE_STEP' AND account_size=10000 AND status='ACTIVE'",
        [],
      )
    ).rows[0]!.id as ChallengeProductId;
    // A fresh factory database per scenario preserves immutable evidence without
    // TRUNCATE, trigger bypasses or deleting unrelated fixtures.
    await testDatabase.client.query(
      "UPDATE challenge_model_rule_versions SET effective_at=$1 WHERE status='ACTIVE'",
      [NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO users
         (id, display_number, email_normalized, email_original, status, created_at, updated_at)
       VALUES ($1, 170001, 'day17@example.test', 'Day17@example.test', 'ACTIVE', $3, $3),
              ($2, 170002, 'day17-second@example.test', 'Day17-Second@example.test', 'ACTIVE', $3, $3)`,
      [USER_ID, SECOND_USER_ID, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO admin_identities
         (id, email_normalized, email_original, display_name, role, status, created_at, updated_at)
       VALUES ($1, 'day17-admin@example.test', 'Day17-Admin@example.test', 'Day 17 Admin',
               'SUPER_ADMIN', 'ACTIVE', $2, $2)`,
      [ADMIN_ID, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO display_id_counters (namespace, next_value, updated_at)
       VALUES ('CHALLENGE_1S', 1701, $1) ON CONFLICT (namespace) DO NOTHING`,
      [NOW],
    );
  });

  afterEach(async () => {
    if (testDatabase !== undefined) await testDatabase.close();
  });

  function useCases(bootstrap: ChallengeRiskBootstrapPort = new DrizzleChallengeRiskBootstrap()) {
    const lifecycle = new DrizzleChallengeLifecyclePersistence(testDatabase.client);
    const challenge = new CreateChallengeUseCase(
      lifecycle,
      bootstrap,
      new FixedBrokerDay(),
      new FixedClock(),
      new RandomIds(),
    );
    const commerce = new DrizzleCommercePersistence(testDatabase.client);
    return {
      checkout: new CreateChallengeOrderUseCase(
        commerce,
        challenge,
        new DrizzleActiveChallengeRuleResolver(testDatabase.client),
        new FixedClock(),
        new RandomIds(),
      ),
      fulfill: new FulfillPaidChallengeOrderUseCase(commerce, challenge, new FixedClock()),
    };
  }

  async function seedCoupon(
    options: {
      code?: string;
      discountType?: "PERCENTAGE" | "FIXED";
      discountValue?: string;
      reusePolicy?: "ONE_TIME_PER_USER" | "REUSABLE";
      globalUsageLimit?: bigint | null;
      usageCount?: bigint;
    } = {},
  ) {
    const id = randomUUID();
    const code = options.code ?? "WELCOME100";
    await testDatabase.client.query(
      `INSERT INTO coupons
         (id, code_normalized, code_display, discount_type, discount_value,
          minimum_purchase_amount, active, starts_at, expires_at, global_usage_limit,
          usage_count, reuse_policy, created_by_admin_id, created_at, updated_at, version)
       VALUES ($1, $2, $2, $3, $4, 1, true, $5, NULL, $6, $7, $8, $9, $5, $5, 0)`,
      [
        id,
        code,
        options.discountType ?? "PERCENTAGE",
        options.discountValue ?? "100",
        NOW,
        options.globalUsageLimit ?? null,
        options.usageCount ?? 0n,
        options.reusePolicy ?? "REUSABLE",
        ADMIN_ID,
      ],
    );
    await testDatabase.client.query(
      "INSERT INTO coupon_challenge_types (coupon_id, challenge_type) VALUES ($1, 'ONE_STEP')",
      [id],
    );
    await testDatabase.client.query(
      "INSERT INTO coupon_account_sizes (coupon_id, account_size) VALUES ($1, 10000)",
      [id],
    );
    return id;
  }

  async function seedAffiliate() {
    const affiliateId = randomUUID();
    const codeId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO affiliate_profiles
         (id, user_id, status, qualifying_purchase_count_projection, created_at, updated_at, version)
       VALUES ($1, $2, 'ACTIVE', 0, $3, $3, 0)`,
      [affiliateId, USER_ID, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO affiliate_codes
         (id, affiliate_id, code_normalized, code_display, code_source, status,
          created_at, updated_at, version)
       VALUES ($1, $2, 'SELFREF', 'SelfRef', 'CUSTOM', 'ACTIVE', $3, $3, 0)`,
      [codeId, affiliateId, NOW],
    );
    return { affiliateId, codeId };
  }

  async function counts(): Promise<Counts> {
    const result = await testDatabase.client.query<Counts>(
      `SELECT
         (SELECT COUNT(*)::int FROM challenge_orders) AS orders,
         (SELECT COUNT(*)::int FROM challenge_checkouts) AS checkouts,
         (SELECT COUNT(*)::int FROM coupon_redemptions) AS coupon_redemptions,
         (SELECT COUNT(*)::int FROM affiliate_attributions) AS affiliate_attributions,
         (SELECT COUNT(*)::int FROM affiliate_commissions) AS affiliate_commissions,
         (SELECT COUNT(*)::int FROM challenges) AS challenges,
         (SELECT COUNT(*)::int FROM challenge_phases) AS challenge_phases,
         (SELECT COUNT(*)::int FROM challenge_phase_attempts) AS challenge_phase_attempts,
         (SELECT COUNT(*)::int FROM trading_accounts) AS trading_accounts,
         (SELECT COUNT(*)::int FROM payments) AS payments,
         (SELECT COUNT(*)::int FROM ledger_transactions) AS ledger_transactions,
         (SELECT COUNT(*)::int FROM ledger_entries) AS ledger_entries,
         (SELECT COUNT(*)::int FROM outbox_messages) AS outbox_messages`,
      [],
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error("Count row missing");
    return row;
  }

  async function seedWeeklyPaymentObligation(checkoutId: string) {
    // Synthetic billing authority for persistence-level handoff tests. These rows are legacy-shaped
    // (calendar) fixtures, so they go through the migration 0068 history seam; end-to-end rolling
    // billing is covered by the rolling billing suites.
    await withLegacyHistoryFixture(testDatabase, async (tx) => {
      await tx.query(
        `INSERT INTO weekly_subscriptions
        (id,user_id,initial_checkout_id,account_size,weekly_fee,unlock_fee,renewal_anchor,billing_state,created_at,updated_at)
       SELECT md5('fixture-subscription:' || c.id::text)::uuid,c.user_id,c.id,p.account_size,p.base_price,p.base_price*3,
         '2026-09-07T00:00:00Z','PENDING',$2,$2
       FROM challenge_checkouts c JOIN challenge_products p ON p.id=c.challenge_product_id
       WHERE c.id=$1 ON CONFLICT DO NOTHING`,
        [checkoutId, NOW],
      );
      await tx.query(
        `INSERT INTO billing_obligations
        (id,subscription_id,purpose,period_start,period_end,deadline,amount,base_amount,discount_amount,commission_basis,state,idempotency_key,created_at,updated_at)
       SELECT md5('fixture-obligation:' || c.id::text)::uuid,md5('fixture-subscription:' || c.id::text)::uuid,
         'SUBSCRIPTION_PURCHASE','2026-09-07T00:00:00Z','2026-09-14T00:00:00Z','2026-09-07T00:00:00Z',
         c.total_final_amount,c.total_base_amount,c.total_discount_amount,c.total_base_amount,'DUE','fixture-obligation:' || c.id::text,$2,$2
       FROM challenge_checkouts c WHERE c.id=$1 ON CONFLICT DO NOTHING`,
        [checkoutId, NOW],
      );
    });
  }

  async function insertConfirmedPayment(checkoutId: string, paymentId = randomUUID()) {
    await seedWeeklyPaymentObligation(checkoutId);
    await testDatabase.client.query(
      `INSERT INTO payments
         (id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,billing_obligation_id,asset,
          status,provider,provider_metadata,confirmed_at,created_at,updated_at,version)
       VALUES ($1,$2,$3,$4,'SUBSCRIPTION_PURCHASE',$5::uuid,md5('fixture-obligation:' || $5::uuid::text)::uuid,'BTC','CONFIRMED','TEST','{}',$6,$6,$6,0)`,
      [paymentId, randomUUID(), randomUUID(), USER_ID, checkoutId, NOW],
    );
    return paymentId;
  }

  it("creates one paid AWAITING_PAYMENT checkout under concurrent idempotent replay", async () => {
    const { checkout } = useCases();
    const request = { userId: USER_ID, challengeProductId: PRODUCT_ID, idempotencyKey: "same" };
    const [first, second] = await Promise.all([
      checkout.execute(request),
      checkout.execute(request),
    ]);

    expect(second).toEqual(first);
    expect(first).toMatchObject({
      status: "AWAITING_PAYMENT",
      baseAmount: "14.99000000",
      discountAmount: "0.00000000",
      finalAmount: "14.99000000",
      promotionType: "NONE",
    });
    expect(await counts()).toMatchObject({
      checkouts: 1,
      orders: 1,
      payments: 0,
      outbox_messages: 2,
    });
  });

  it("conflicts when the same actor/key changes product or promotion payload", async () => {
    const { checkout } = useCases();
    await checkout.execute({
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      idempotencyKey: "key",
    });
    await expect(
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        idempotencyKey: "key",
        affiliateCode: "unknown",
      }),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    expect((await counts()).orders).toBe(1);
  });

  it("rejects zero-price legacy catalog misconfiguration without issuing accounts", async () => {
    await testDatabase.client.query("UPDATE challenge_products SET base_price=0 WHERE id=$1", [
      PRODUCT_ID,
    ]);
    const { checkout } = useCases();
    await expect(
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "CHALLENGE_PRODUCT_CONFIGURATION_INVALID" });
    expect(await counts()).toMatchObject({
      checkouts: 0,
      orders: 0,
      challenges: 0,
      trading_accounts: 0,
      payments: 0,
    });
  });

  it("rejects obsolete coupon authority: creates a paid Coupon order, immutable redemption, and increments usage once", async () => {
    const couponId = await seedCoupon({ discountValue: "25" });
    const { checkout } = useCases();
    await expect(
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        quantity: 1,
        idempotencyKey: randomUUID(),
        couponCode: "WELCOME100",
      }),
    ).rejects.toMatchObject({ code: "COUPON_WEEKLY_FLOW_REQUIRED" });
    expect(
      (await testDatabase.client.query("SELECT usage_count FROM coupons WHERE id=$1", [couponId]))
        .rows[0]?.["usage_count"],
    ).toBe("0");
    expect(await counts()).toMatchObject({
      checkouts: 0,
      orders: 0,
      coupon_redemptions: 0,
      challenges: 0,
      trading_accounts: 0,
      payments: 0,
      outbox_messages: 0,
    });
  });

  it("rejects obsolete coupon authority: atomically completes a zero-dollar order and reuses Day 14 Challenge bootstrap", async () => {
    const couponId = await seedCoupon();
    const { checkout } = useCases();
    await expect(
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        quantity: 1,
        idempotencyKey: randomUUID(),
        couponCode: "WELCOME100",
      }),
    ).rejects.toMatchObject({ code: "COUPON_WEEKLY_FLOW_REQUIRED" });
    expect(
      (await testDatabase.client.query("SELECT usage_count FROM coupons WHERE id=$1", [couponId]))
        .rows[0]?.["usage_count"],
    ).toBe("0");
    expect(await counts()).toMatchObject({
      checkouts: 0,
      orders: 0,
      coupon_redemptions: 0,
      challenges: 0,
      trading_accounts: 0,
      payments: 0,
      outbox_messages: 0,
    });
  });

  it("rejects obsolete coupon authority: rolls back coupon, order, Challenge, risk bootstrap, and outbox together", async () => {
    const couponId = await seedCoupon();
    const { checkout } = useCases(new FailingBootstrap());
    await expect(
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        quantity: 1,
        idempotencyKey: randomUUID(),
        couponCode: "WELCOME100",
      }),
    ).rejects.toMatchObject({ code: "COUPON_WEEKLY_FLOW_REQUIRED" });
    expect(
      (await testDatabase.client.query("SELECT usage_count FROM coupons WHERE id=$1", [couponId]))
        .rows[0]?.["usage_count"],
    ).toBe("0");
    expect(await counts()).toMatchObject({
      checkouts: 0,
      orders: 0,
      coupon_redemptions: 0,
      challenges: 0,
      trading_accounts: 0,
      payments: 0,
      outbox_messages: 0,
    });
  });

  it("rejects obsolete coupon authority: serializes the final Coupon use so exactly one checkout succeeds", async () => {
    const couponId = await seedCoupon({ globalUsageLimit: 1n });
    const { checkout } = useCases();
    const outcomes = await Promise.allSettled([
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        quantity: 1,
        idempotencyKey: randomUUID(),
        couponCode: "WELCOME100",
      }),
      checkout.execute({
        ...{
          userId: USER_ID,
          challengeProductId: PRODUCT_ID,
          quantity: 1,
          idempotencyKey: randomUUID(),
          couponCode: "WELCOME100",
        },
        userId: SECOND_USER_ID,
      }),
    ]);
    expect(
      outcomes.every(
        (o) =>
          o.status === "rejected" &&
          (o.reason as { code?: string }).code === "COUPON_WEEKLY_FLOW_REQUIRED",
      ),
    ).toBe(true);
    expect(
      (await testDatabase.client.query("SELECT usage_count FROM coupons WHERE id=$1", [couponId]))
        .rows[0]?.["usage_count"],
    ).toBe("0");
    expect(await counts()).toMatchObject({
      checkouts: 0,
      orders: 0,
      coupon_redemptions: 0,
      challenges: 0,
      trading_accounts: 0,
      payments: 0,
      outbox_messages: 0,
    });
  });

  it("rejects obsolete coupon authority: serializes concurrent ONE_TIME_PER_USER first use", async () => {
    const couponId = await seedCoupon({ reusePolicy: "ONE_TIME_PER_USER" });
    const { checkout } = useCases();
    const outcomes = await Promise.allSettled([
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        quantity: 1,
        idempotencyKey: randomUUID(),
        couponCode: "WELCOME100",
      }),
      checkout.execute({
        ...{
          userId: USER_ID,
          challengeProductId: PRODUCT_ID,
          quantity: 1,
          idempotencyKey: randomUUID(),
          couponCode: "WELCOME100",
        },
        userId: SECOND_USER_ID,
      }),
    ]);
    expect(
      outcomes.every(
        (o) =>
          o.status === "rejected" &&
          (o.reason as { code?: string }).code === "COUPON_WEEKLY_FLOW_REQUIRED",
      ),
    ).toBe(true);
    expect(
      (await testDatabase.client.query("SELECT usage_count FROM coupons WHERE id=$1", [couponId]))
        .rows[0]?.["usage_count"],
    ).toBe("0");
    expect(await counts()).toMatchObject({
      checkouts: 0,
      orders: 0,
      coupon_redemptions: 0,
      challenges: 0,
      trading_accounts: 0,
      payments: 0,
      outbox_messages: 0,
    });
  });

  it("rejects obsolete coupon authority: allows repeated REUSABLE purchases and preserves unique opaque public IDs", async () => {
    const couponId = await seedCoupon({ discountValue: "10", reusePolicy: "REUSABLE" });
    const { checkout } = useCases();
    const outcomes = await Promise.allSettled([
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        quantity: 1,
        idempotencyKey: randomUUID(),
        couponCode: "WELCOME100",
      }),
      checkout.execute({
        ...{
          userId: USER_ID,
          challengeProductId: PRODUCT_ID,
          quantity: 1,
          idempotencyKey: randomUUID(),
          couponCode: "WELCOME100",
        },
        userId: SECOND_USER_ID,
      }),
    ]);
    expect(
      outcomes.every(
        (o) =>
          o.status === "rejected" &&
          (o.reason as { code?: string }).code === "COUPON_WEEKLY_FLOW_REQUIRED",
      ),
    ).toBe(true);
    expect(
      (await testDatabase.client.query("SELECT usage_count FROM coupons WHERE id=$1", [couponId]))
        .rows[0]?.["usage_count"],
    ).toBe("0");
    expect(await counts()).toMatchObject({
      checkouts: 0,
      orders: 0,
      coupon_redemptions: 0,
      challenges: 0,
      trading_accounts: 0,
      payments: 0,
      outbox_messages: 0,
    });
  });

  it("creates a same-product paid bundle with Decimal unit and total pricing", async () => {
    const { checkout } = useCases();
    const result = await checkout.execute({
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      quantity: 3,
      idempotencyKey: "paid-bundle",
    });

    expect(result).toMatchObject({
      status: "AWAITING_PAYMENT",
      quantity: 3,
      unitBaseAmount: "14.99000000",
      totalBaseAmount: "44.97000000",
      totalFinalAmount: "44.97000000",
    });
    expect(result.orders).toHaveLength(3);
    expect(new Set(result.orders.map((order) => order.publicOrderId)).size).toBe(3);
    expect(await counts()).toMatchObject({ checkouts: 1, orders: 3, challenges: 0 });
  });

  it("allows exactly one subscription-purchase Payment per paid checkout", async () => {
    const { checkout } = useCases();
    const result = await checkout.execute({
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      quantity: 2,
      idempotencyKey: "payment-cardinality",
    });
    await seedWeeklyPaymentObligation(result.checkoutId);
    const insertPayment = (paymentId: string) =>
      testDatabase.client.query(
        `INSERT INTO payments
           (id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,billing_obligation_id,
            asset,status,provider,provider_metadata,created_at,updated_at,version)
         VALUES ($1,$2,$3,$4,'SUBSCRIPTION_PURCHASE',$5::uuid,md5('fixture-obligation:' || $5::uuid::text)::uuid,'BTC','CREATED','TEST','{}',$6,$6,0)`,
        [paymentId, randomUUID(), randomUUID(), USER_ID, result.checkoutId, NOW],
      );

    await insertPayment(randomUUID());
    await expect(insertPayment(randomUUID())).rejects.toMatchObject({ code: "23505" });
    expect((await counts()).payments).toBe(1);
  });

  it("rejects obsolete coupon authority: atomically fulfills a zero-dollar REUSABLE bundle with N redemptions and Challenges", async () => {
    const couponId = await seedCoupon();
    const { checkout } = useCases();
    await expect(
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        quantity: 3,
        idempotencyKey: randomUUID(),
        couponCode: "WELCOME100",
      }),
    ).rejects.toMatchObject({ code: "COUPON_WEEKLY_FLOW_REQUIRED" });
    expect(
      (await testDatabase.client.query("SELECT usage_count FROM coupons WHERE id=$1", [couponId]))
        .rows[0]?.["usage_count"],
    ).toBe("0");
    expect(await counts()).toMatchObject({
      checkouts: 0,
      orders: 0,
      coupon_redemptions: 0,
      challenges: 0,
      trading_accounts: 0,
      payments: 0,
      outbox_messages: 0,
    });
  });

  it("rejects obsolete coupon authority: atomically completes the maximum zero-dollar bundle with ten independent lineages", async () => {
    const couponId = await seedCoupon();
    const { checkout } = useCases();
    await expect(
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        quantity: 10,
        idempotencyKey: randomUUID(),
        couponCode: "WELCOME100",
      }),
    ).rejects.toMatchObject({ code: "COUPON_WEEKLY_FLOW_REQUIRED" });
    expect(
      (await testDatabase.client.query("SELECT usage_count FROM coupons WHERE id=$1", [couponId]))
        .rows[0]?.["usage_count"],
    ).toBe("0");
    expect(await counts()).toMatchObject({
      checkouts: 0,
      orders: 0,
      coupon_redemptions: 0,
      challenges: 0,
      trading_accounts: 0,
      payments: 0,
      outbox_messages: 0,
    });
  });

  it("rejects obsolete coupon authority: rolls back the entire quantity-ten bundle when child seven bootstrap fails", async () => {
    const couponId = await seedCoupon();
    const { checkout } = useCases(new FailingBootstrapOnCall(7));
    await expect(
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        quantity: 10,
        idempotencyKey: randomUUID(),
        couponCode: "WELCOME100",
      }),
    ).rejects.toMatchObject({ code: "COUPON_WEEKLY_FLOW_REQUIRED" });
    expect(
      (await testDatabase.client.query("SELECT usage_count FROM coupons WHERE id=$1", [couponId]))
        .rows[0]?.["usage_count"],
    ).toBe("0");
    expect(await counts()).toMatchObject({
      checkouts: 0,
      orders: 0,
      coupon_redemptions: 0,
      challenges: 0,
      trading_accounts: 0,
      payments: 0,
      outbox_messages: 0,
    });
  });

  it("rejects obsolete coupon authority: rejects a quantity-five reusable coupon bundle when only four uses remain", async () => {
    const couponId = await seedCoupon({ globalUsageLimit: 4n });
    const { checkout } = useCases();
    await expect(
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        quantity: 5,
        idempotencyKey: randomUUID(),
        couponCode: "WELCOME100",
      }),
    ).rejects.toMatchObject({ code: "COUPON_WEEKLY_FLOW_REQUIRED" });
    expect(
      (await testDatabase.client.query("SELECT usage_count FROM coupons WHERE id=$1", [couponId]))
        .rows[0]?.["usage_count"],
    ).toBe("0");
    expect(await counts()).toMatchObject({
      checkouts: 0,
      orders: 0,
      coupon_redemptions: 0,
      challenges: 0,
      trading_accounts: 0,
      payments: 0,
      outbox_messages: 0,
    });
  });

  it("rejects obsolete coupon authority: rejects quantity above one for ONE_TIME_PER_USER coupons without partial consumption", async () => {
    const couponId = await seedCoupon({ reusePolicy: "ONE_TIME_PER_USER" });
    const { checkout } = useCases();
    await expect(
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        quantity: 2,
        idempotencyKey: randomUUID(),
        couponCode: "WELCOME100",
      }),
    ).rejects.toMatchObject({ code: "COUPON_WEEKLY_FLOW_REQUIRED" });
    expect(
      (await testDatabase.client.query("SELECT usage_count FROM coupons WHERE id=$1", [couponId]))
        .rows[0]?.["usage_count"],
    ).toBe("0");
    expect(await counts()).toMatchObject({
      checkouts: 0,
      orders: 0,
      coupon_redemptions: 0,
      challenges: 0,
      trading_accounts: 0,
      payments: 0,
      outbox_messages: 0,
    });
  });

  it("reads the configured Challenge cap and serializes two requests for the final slot", async () => {
    await testDatabase.client.query(
      "UPDATE platform_limits SET max_active_challenges_per_user = 5 WHERE id = 1",
      [],
    );
    const { checkout } = useCases();
    await checkout.execute({
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      quantity: 4,
      idempotencyKey: "reserve-four",
    });
    const outcomes = await Promise.allSettled([
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        idempotencyKey: "final-a",
      }),
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        idempotencyKey: "final-b",
      }),
    ]);

    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
    expect(await counts()).toMatchObject({ checkouts: 2, orders: 5 });
  });

  it("does not serialize capacity changes for different users on one lock", async () => {
    await testDatabase.client.query(
      "UPDATE platform_limits SET max_active_challenges_per_user = 1 WHERE id = 1",
      [],
    );
    const { checkout } = useCases();
    const outcomes = await Promise.all([
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        idempotencyKey: "user-a",
      }),
      checkout.execute({
        userId: SECOND_USER_ID,
        challengeProductId: PRODUCT_ID,
        idempotencyKey: "user-b",
      }),
    ]);
    expect(outcomes).toHaveLength(2);
    expect(await counts()).toMatchObject({ checkouts: 2, orders: 2 });
  });

  it("creates one normalized self-referral attribution without pricing or commission effects", async () => {
    const { affiliateId } = await seedAffiliate();
    const { checkout } = useCases();
    const request = {
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      idempotencyKey: "affiliate",
      affiliateCode: " selfref ",
    };
    const [first, replay] = await Promise.all([
      checkout.execute(request),
      checkout.execute(request),
    ]);
    const profile = await testDatabase.client.query<
      { qualifying_purchase_count_projection: string } & Record<string, unknown>
    >("SELECT qualifying_purchase_count_projection FROM affiliate_profiles WHERE id = $1", [
      affiliateId,
    ]);

    expect(replay).toEqual(first);
    expect(first).toMatchObject({
      status: "AWAITING_PAYMENT",
      promotionType: "AFFILIATE",
      discountAmount: "0.00000000",
      finalAmount: "14.99000000",
    });
    expect(profile.rows[0]?.qualifying_purchase_count_projection).toBe("0");
    expect(await counts()).toMatchObject({
      affiliate_attributions: 1,
      affiliate_commissions: 0,
      ledger_transactions: 0,
      ledger_entries: 0,
      outbox_messages: 3,
    });
  });

  it("creates and replays ten child-level Affiliate attributions without replacement", async () => {
    await seedAffiliate();
    const { checkout } = useCases();
    const request = {
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      quantity: 10,
      idempotencyKey: "affiliate-maximum",
      affiliateCode: "SELFREF",
    } as const;
    const first = await checkout.execute(request);
    const replay = await checkout.execute(request);
    const attributions = await testDatabase.client.query<
      { challenge_order_id: string } & Record<string, unknown>
    >("SELECT challenge_order_id FROM affiliate_attributions ORDER BY challenge_order_id", []);

    expect(replay).toEqual(first);
    expect(first.orders).toHaveLength(10);
    expect(attributions.rows).toHaveLength(10);
    expect(new Set(attributions.rows.map((row) => row.challenge_order_id)).size).toBe(10);
    expect(new Set(attributions.rows.map((row) => row.challenge_order_id))).toEqual(
      new Set(first.orders.map((order) => order.orderId)),
    );
    expect(await counts()).toMatchObject({
      checkouts: 1,
      orders: 10,
      affiliate_attributions: 10,
      affiliate_commissions: 0,
      challenges: 0,
      outbox_messages: 21,
    });
  });

  it("rejects Coupon plus Affiliate before database mutation", async () => {
    const { checkout } = useCases();
    await expect(
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        idempotencyKey: "both",
        couponCode: "A",
        affiliateCode: "B",
      }),
    ).rejects.toMatchObject({ code: "COUPON_AFFILIATE_MUTUALLY_EXCLUSIVE" });
    expect((await counts()).orders).toBe(0);
  });

  it("rejects inactive Affiliate code and inactive Affiliate profile", async () => {
    const { codeId, affiliateId } = await seedAffiliate();
    const { checkout } = useCases();
    await testDatabase.client.query(
      "UPDATE affiliate_codes SET status = 'INACTIVE' WHERE id = $1",
      [codeId],
    );
    await expect(
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        idempotencyKey: "inactive-code",
        affiliateCode: "SELFREF",
      }),
    ).rejects.toMatchObject({ code: "AFFILIATE_CODE_INACTIVE" });
    await testDatabase.client.query("UPDATE affiliate_codes SET status = 'ACTIVE' WHERE id = $1", [
      codeId,
    ]);
    await testDatabase.client.query(
      "UPDATE affiliate_profiles SET status = 'INACTIVE' WHERE id = $1",
      [affiliateId],
    );
    await expect(
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        idempotencyKey: "inactive-profile",
        affiliateCode: "SELFREF",
      }),
    ).rejects.toMatchObject({ code: "AFFILIATE_PROFILE_INACTIVE" });
    expect(await counts()).toMatchObject({ orders: 0, affiliate_attributions: 0 });
  });

  it.each(["DETECTED", "CONFIRMING", "MISMATCH_REVIEW"])(
    "rejects paid handoff for %s Payment",
    async (status) => {
      const { checkout, fulfill } = useCases();
      const order = await checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        idempotencyKey: `handoff-${status}`,
      });
      await seedWeeklyPaymentObligation(order.checkoutId);
      const paymentId = randomUUID();
      await testDatabase.client.query(
        `INSERT INTO payments
           (id, public_payment_id, idempotency_key, user_id, purpose,
            challenge_checkout_id,billing_obligation_id, asset, status, provider, provider_metadata, created_at, updated_at, version)
         VALUES ($1, $2, $3, $4, 'SUBSCRIPTION_PURCHASE',$5::uuid,md5('fixture-obligation:' || $5::uuid::text)::uuid, 'BTC', $6, 'TEST', '{}', $7, $7, 0)`,
        [paymentId, randomUUID(), randomUUID(), USER_ID, order.checkoutId, status, NOW],
      );
      await expect(fulfill.execute(order.checkoutId, paymentId)).rejects.toMatchObject({
        code: "PAYMENT_NOT_CONFIRMED",
      });
      expect((await counts()).challenges).toBe(0);
    },
  );

  it("fulfills only from matching durable CONFIRMED SUBSCRIPTION_PURCHASE evidence", async () => {
    const { checkout, fulfill } = useCases();
    const order = await checkout.execute({
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      idempotencyKey: "handoff-confirmed",
    });
    await seedWeeklyPaymentObligation(order.checkoutId);
    const paymentId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO payments
         (id, public_payment_id, idempotency_key, user_id, purpose,
          challenge_checkout_id,billing_obligation_id, asset, status, provider, provider_metadata, confirmed_at, created_at, updated_at, version)
       VALUES ($1, $2, $3, $4, 'SUBSCRIPTION_PURCHASE',$5::uuid,md5('fixture-obligation:' || $5::uuid::text)::uuid, 'BTC', 'CONFIRMED', 'TEST', '{}',
               $6, $6, $6, 0)`,
      [paymentId, randomUUID(), randomUUID(), USER_ID, order.checkoutId, NOW],
    );
    const result = await fulfill.execute(order.checkoutId, paymentId);
    expect(result.status).toBe("COMPLETED");
    if (result.status !== "COMPLETED") throw new Error("Expected completed fulfillment");
    expect(result.challenge.challengeStatus).toBe("ACTIVE");
    expect(await counts()).toMatchObject({ challenges: 1, affiliate_commissions: 0 });
  });

  it("fulfills and idempotently replays one confirmed Payment for ten paid children", async () => {
    const { checkout, fulfill } = useCases();
    const created = await checkout.execute({
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      quantity: 10,
      idempotencyKey: "paid-maximum",
    });
    const paymentId = await insertConfirmedPayment(created.checkoutId);

    const first = await fulfill.execute(created.checkoutId, paymentId);
    const replay = await fulfill.execute(created.checkoutId, paymentId);
    const state = await testDatabase.client.query<
      { completed_orders: number; status: string } & Record<string, unknown>
    >(
      `SELECT status,
              (SELECT COUNT(*)::int FROM challenge_orders
                WHERE checkout_id=$1 AND status='COMPLETED') AS completed_orders
         FROM challenge_checkouts WHERE id=$1`,
      [created.checkoutId],
    );

    expect(first.orders).toHaveLength(10);
    expect(replay).toEqual(first);
    expect(state.rows).toEqual([{ completed_orders: 10, status: "COMPLETED" }]);
    expect(await counts()).toMatchObject({
      checkouts: 1,
      payments: 1,
      orders: 10,
      challenges: 10,
      challenge_phases: 10,
      challenge_phase_attempts: 10,
      trading_accounts: 10,
    });
  });

  it("rolls back paid child seven fulfillment while preserving confirmed Payment evidence", async () => {
    const { checkout, fulfill } = useCases(new FailingBootstrapOnCall(7));
    const created = await checkout.execute({
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      quantity: 10,
      idempotencyKey: "paid-child-seven-rollback",
    });
    const paymentId = await insertConfirmedPayment(created.checkoutId);
    const before = await counts();

    await expect(fulfill.execute(created.checkoutId, paymentId)).rejects.toThrow(
      "forced bootstrap failure on child 7",
    );
    const checkoutState = await testDatabase.client.query<
      { awaiting_orders: number; completed_orders: number; status: string } & Record<
        string,
        unknown
      >
    >(
      `SELECT status,
              (SELECT COUNT(*)::int FROM challenge_orders
                WHERE checkout_id=$1 AND status='AWAITING_PAYMENT') AS awaiting_orders,
              (SELECT COUNT(*)::int FROM challenge_orders
                WHERE checkout_id=$1 AND status='COMPLETED') AS completed_orders
         FROM challenge_checkouts WHERE id=$1`,
      [created.checkoutId],
    );
    const payment = await testDatabase.client.query<
      { challenge_checkout_id: string; status: string } & Record<string, unknown>
    >("SELECT challenge_checkout_id,status FROM payments WHERE id=$1", [paymentId]);
    const after = await counts();

    expect(checkoutState.rows).toEqual([
      { awaiting_orders: 10, completed_orders: 0, status: "AWAITING_PAYMENT" },
    ]);
    expect(payment.rows).toEqual([
      { challenge_checkout_id: created.checkoutId, status: "CONFIRMED" },
    ]);
    expect(after).toMatchObject({
      payments: 1,
      challenges: 0,
      challenge_phases: 0,
      challenge_phase_attempts: 0,
      trading_accounts: 0,
      outbox_messages: before.outbox_messages,
    });
  });

  it("rejects paid fulfillment when stored child count differs from checkout quantity", async () => {
    const { checkout, fulfill } = useCases();
    const created = await checkout.execute({
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      quantity: 3,
      idempotencyKey: "paid-child-count-integrity",
    });
    await testDatabase.client.query("DELETE FROM challenge_orders WHERE id=$1", [
      created.orders[2]?.orderId,
    ]);
    const paymentId = await insertConfirmedPayment(created.checkoutId);

    await expect(fulfill.execute(created.checkoutId, paymentId)).rejects.toMatchObject({
      code: "STATE_CONFLICT",
    });
    const state = await testDatabase.client.query<
      { awaiting_orders: number; status: string } & Record<string, unknown>
    >(
      `SELECT status,
              (SELECT COUNT(*)::int FROM challenge_orders
                WHERE checkout_id=$1 AND status='AWAITING_PAYMENT') AS awaiting_orders
         FROM challenge_checkouts WHERE id=$1`,
      [created.checkoutId],
    );
    expect(state.rows).toEqual([{ awaiting_orders: 2, status: "AWAITING_PAYMENT" }]);
    expect((await counts()).challenges).toBe(0);
  });

  it.each(["user", "product", "economics"] as const)(
    "rejects paid fulfillment when a child has mismatched %s authority",
    async (mismatch) => {
      const { checkout, fulfill } = useCases();
      const created = await checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        quantity: 2,
        idempotencyKey: `paid-child-${mismatch}-integrity`,
      });
      const childId = created.orders[0]?.orderId;
      if (mismatch === "user") {
        await testDatabase.client.query("UPDATE challenge_orders SET user_id=$2 WHERE id=$1", [
          childId,
          SECOND_USER_ID,
        ]);
      } else if (mismatch === "product") {
        const otherProductId = randomUUID();
        await testDatabase.client.query(
          `INSERT INTO challenge_products
             (id,product_version,challenge_type,account_size,base_price,currency,status,
              created_at,updated_at)
           VALUES ($1,1,'ONE_STEP',32000,32,'USD','ACTIVE',$2,$2)`,
          [otherProductId, NOW],
        );
        await testDatabase.client.query(
          "UPDATE challenge_orders SET challenge_product_id=$2 WHERE id=$1",
          [childId, otherProductId],
        );
      } else {
        await testDatabase.client.query(
          "UPDATE challenge_orders SET base_amount=15,discount_amount=0,final_amount=15 WHERE id=$1",
          [childId],
        );
      }
      const paymentId = await insertConfirmedPayment(created.checkoutId);

      await expect(fulfill.execute(created.checkoutId, paymentId)).rejects.toMatchObject({
        code: "STATE_CONFLICT",
      });
      expect((await counts()).challenges).toBe(0);
    },
  );

  it("rejects missing confirmed evidence and a confirmed Payment for another order", async () => {
    const { checkout, fulfill } = useCases();
    const [first, second] = await Promise.all([
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        idempotencyKey: "wrong-order-1",
      }),
      checkout.execute({
        userId: SECOND_USER_ID,
        challengeProductId: PRODUCT_ID,
        idempotencyKey: "wrong-order-2",
      }),
    ]);
    await expect(fulfill.execute(first.checkoutId, randomUUID())).rejects.toMatchObject({
      code: "PAYMENT_NOT_CONFIRMED",
    });
    await seedWeeklyPaymentObligation(first.checkoutId);
    const paymentId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO payments
         (id, public_payment_id, idempotency_key, user_id, purpose,
          challenge_checkout_id,billing_obligation_id, asset, status, provider, provider_metadata, confirmed_at, created_at, updated_at, version)
       VALUES ($1, $2, $3, $4, 'SUBSCRIPTION_PURCHASE',$5::uuid,md5('fixture-obligation:' || $5::uuid::text)::uuid, 'BTC', 'CONFIRMED', 'TEST', '{}',
               $6, $6, $6, 0)`,
      [paymentId, randomUUID(), randomUUID(), USER_ID, first.checkoutId, NOW],
    );
    await expect(fulfill.execute(second.checkoutId, paymentId)).rejects.toMatchObject({
      code: "PAYMENT_ORDER_MISMATCH",
    });
    expect((await counts()).challenges).toBe(0);
  });
});
