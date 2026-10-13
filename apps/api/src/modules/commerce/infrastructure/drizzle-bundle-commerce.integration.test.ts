import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import type { ChallengeProductId, UserId } from "@propfirm/contracts/ids";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import type { Clock } from "@propfirm/shared/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
  ManualBundleFulfillmentUseCase,
  PaymentSettlementService,
} from "../application/index.js";
import { DrizzleActiveChallengeRuleResolver } from "./drizzle-active-challenge-rule-resolver.js";
import { DrizzleChallengeInventory } from "./drizzle-challenge-inventory.js";
import { DrizzleCommerceReadPersistence } from "./drizzle-commerce-read-persistence.js";
import { DrizzleCommercePersistence } from "./drizzle-commerce-persistence.js";
import { DrizzlePaymentPersistence } from "./drizzle-payment-persistence.js";

const USER_ID = "49000000-0000-4000-8000-000000000001" as UserId;
const ADMIN_ID = "49000000-0000-4000-8000-000000000002";
const NOW = new Date("2026-10-06T08:00:00.000Z");
const LATE = new Date("2026-10-06T08:11:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

class FixedClock implements Clock {
  constructor(private readonly instant: Date) {}
  now(): Date {
    return new Date(this.instant);
  }
}

class RandomIds implements IdGenerator {
  generate(): string {
    return randomUUID();
  }
}

class FixedBrokerDay implements BrokerTradingDayPort {
  forInstant(): Promise<string> {
    return Promise.resolve("2026-10-06");
  }
}

class FailingRiskBootstrap implements ChallengeRiskBootstrapPort {
  bootstrap(): Promise<void> {
    return Promise.reject(new Error("forced challenge bootstrap failure"));
  }
}

interface ProductFact extends Record<string, unknown> {
  readonly id: string;
  readonly model_id: string;
  readonly account_size: string;
}

describe("Day 49 mixed bundle checkout and fulfillment", () => {
  let database: IsolatedTestDatabase;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,490001,'bundle@example.test','bundle@example.test','ACTIVE',$2,$2)`,
      [USER_ID, NOW],
    );
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,'bundle-admin@example.test','bundle-admin@example.test','Bundle Admin',
               'SUPER_ADMIN','ACTIVE',$2,$2)`,
      [ADMIN_ID, NOW],
    );
    await database.client.query(
      `INSERT INTO display_id_counters (namespace,next_value,updated_at)
       VALUES ('CHALLENGE_1S',4901,$1),('CHALLENGE_2S',4901,$1),('CHALLENGE_3S',4901,$1)
       ON CONFLICT (namespace) DO UPDATE SET next_value=EXCLUDED.next_value,updated_at=EXCLUDED.updated_at`,
      [NOW],
    );
  }, 30_000);

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  });

  it("creates one order with mixed items, fulfills each once, and fail-closes late payment", async () => {
    // Historical bundle regression uses retained one-time authority in this isolated fixture.
    // Public TASK 01 sales cannot invoke this old purchase path.
    await database.client.query(
      "UPDATE challenge_products SET status='ACTIVE' WHERE billing_kind='ONE_TIME' AND account_size IN (5000,10000) AND model_id=(SELECT id FROM challenge_models WHERE model_code='PIPZORA_ONE_STEP')",
      [],
    );
    const products = await database.client.query<ProductFact>(
      `SELECT id,model_id,account_size::text
         FROM challenge_products
        WHERE status='ACTIVE' AND billing_kind='ONE_TIME' AND model_id IS NOT NULL
        ORDER BY account_size,model_id`,
      [],
    );
    const publicCatalog = await new DrizzleCommerceReadPersistence(database.client).listProducts();
    expect(publicCatalog.map((product) => [product.accountSize, product.basePrice])).toEqual([
      ["10000.00000000", "9.00000000"],
      ["25000.00000000", "19.00000000"],
      ["50000.00000000", "29.00000000"],
      ["100000.00000000", "49.00000000"],
      ["200000.00000000", "99.00000000"],
    ]);
    expect(publicCatalog.every((product) => product.challengeType === "ONE_STEP")).toBe(true);
    const retired = await database.client.query<{ id: string }>(
      "SELECT id FROM challenge_products WHERE challenge_type='TWO_STEP' LIMIT 1",
      [],
    );
    await expect(
      new DrizzleCommerceReadPersistence(database.client).getProduct(retired.rows[0]!.id),
    ).rejects.toMatchObject({ code: "CHALLENGE_PRODUCT_NOT_FOUND" });
    await expect(
      new DrizzleActiveChallengeRuleResolver(database.client).current(retired.rows[0]!.id),
    ).rejects.toMatchObject({ code: "CHALLENGE_RULE_CONFIGURATION_INVALID" });
    const first = products.rows.find((product) => Number(product.account_size) === 5000);
    const second = products.rows.find((product) => Number(product.account_size) === 10000);
    if (first === undefined || second === undefined) throw new Error("Canonical products missing");

    for (const [index, product] of [first, second].entries()) {
      await database.client.query(
        `INSERT INTO challenge_inventory_windows
           (id,name,model_id,account_size,mode,overlap_mode,priority_rank,allocated_quantity,
            sold_quantity,reserved_quantity,start_at,end_at,reservation_duration_minutes,
            low_stock_threshold_percent,status,visibility,created_at,updated_at,version)
         VALUES ($1,$2,$3,$4,'LIMITED','ADDITIVE',NULL,10,0,0,$5,NULL,10,10,
                 'ACTIVE','DISPLAYED',$6,$6,0)`,
        [
          randomUUID(),
          `Bundle ${index + 1}`,
          product.model_id,
          product.account_size,
          new Date(NOW.getTime() - 60_000),
          NOW,
        ],
      );
    }

    const lifecycle = new DrizzleChallengeLifecyclePersistence(database.client);
    const challenge = new CreateChallengeUseCase(
      lifecycle,
      new DrizzleChallengeRiskBootstrap(),
      new FixedBrokerDay(),
      new FixedClock(NOW),
      new RandomIds(),
    );
    const persistence = new DrizzleCommercePersistence(database.client);
    const checkout = new CreateChallengeOrderUseCase(
      persistence,
      challenge,
      new DrizzleActiveChallengeRuleResolver(database.client),
      new FixedClock(NOW),
      new RandomIds(),
    );
    const created = await checkout.execute({
      userId: USER_ID,
      idempotencyKey: "mixed-bundle",
      items: [
        { challengeProductId: first.id as ChallengeProductId, quantity: 2 },
        { challengeProductId: second.id as ChallengeProductId, quantity: 1 },
      ],
    });
    expect(created.orders).toHaveLength(1);
    expect(created.orders[0]?.items).toHaveLength(3);
    expect(created.totalFinalAmount).toBe("40.00000000");
    const lineage = await database.client.query<
      { orders: number; items: number; reserved: number } & Record<string, unknown>
    >(
      `SELECT
         (SELECT COUNT(*)::int FROM challenge_orders WHERE checkout_id=$1) AS orders,
         (SELECT COUNT(*)::int FROM challenge_order_items item
           JOIN challenge_orders orders ON orders.id=item.order_id WHERE orders.checkout_id=$1) AS items,
         (SELECT SUM(reserved_quantity)::int FROM challenge_inventory_windows) AS reserved`,
      [created.checkoutId],
    );
    expect(lineage.rows[0]).toEqual({ orders: 1, items: 3, reserved: 3 });

    const fulfillment = new FulfillPaidChallengeOrderUseCase(
      persistence,
      challenge,
      new FixedClock(NOW),
    );
    const paymentPersistence = new DrizzlePaymentPersistence(database.client);
    const reservedPayment = await paymentPersistence.reservePaymentIntent({
      id: randomUUID(),
      publicPaymentId: randomUUID(),
      publicCheckoutId: created.publicCheckoutId,
      userId: USER_ID,
      idempotencyKey: `${USER_ID}:atomic-bundle-payment`,
      createdAt: NOW,
    });
    const paymentId = reservedPayment.payment.id;
    const providerInvoice = Object.freeze({
      id: "plisio-bundle-root",
      orderId: reservedPayment.payment.publicPaymentId,
      amount: created.totalFinalAmount,
      currency: "USD",
      status: "new",
      checkoutLink: "https://plisio.net/invoice/plisio-bundle-root",
      expiresAt: new Date(NOW.getTime() + 60 * 60_000),
      createdAt: NOW,
      cryptoAmount: "0.000350000000000000",
      cryptoCurrency: "BTC",
      receivedAmount: "0",
      confirmations: 0,
      parentId: null,
      childIds: Object.freeze([]),
      switchId: null,
    });
    await paymentPersistence.bindPaymentInvoice({
      paymentId,
      invoice: providerInvoice,
      boundAt: NOW,
      nextReconciliationAt: new Date(NOW.getTime() + 60_000),
    });
    const settlement = new PaymentSettlementService(
      paymentPersistence,
      fulfillment,
      { sourceCurrency: "USD", reconciliationStaleSeconds: 60 },
      new FixedClock(NOW),
    );
    const completedInvoice = Object.freeze({
      ...providerInvoice,
      status: "completed",
      receivedAmount: "0.000350000000000000",
      confirmations: 2,
    });
    await expect(settlement.apply({ invoice: completedInvoice, trigger: "ADMIN" })).resolves.toBe(
      true,
    );
    await expect(settlement.apply({ invoice: completedInvoice, trigger: "ADMIN" })).resolves.toBe(
      true,
    );
    const fulfilled = await database.client.query<
      { challenges: number; fulfilled_items: number; sold: number; reserved: number } & Record<
        string,
        unknown
      >
    >(
      `SELECT
         (SELECT COUNT(*)::int FROM challenges WHERE challenge_order_item_id IS NOT NULL) AS challenges,
         (SELECT COUNT(*)::int FROM challenge_order_items WHERE status='FULFILLED') AS fulfilled_items,
         (SELECT SUM(sold_quantity)::int FROM challenge_inventory_windows) AS sold,
         (SELECT SUM(reserved_quantity)::int FROM challenge_inventory_windows) AS reserved`,
      [],
    );
    expect(fulfilled.rows[0]).toEqual({
      challenges: 3,
      fulfilled_items: 3,
      sold: 3,
      reserved: 0,
    });

    const lineages = await database.client.query<{
      phases: number;
      attempts: number;
      accounts: number;
      invalid: number;
    }>(
      `SELECT
      (SELECT COUNT(*)::int FROM challenge_phases) AS phases,
      (SELECT COUNT(*)::int FROM challenge_phase_attempts) AS attempts,
      (SELECT COUNT(*)::int FROM trading_accounts WHERE purpose='CHALLENGE') AS accounts,
      (SELECT COUNT(*)::int FROM challenge_phases WHERE phase_number<>1 OR profit_target_pct<>12) AS invalid`,
      [],
    );
    expect(lineages.rows[0]).toEqual({ phases: 3, attempts: 3, accounts: 3, invalid: 0 });
    const capturedVersions = await database.client.query<{ invalid: number }>(
      `SELECT COUNT(*)::int AS invalid FROM challenges c
         JOIN challenge_phases p ON p.challenge_id=c.id
         JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id
         JOIN trading_accounts t ON t.id=a.trading_account_id
        WHERE c.model_rule_version_id<>md5('pipzora:rule:PIPZORA_ONE_STEP:2')::uuid
           OR p.rule_snapshot->>'consistencyPercent'<>'35.00000000'
           OR t.rule_snapshot->>'consistencyPercent'<>'35.00000000'
           OR t.rule_snapshot_version<>2`,
      [],
    );
    expect(capturedVersions.rows[0]?.invalid).toBe(0);
    const rules = await database.client.query<{ rule_snapshot: Record<string, unknown> }>(
      "SELECT rule_snapshot FROM trading_accounts WHERE purpose='CHALLENGE'",
      [],
    );
    for (const row of rules.rows)
      expect(row.rule_snapshot).toMatchObject({
        businessModel: "ONE_STEP_2026_10",
        dailyLossPercent: "2.00000000",
        overallLossPercent: "4.00000000",
        consistencyPercent: "35.00000000",
        dailyReferenceMode: "EOD_CLOSED_BALANCE",
        brokerTimeZone: "UTC",
        maxDrawdownLock: false,
      });

    const lateCheckout = await checkout.execute({
      userId: USER_ID,
      idempotencyKey: "late-bundle",
      items: [{ challengeProductId: first.id as ChallengeProductId, quantity: 1 }],
    });
    expect(await new DrizzleChallengeInventory(database.client).reapExpired(LATE)).toBe(1);
    const latePaymentId = randomUUID();
    const latePublicPaymentId = randomUUID();
    await database.client.query(
      `INSERT INTO payments
         (id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,asset,status,
          provider,provider_metadata,confirmed_at,created_at,updated_at,version)
       VALUES ($1,$2,$3,$4,'CHALLENGE_PURCHASE',$5,'BTC','CONFIRMED','TEST','{}',$6,$7,$6,0)`,
      [
        latePaymentId,
        latePublicPaymentId,
        randomUUID(),
        USER_ID,
        lateCheckout.checkoutId,
        LATE,
        NOW,
      ],
    );
    const lateFulfillment = new FulfillPaidChallengeOrderUseCase(
      persistence,
      challenge,
      new FixedClock(LATE),
    );
    expect(await lateFulfillment.execute(lateCheckout.checkoutId, latePaymentId)).toMatchObject({
      status: "MANUAL_REVIEW",
    });
    expect(await lateFulfillment.execute(lateCheckout.checkoutId, latePaymentId)).toMatchObject({
      status: "MANUAL_REVIEW",
    });
    const lateState = await database.client.query<
      {
        checkout: string;
        payment: string;
        review_reason: string | null;
        orders: string[];
        challenges: number;
        reviews: number;
      } & Record<string, unknown>
    >(
      `SELECT
         (SELECT status FROM challenge_checkouts WHERE id=$1) AS checkout,
         (SELECT status FROM payments WHERE id=$2) AS payment,
         (SELECT manual_review_reason FROM payments WHERE id=$2) AS review_reason,
         (SELECT array_agg(status ORDER BY id) FROM challenge_orders WHERE checkout_id=$1) AS orders,
         (SELECT COUNT(*)::int FROM challenges c JOIN challenge_orders o ON o.id=c.challenge_order_id
           WHERE o.checkout_id=$1) AS challenges,
         (SELECT COUNT(*)::int FROM outbox_messages
           WHERE aggregate_id=$1 AND event_type='ChallengeBundlePaymentManualReviewRequired') AS reviews`,
      [lateCheckout.checkoutId, latePaymentId],
    );
    expect(lateState.rows[0]).toEqual({
      checkout: "MANUAL_REVIEW",
      payment: "MANUAL_REVIEW",
      review_reason: "RESERVATION_EXPIRED",
      orders: ["MANUAL_REVIEW"],
      challenges: 0,
      reviews: 1,
    });

    const manual = new ManualBundleFulfillmentUseCase(database.client, lateFulfillment);
    expect(
      await manual.execute({
        publicPaymentId: latePublicPaymentId,
        adminId: ADMIN_ID,
        reason: "Verified settled payment and explicitly allocated available stock",
        allocatedAt: LATE,
      }),
    ).toMatchObject({ status: "COMPLETED" });
    expect(
      await manual.execute({
        publicPaymentId: latePublicPaymentId,
        adminId: ADMIN_ID,
        reason: "Verified settled payment and explicitly allocated available stock",
        allocatedAt: LATE,
      }),
    ).toMatchObject({ status: "COMPLETED" });
    const resolved = await database.client.query<
      { challenges: number; sold: number; allocations: number } & Record<string, unknown>
    >(
      `SELECT
         (SELECT COUNT(*)::int FROM challenges WHERE challenge_order_item_id IS NOT NULL) AS challenges,
         (SELECT SUM(sold_quantity)::int FROM challenge_inventory_windows) AS sold,
         (SELECT COUNT(*)::int FROM rule_audit_history
           WHERE target_entity=$1 AND attribute_name='manual_inventory_allocation') AS allocations`,
      [`challenge_checkout:${lateCheckout.checkoutId}`],
    );
    expect(resolved.rows[0]).toEqual({ challenges: 4, sold: 4, allocations: 1 });

    const rollbackCheckout = await checkout.execute({
      userId: USER_ID,
      idempotencyKey: "rollback-bundle",
      items: [{ challengeProductId: first.id as ChallengeProductId, quantity: 1 }],
    });
    const rollbackPaymentId = randomUUID();
    await database.client.query(
      `INSERT INTO payments
         (id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,asset,status,
          provider,provider_metadata,confirmed_at,created_at,updated_at,version)
       VALUES ($1,$2,$3,$4,'CHALLENGE_PURCHASE',$5,'BTC','CONFIRMED','TEST','{}',$6,$6,$6,0)`,
      [rollbackPaymentId, randomUUID(), randomUUID(), USER_ID, rollbackCheckout.checkoutId, NOW],
    );
    const failingChallenge = new CreateChallengeUseCase(
      lifecycle,
      new FailingRiskBootstrap(),
      new FixedBrokerDay(),
      new FixedClock(NOW),
      new RandomIds(),
    );
    const failingFulfillment = new FulfillPaidChallengeOrderUseCase(
      persistence,
      failingChallenge,
      new FixedClock(NOW),
    );
    await expect(
      failingFulfillment.execute(rollbackCheckout.checkoutId, rollbackPaymentId),
    ).rejects.toThrow("forced challenge bootstrap failure");
    const rolledBack = await database.client.query<
      {
        reservation_status: string;
        reserved: number;
        sold: number;
        challenges: number;
      } & Record<string, unknown>
    >(
      `SELECT
         (SELECT reservation.status FROM challenge_inventory_reservations reservation
           JOIN challenge_checkouts checkout ON checkout.inventory_reservation_id=reservation.id
          WHERE checkout.id=$1) AS reservation_status,
         (SELECT SUM(reserved_quantity)::int FROM challenge_inventory_windows) AS reserved,
         (SELECT SUM(sold_quantity)::int FROM challenge_inventory_windows) AS sold,
         (SELECT COUNT(*)::int FROM challenges challenge
           JOIN challenge_orders orders ON orders.id=challenge.challenge_order_id
          WHERE orders.checkout_id=$1) AS challenges`,
      [rollbackCheckout.checkoutId],
    );
    expect(rolledBack.rows[0]).toEqual({
      reservation_status: "ACTIVE",
      reserved: 1,
      sold: 4,
      challenges: 0,
    });

    expect(await fulfillment.execute(rollbackCheckout.checkoutId, rollbackPaymentId)).toMatchObject(
      {
        status: "COMPLETED",
      },
    );
    const retried = await database.client.query<
      { reservation_status: string; reserved: number; sold: number; challenges: number } & Record<
        string,
        unknown
      >
    >(
      `SELECT
         (SELECT reservation.status FROM challenge_inventory_reservations reservation
           JOIN challenge_checkouts checkout ON checkout.inventory_reservation_id=reservation.id
          WHERE checkout.id=$1) AS reservation_status,
         (SELECT SUM(reserved_quantity)::int FROM challenge_inventory_windows) AS reserved,
         (SELECT SUM(sold_quantity)::int FROM challenge_inventory_windows) AS sold,
         (SELECT COUNT(*)::int FROM challenges challenge
           JOIN challenge_orders orders ON orders.id=challenge.challenge_order_id
          WHERE orders.checkout_id=$1) AS challenges`,
      [rollbackCheckout.checkoutId],
    );
    expect(retried.rows[0]).toEqual({
      reservation_status: "CONSUMED",
      reserved: 0,
      sold: 5,
      challenges: 1,
    });
  });
});
