import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import type { ChallengeProductId, UserId } from "@propfirm/contracts/ids";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import type { Clock } from "@propfirm/shared/time";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
import { CanonicalChallengeRuleSnapshotProvider } from "./canonical-challenge-rule-snapshot.js";
import { DrizzleCommercePersistence } from "./drizzle-commerce-persistence.js";

const USER_ID = "50000000-0000-4000-8000-000000000001" as UserId;
const SECOND_USER_ID = "50000000-0000-4000-8000-000000000002" as UserId;
const ADMIN_ID = "50000000-0000-4000-8000-000000000003";
const PRODUCT_ID = "50000000-0000-4000-8000-000000000004" as ChallengeProductId;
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

interface Counts extends Record<string, unknown> {
  readonly affiliate_attributions: number;
  readonly affiliate_commissions: number;
  readonly challenges: number;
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

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 30_000);

  beforeEach(async () => {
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
      `INSERT INTO challenge_products
         (id, product_version, challenge_type, account_size, base_price, currency, status,
          created_at, updated_at)
       VALUES ($1, 1, 'ONE_STEP', 16000, 16, 'USD', 'ACTIVE', $2, $2)`,
      [PRODUCT_ID, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO display_id_counters (namespace, next_value, updated_at)
       VALUES ('CHALLENGE_1S', 1701, $1), ('CHALLENGE_2S', 1701, $1),
              ('CHALLENGE_3S', 1701, $1)`,
      [NOW],
    );
  });

  afterEach(async () => {
    await resetDatabaseTables(testDatabase);
  });

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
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
        new CanonicalChallengeRuleSnapshotProvider(),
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
      "INSERT INTO coupon_account_sizes (coupon_id, account_size) VALUES ($1, 16000)",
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
         (SELECT COUNT(*)::int FROM coupon_redemptions) AS coupon_redemptions,
         (SELECT COUNT(*)::int FROM affiliate_attributions) AS affiliate_attributions,
         (SELECT COUNT(*)::int FROM affiliate_commissions) AS affiliate_commissions,
         (SELECT COUNT(*)::int FROM challenges) AS challenges,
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

  it("creates one paid CREATED order under concurrent idempotent replay", async () => {
    const { checkout } = useCases();
    const request = { userId: USER_ID, challengeProductId: PRODUCT_ID, idempotencyKey: "same" };
    const [first, second] = await Promise.all([
      checkout.execute(request),
      checkout.execute(request),
    ]);

    expect(second).toEqual(first);
    expect(first).toMatchObject({
      status: "CREATED",
      baseAmount: "16.00000000",
      discountAmount: "0.00000000",
      finalAmount: "16.00000000",
      promotionType: "NONE",
    });
    expect(await counts()).toMatchObject({ orders: 1, payments: 0, outbox_messages: 1 });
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

  it("creates a paid Coupon order, immutable redemption, and increments usage once", async () => {
    const couponId = await seedCoupon({ discountValue: "25" });
    const { checkout } = useCases();
    const result = await checkout.execute({
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      idempotencyKey: "coupon-paid",
      couponCode: " welcome100 ",
    });
    const coupon = await testDatabase.client.query<
      { usage_count: string; version: string } & Record<string, unknown>
    >("SELECT usage_count, version FROM coupons WHERE id = $1", [couponId]);
    const redemption = await testDatabase.client.query<
      { coupon_snapshot: Record<string, unknown> } & Record<string, unknown>
    >("SELECT coupon_snapshot FROM coupon_redemptions", []);

    expect(result).toMatchObject({
      status: "CREATED",
      discountAmount: "4.00000000",
      finalAmount: "12.00000000",
    });
    expect(coupon.rows[0]).toMatchObject({ usage_count: "1", version: "1" });
    expect(redemption.rows[0]?.coupon_snapshot).toMatchObject({
      couponId,
      codeNormalized: "WELCOME100",
      baseAmount: "16.00000000",
      finalAmount: "12.00000000",
    });
    expect(await counts()).toMatchObject({
      coupon_redemptions: 1,
      payments: 0,
      outbox_messages: 2,
    });
  });

  it("atomically completes a zero-dollar order and reuses Day 14 Challenge bootstrap", async () => {
    const couponId = await seedCoupon();
    const { checkout } = useCases();
    const request = {
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      idempotencyKey: "free",
      couponCode: "welcome100",
    };
    const [first, replay] = await Promise.all([
      checkout.execute(request),
      checkout.execute(request),
    ]);
    const coupon = await testDatabase.client.query<
      { usage_count: string } & Record<string, unknown>
    >("SELECT usage_count FROM coupons WHERE id = $1", [couponId]);

    expect(replay).toEqual(first);
    expect(first.status).toBe("COMPLETED");
    expect(first.finalAmount).toBe("0.00000000");
    expect(first.challenge?.challengeStatus).toBe("ACTIVE");
    expect(coupon.rows[0]?.usage_count).toBe("1");
    expect(await counts()).toMatchObject({
      orders: 1,
      coupon_redemptions: 1,
      challenges: 1,
      trading_accounts: 1,
      payments: 0,
      outbox_messages: 4,
    });
  });

  it("rolls back coupon, order, Challenge, risk bootstrap, and outbox together", async () => {
    const couponId = await seedCoupon();
    const { checkout } = useCases(new FailingBootstrap());
    await expect(
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        idempotencyKey: "rollback",
        couponCode: "WELCOME100",
      }),
    ).rejects.toThrow("forced bootstrap failure");
    const coupon = await testDatabase.client.query<
      { usage_count: string } & Record<string, unknown>
    >("SELECT usage_count FROM coupons WHERE id = $1", [couponId]);
    expect(coupon.rows[0]?.usage_count).toBe("0");
    expect(await counts()).toMatchObject({
      orders: 0,
      coupon_redemptions: 0,
      challenges: 0,
      trading_accounts: 0,
      outbox_messages: 0,
    });
  });

  it("serializes the final Coupon use so exactly one checkout succeeds", async () => {
    const couponId = await seedCoupon({ globalUsageLimit: 1n });
    const { checkout } = useCases();
    const outcomes = await Promise.allSettled([
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        idempotencyKey: "last-1",
        couponCode: "WELCOME100",
      }),
      checkout.execute({
        userId: SECOND_USER_ID,
        challengeProductId: PRODUCT_ID,
        idempotencyKey: "last-2",
        couponCode: "WELCOME100",
      }),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
    const coupon = await testDatabase.client.query<
      { usage_count: string } & Record<string, unknown>
    >("SELECT usage_count FROM coupons WHERE id = $1", [couponId]);
    expect(coupon.rows[0]?.usage_count).toBe("1");
    expect(await counts()).toMatchObject({ orders: 1, coupon_redemptions: 1 });
  });

  it("serializes concurrent ONE_TIME_PER_USER first use", async () => {
    await seedCoupon({ reusePolicy: "ONE_TIME_PER_USER" });
    const { checkout } = useCases();
    const outcomes = await Promise.allSettled([
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        idempotencyKey: "once-1",
        couponCode: "WELCOME100",
      }),
      checkout.execute({
        userId: USER_ID,
        challengeProductId: PRODUCT_ID,
        idempotencyKey: "once-2",
        couponCode: "WELCOME100",
      }),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(await counts()).toMatchObject({ orders: 1, coupon_redemptions: 1 });
  });

  it("allows repeated REUSABLE purchases and preserves unique opaque public IDs", async () => {
    await seedCoupon({ discountValue: "10", reusePolicy: "REUSABLE" });
    const { checkout } = useCases();
    const results = await Promise.all(
      ["reusable-1", "reusable-2"].map((idempotencyKey) =>
        checkout.execute({
          userId: USER_ID,
          challengeProductId: PRODUCT_ID,
          idempotencyKey,
          couponCode: "WELCOME100",
        }),
      ),
    );
    expect(new Set(results.map((result) => result.publicOrderId)).size).toBe(2);
    expect(await counts()).toMatchObject({ orders: 2, coupon_redemptions: 2 });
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
      status: "CREATED",
      promotionType: "AFFILIATE",
      discountAmount: "0.00000000",
      finalAmount: "16.00000000",
    });
    expect(profile.rows[0]?.qualifying_purchase_count_projection).toBe("0");
    expect(await counts()).toMatchObject({
      affiliate_attributions: 1,
      affiliate_commissions: 0,
      ledger_transactions: 0,
      ledger_entries: 0,
      outbox_messages: 2,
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
      const paymentId = randomUUID();
      await testDatabase.client.query(
        `INSERT INTO payments
           (id, public_payment_id, idempotency_key, user_id, purpose, challenge_order_id,
            asset, status, provider, provider_metadata, created_at, updated_at, version)
         VALUES ($1, $2, $3, $4, 'CHALLENGE_PURCHASE', $5, 'BTC', $6, 'TEST', '{}', $7, $7, 0)`,
        [paymentId, randomUUID(), randomUUID(), USER_ID, order.orderId, status, NOW],
      );
      await expect(fulfill.execute(order.orderId, paymentId)).rejects.toMatchObject({
        code: "PAYMENT_NOT_CONFIRMED",
      });
      expect((await counts()).challenges).toBe(0);
    },
  );

  it("fulfills only from matching durable CONFIRMED CHALLENGE_PURCHASE evidence", async () => {
    const { checkout, fulfill } = useCases();
    const order = await checkout.execute({
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      idempotencyKey: "handoff-confirmed",
    });
    const paymentId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO payments
         (id, public_payment_id, idempotency_key, user_id, purpose, challenge_order_id,
          asset, status, provider, provider_metadata, confirmed_at, created_at, updated_at, version)
       VALUES ($1, $2, $3, $4, 'CHALLENGE_PURCHASE', $5, 'BTC', 'CONFIRMED', 'TEST', '{}',
               $6, $6, $6, 0)`,
      [paymentId, randomUUID(), randomUUID(), USER_ID, order.orderId, NOW],
    );
    const result = await fulfill.execute(order.orderId, paymentId);
    expect(result.status).toBe("COMPLETED");
    expect(result.challenge.challengeStatus).toBe("ACTIVE");
    expect(await counts()).toMatchObject({ challenges: 1, affiliate_commissions: 0 });
  });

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
    await expect(fulfill.execute(first.orderId, randomUUID())).rejects.toMatchObject({
      code: "PAYMENT_NOT_CONFIRMED",
    });
    const paymentId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO payments
         (id, public_payment_id, idempotency_key, user_id, purpose, challenge_order_id,
          asset, status, provider, provider_metadata, confirmed_at, created_at, updated_at, version)
       VALUES ($1, $2, $3, $4, 'CHALLENGE_PURCHASE', $5, 'BTC', 'CONFIRMED', 'TEST', '{}',
               $6, $6, $6, 0)`,
      [paymentId, randomUUID(), randomUUID(), USER_ID, first.orderId, NOW],
    );
    await expect(fulfill.execute(second.orderId, paymentId)).rejects.toMatchObject({
      code: "PAYMENT_ORDER_MISMATCH",
    });
    expect((await counts()).challenges).toBe(0);
  });
});
