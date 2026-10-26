import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import type { JsonObject } from "@propfirm/contracts/api";
import type { UserId } from "@propfirm/contracts/ids";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { withTransaction } from "@propfirm/database";
import { decimalFromString } from "@propfirm/shared/decimal";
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
  FulfillPaidChallengeOrderUseCase,
  ManualBundleFulfillmentUseCase,
  PaymentSettlementService,
} from "../application/index.js";
import { DrizzleActiveChallengeRuleResolver } from "./drizzle-active-challenge-rule-resolver.js";
import { DrizzleBundleAdministration } from "./drizzle-bundle-administration.js";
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
  readonly base_price: string;
  readonly product_version: number;
  readonly model_rule_version_id: string;
}

describe("Historical mixed bundle replay through immutable migration 0044", () => {
  let database: IsolatedTestDatabase;
  let historicalFolder: string;

  beforeAll(async () => {
    historicalFolder = await mkdtemp(join(tmpdir(), "legacy-purge-bundle-pre45-"));
    await mkdir(join(historicalFolder, "meta"));
    const journal = JSON.parse(
      await readFile(join(migrationsFolder, "meta", "_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    const entries = journal.entries.filter((entry) => Number(entry.tag.slice(0, 4)) <= 44);
    await writeFile(
      join(historicalFolder, "meta", "_journal.json"),
      JSON.stringify({ ...journal, entries }),
    );
    await Promise.all(
      entries.map((entry) =>
        copyFile(
          join(migrationsFolder, `${entry.tag}.sql`),
          join(historicalFolder, `${entry.tag}.sql`),
        ),
      ),
    );
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: historicalFolder,
    });
    // This database stops before migration 0057, so the applied catalog still carries the
    // pre-rename brand. Apply the same catalog rewrite 0057 makes (code and display name) so the
    // current code is exercised against the stored state a migrated deployment has.
    await database.client.query(
      `UPDATE challenge_models
          SET model_code = 'PROP_VENTURAS_' || substr(model_code, 9),
              model_name = regexp_replace(model_name, '^Pipzora ', 'Prop Venturas ')
        WHERE model_code LIKE 'PIPZORA\\_%'`,
      [],
    );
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
    }
    if (historicalFolder) await rm(historicalFolder, { recursive: true, force: true });
  });

  it("returns an empty Admin bundle register before any weekly checkout", async () => {
    await expect(new DrizzleBundleAdministration(database.client).list()).resolves.toEqual([]);
  });

  it("replays persisted historical bundles exactly once and preserves late-payment manual review and rollback", async () => {
    // This isolated historical database stops at 0044. Persisted fixtures exercise
    // replay protections without restoring retired new-sale creation authority.
    const products = await database.client.query<ProductFact>(
      `SELECT product.id,product.model_id,product.account_size::text,product.base_price::text,product.product_version,product.model_rule_version_id
         FROM challenge_products product JOIN challenge_models model ON model.id=product.model_id
        WHERE product.status='RETIRED' AND product.billing_kind='ONE_TIME' AND model.model_code='PROP_VENTURAS_ONE_STEP'
        ORDER BY product.account_size,product.model_id`,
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
    const retiredId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    await expect(
      new DrizzleCommerceReadPersistence(database.client).getProduct(retiredId),
    ).rejects.toMatchObject({ code: "CHALLENGE_PRODUCT_NOT_FOUND" });
    await expect(
      new DrizzleActiveChallengeRuleResolver(database.client).current(retiredId),
    ).rejects.toMatchObject({ code: "CHALLENGE_RULE_CONFIGURATION_INVALID" });
    await expect(
      new DrizzleActiveChallengeRuleResolver(database.client).current(publicCatalog[0]!.id),
    ).rejects.toMatchObject({ code: "CHALLENGE_RULE_CONFIGURATION_INVALID" });
    expect(
      (
        await database.client.query(
          "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations",
          [],
        )
      ).rows,
    ).toEqual([{ n: 45 }]);
    const first = products.rows.find((product) => Number(product.account_size) === 10000);
    const second = products.rows.find((product) => Number(product.account_size) === 25000);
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
    const weekly = publicCatalog.find((product) => product.accountSize === "10000.00000000")!;
    const weeklyCheckoutId = await insertChallengeCheckoutFixture(database, {
      userId: USER_ID,
      challengeProductId: weekly.id,
      productSnapshot: { fixture: "weekly-payment-rejection" },
      unitBaseAmount: "9",
      unitFinalAmount: "9",
      createdAt: NOW,
    });
    const weeklyCheckout = (
      await database.client.query<{ public_checkout_id: string }>(
        "SELECT public_checkout_id FROM challenge_checkouts WHERE id=$1",
        [weeklyCheckoutId],
      )
    ).rows[0]!;
    await expect(
      new DrizzlePaymentPersistence(database.client).reservePaymentIntent({
        id: randomUUID(),
        publicPaymentId: randomUUID(),
        publicCheckoutId: weeklyCheckout.public_checkout_id,
        userId: USER_ID,
        idempotencyKey: randomUUID(),
        createdAt: NOW,
      }),
    ).rejects.toThrow("BILLING_PAYMENT_PURPOSE_REQUIRED");
    expect(
      (
        await database.client.query("SELECT id FROM payments WHERE challenge_checkout_id=$1", [
          weeklyCheckoutId,
        ])
      ).rows,
    ).toEqual([]);
    const seedHistoricalBundle = async (
      key: string,
      lines: { product: ProductFact; quantity: number }[],
    ) => {
      const checkoutId = randomUUID(),
        publicCheckoutId = randomUUID(),
        orderId = randomUUID(),
        publicOrderId = randomUUID();
      const reservation = await new DrizzleChallengeInventory(database.client).reserve({
        userId: USER_ID,
        idempotencyKey: key,
        lines: lines.map((line) => ({
          modelId: line.product.model_id,
          accountSize: line.product.account_size,
          quantity: line.quantity,
        })),
        reservedAt: NOW,
      });
      // Materialize the historical purchased snapshot from this through-0044 catalog.
      // Current new-sale eligibility is deliberately not used for persisted replay.
      const historical = (
        await database.client.query<{ rule_snapshot: JsonObject; rule_version: number }>(
          `SELECT v.rule_version, jsonb_build_object(
          'schemaVersion',2,'businessModel','ONE_STEP_2026_10',
          'dailyReferenceMode','EOD_CLOSED_BALANCE','brokerTimeZone','UTC',
          'maxDrawdownType','TRAILING_BALANCE_REFERENCE','maxDrawdownLock',false,
          'challengeModelId',m.id,'modelRuleVersionId',v.id,'modelId',m.model_code,
          'modelNumber',m.model_number,'modelName',m.model_name,'challengeType',m.challenge_type,
          'stepCount',1,'ruleVersion',v.rule_version,
          'dailyLossPercent',v.daily_loss_percent::text,'overallLossPercent',v.overall_loss_percent::text,
          'consistencyPercent',v.consistency_percent::text,'durationDays',v.duration_days,
          'journeyMinimumTradingDays',v.journey_minimum_trading_days,
          'qualification',jsonb_build_object(
            'specialRuleType',v.special_rule_type,'precisionRequiredScore',v.precision_required_score,
            'precisionAveragePlannedRiskPercent',v.precision_average_planned_risk_percent::text,
            'precisionMaxBestDayPercent',v.precision_max_best_day_percent::text,
            'precisionMaxSingleDayLossPercent',v.precision_max_single_day_loss_percent::text,
            'axisMaxCombinedPlannedRiskPercent',v.axis_max_combined_planned_risk_percent::text),
          'permissions',jsonb_build_object(
            'eaBotsAllowed',v.ea_bots_allowed,'scalpingAllowed',v.scalping_allowed,
            'swingAllowed',v.swing_allowed,'overnightAllowed',v.overnight_allowed,
            'weekendAllowed',v.weekend_allowed,'copyTradingAllowed',v.copy_trading_allowed,
            'maximumOpenPositions',v.maximum_open_positions),
          'news',jsonb_build_object('enabled',false,'provider',v.news_provider,'impact',v.news_impact,
            'windowMinutes',v.news_window_minutes,'strikeLimit',v.news_strike_limit),
          'phases',(SELECT jsonb_agg(jsonb_build_object(
            'phaseNumber',p.phase_number,'profitTargetPercent',p.profit_target_percent::text,
            'minimumTradingDays',p.minimum_trading_days,'requiredProfitableDays',p.required_profitable_days,
            'requiredGreenDays',p.required_green_days,'qualifyingDayPercent',p.qualifying_day_percent::text,
            'requiredProfitableWeeks',p.required_profitable_weeks,'qualifyingWeekPercent',p.qualifying_week_percent::text
          ) ORDER BY p.phase_number) FROM challenge_model_phase_rules p WHERE p.rule_version_id=v.id)
        ) AS rule_snapshot
        FROM challenge_products product JOIN challenge_models m ON m.id=product.model_id
        JOIN challenge_model_rule_versions v ON v.id=product.model_rule_version_id
        WHERE product.id=$1`,
          [weekly.id],
        )
      ).rows[0]!;
      expect(historical).toMatchObject({
        rule_version: 2,
        rule_snapshot: { ruleVersion: 2, durationDays: 30 },
      });
      for (const line of lines) {
        expect(line.product.model_rule_version_id).toBe(
          historical.rule_snapshot["modelRuleVersionId"],
        );
      }
      const prepared = lines.map((line) => ({
        ...line,
        snapshot: {
          schemaVersion: 2,
          challengeProductId: line.product.id,
          challengeType: "ONE_STEP",
          accountSize: line.product.account_size,
          basePrice: line.product.base_price,
          currency: "USD",
          productVersion: line.product.product_version,
          challengeModelId: line.product.model_id,
          modelId: "PROP_VENTURAS_ONE_STEP",
          modelRuleVersionId: line.product.model_rule_version_id,
          ruleSnapshot: historical.rule_snapshot,
          ruleSnapshotVersion: historical.rule_version,
        },
      }));
      const quantity = lines.reduce((sum, line) => sum + line.quantity, 0);
      const total = lines
        .reduce(
          (sum, line) => sum.plus(decimalFromString(line.product.base_price).times(line.quantity)),
          decimalFromString("0"),
        )
        .toFixed(8);
      const representative = prepared[0]!;
      const items: string[] = [];
      await withTransaction(database.client.pool, async (tx) => {
        await tx.query(
          `INSERT INTO challenge_checkouts(id,public_checkout_id,user_id,challenge_product_id,inventory_reservation_id,checkout_kind,product_snapshot,quantity,unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,total_discount_amount,total_final_amount,currency,code_application_type,status,idempotency_key,request_fingerprint,created_at,updated_at) VALUES($1,$2,$3,$4,$5,'BUNDLE',$6::jsonb,$7,$8,0,$8,$9,0,$9,'USD','NONE','AWAITING_PAYMENT',$10,$10,$11,$11)`,
          [
            checkoutId,
            publicCheckoutId,
            USER_ID,
            representative.product.id,
            reservation.reservationId,
            JSON.stringify(representative.snapshot),
            quantity,
            representative.product.base_price,
            total,
            key,
            NOW,
          ],
        );
        await tx.query(
          `INSERT INTO challenge_orders(id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,discount_amount,final_amount,currency,code_application_type,status,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,0,$7,'USD','NONE','AWAITING_PAYMENT',$8,$8)`,
          [
            orderId,
            publicOrderId,
            checkoutId,
            USER_ID,
            representative.product.id,
            JSON.stringify(representative.snapshot),
            total,
            NOW,
          ],
        );
        let itemIndex = 0;
        for (const [index, line] of prepared.entries()) {
          const checkoutItemId = randomUUID(),
            lineTotal = decimalFromString(line.product.base_price).times(line.quantity).toFixed(8);
          await tx.query(
            `INSERT INTO challenge_checkout_items(id,checkout_id,line_index,challenge_product_id,product_snapshot,quantity,unit_base_amount,unit_discount_amount,unit_final_amount,line_base_amount,line_discount_amount,line_final_amount) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,0,$7,$8,0,$8)`,
            [
              checkoutItemId,
              checkoutId,
              index + 1,
              line.product.id,
              JSON.stringify(line.snapshot),
              line.quantity,
              line.product.base_price,
              lineTotal,
            ],
          );
          for (let index = 0; index < line.quantity; index++) {
            const itemId = randomUUID();
            items.push(itemId);
            itemIndex++;
            await tx.query(
              `INSERT INTO challenge_order_items(id,order_id,checkout_item_id,item_index,challenge_product_id,product_snapshot,unit_base_amount,unit_discount_amount,unit_final_amount,status) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,0,$7,'PENDING')`,
              [
                itemId,
                orderId,
                checkoutItemId,
                itemIndex,
                line.product.id,
                JSON.stringify(line.snapshot),
                line.product.base_price,
              ],
            );
          }
        }
      });
      return { checkoutId, publicCheckoutId, totalFinalAmount: total, orders: [{ items }] };
    };
    const created = await seedHistoricalBundle("historical-mixed-bundle", [
      { product: first, quantity: 2 },
      { product: second, quantity: 1 },
    ]);
    expect(created.orders).toHaveLength(1);
    expect(created.orders[0]?.items).toHaveLength(3);
    expect(created.totalFinalAmount).toBe("90.00000000");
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
    // Rule version ids are md5 keys of the original brand and are not re-keyed; resolve by natural key.
    const ruleVersionV2 = await database.client.query<{ id: string }>(
      `SELECT rv.id FROM challenge_model_rule_versions rv
         JOIN challenge_models m ON m.id=rv.model_id
        WHERE m.model_code='PROP_VENTURAS_ONE_STEP' AND rv.rule_version=2`,
      [],
    );
    expect(ruleVersionV2.rows).toHaveLength(1);
    const capturedVersions = await database.client.query<{ invalid: number }>(
      `SELECT COUNT(*)::int AS invalid FROM challenges c
         JOIN challenge_phases p ON p.challenge_id=c.id
         JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id
         JOIN trading_accounts t ON t.id=a.trading_account_id
        WHERE c.model_rule_version_id<>$1::uuid
           OR p.rule_snapshot->>'consistencyPercent'<>'35.00000000'
           OR t.rule_snapshot->>'consistencyPercent'<>'35.00000000'
           OR t.rule_snapshot_version<>2`,
      [ruleVersionV2.rows[0]!.id],
    );
    expect(capturedVersions.rows[0]?.invalid).toBe(0);
    const rules = await database.client.query<{ rule_snapshot: Record<string, unknown> }>(
      "SELECT rule_snapshot FROM trading_accounts WHERE purpose='CHALLENGE'",
      [],
    );
    for (const row of rules.rows)
      expect(row.rule_snapshot).toMatchObject({
        businessModel: "ONE_STEP_2026_10",
        ruleVersion: 2,
        durationDays: 30,
        dailyLossPercent: "2.00000000",
        overallLossPercent: "4.00000000",
        consistencyPercent: "35.00000000",
        dailyReferenceMode: "EOD_CLOSED_BALANCE",
        brokerTimeZone: "UTC",
        maxDrawdownLock: false,
      });

    const lateCheckout = await seedHistoricalBundle("historical-late-bundle", [
      { product: first, quantity: 1 },
    ]);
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

    const rollbackCheckout = await seedHistoricalBundle("historical-rollback-bundle", [
      { product: first, quantity: 1 },
    ]);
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
