import { NowPaymentsTestRig, testPaymentPolicy } from "../commerce/testing/nowpayments-test-rig.js";
/**
 * PV-PROD-READY-001 P0-7: checkout on the catalog a normal deploy produces.
 *
 * The migrate job always runs the rolling bootstrap after migrations (`packages/database/src/migrations/cli.ts`
 * -> `runRollingBootstrapJob` -> `flipRollingCatalog`). It retires the 9..99 One-Step rows, writes One-Step
 * rows at the PUBLISHED rolling prices and activates Two-Step (spec 9.1, D-73). This file buys every ACTIVE
 * product of that catalog through the service the purchase controller calls, settles it and checks the
 * provisioned challenge. It also covers an Admin price publication (D14) and a second bootstrap run, and
 * proves a contradictory catalog row is still refused.
 *
 * Every pool of this file uses the adoption runner name, so the bootstrap's session fence admits it (the
 * same convention as `packages/database/src/rolling-bootstrap.integration.test.ts`).
 */
import { randomUUID } from "node:crypto";
import {
  ROLLING_ADOPTION_RUNNER_APPLICATION_NAME,
  bootstrapEmptyRollingAuthority,
  readAuthorityState,
} from "@propfirm/database";
import type { IsolatedTestDatabase } from "@propfirm/database/test-utils";
import { MockPaymentProvider } from "@propfirm/providers";
import { decimalFromString } from "@propfirm/shared/decimal";
import type { Clock } from "@propfirm/shared/time";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  openFactoryDatabase,
  seedAdmin,
  seedUser,
  type SeededAdmin,
} from "../affiliates/affiliate-test-fixtures.js";
import { CreateChallengeUseCase } from "../challenges/application/index.js";
import {
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeRiskBootstrap,
  UtcEvaluationTradingDay,
} from "../challenges/infrastructure/index.js";
import { CreateChallengeOrderUseCase } from "../commerce/application/create-challenge-order.js";
import { FulfillPaidChallengeOrderUseCase } from "../commerce/application/fulfill-paid-challenge-order.js";
import { buildProductSnapshot } from "../commerce/domain/index.js";
import { DrizzleActiveChallengeRuleResolver } from "../commerce/infrastructure/drizzle-active-challenge-rule-resolver.js";
import { DrizzleCommercePersistence } from "../commerce/infrastructure/drizzle-commerce-persistence.js";
import { DrizzlePaymentPersistence } from "../commerce/infrastructure/drizzle-payment-persistence.js";
import {
  ALLOW_ALL_ELIGIBILITY,
  type IssueResult,
  type RollingObligationView,
} from "./billing-port.js";
import { BillingRouter } from "./billing-router.js";
import { InitiateBillingPayment } from "./initiate-billing-payment.js";
import { LegacyBillingRetirement } from "./legacy-billing-retirement.js";
import { RollingBillingService } from "./rolling-billing-service.js";
import { SubscriptionPriceService } from "./subscription-price-service.js";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });
// pg reads PGAPPNAME at every connect: the isolated pool and the bootstrap are the runner (session fence).
process.env["PGAPPNAME"] = ROLLING_ADOPTION_RUNNER_APPLICATION_NAME;

/** Spec 9.1 / D-73 written out independently of the code under test (exact decimal strings). */
const APPROVED: Readonly<Record<"ONE_STEP" | "TWO_STEP", Readonly<Record<string, string>>>> = {
  ONE_STEP: {
    "10000.00000000": "14.99000000",
    "25000.00000000": "29.99000000",
    "50000.00000000": "49.99000000",
    "100000.00000000": "69.99000000",
    "200000.00000000": "119.99000000",
  },
  TWO_STEP: {
    "10000.00000000": "11.99000000",
    "25000.00000000": "23.99000000",
    "50000.00000000": "39.99000000",
    "100000.00000000": "55.99000000",
    "200000.00000000": "95.99000000",
  },
};
const MODEL_CODE = {
  ONE_STEP: "PROP_VENTURAS_ONE_STEP",
  TWO_STEP: "PROP_VENTURAS_TWO_STEP",
} as const;

/** Exact decimal equality (the provider invoice may carry fewer trailing zeros). */
const decimalEquals = (left: string, right: string): boolean =>
  decimalFromString(left).equals(decimalFromString(right));

interface CatalogRow extends Record<string, unknown> {
  id: string;
  product_version: number;
  challenge_type: "ONE_STEP" | "TWO_STEP";
  account_size: string;
  base_price: string;
  billing_kind: "ONE_TIME" | "WEEKLY";
  currency: string;
  status: string;
  model_id: string;
  model_rule_version_id: string;
  model_code: string;
}

const CATALOG_SELECT = `
  SELECT p.id, p.product_version, p.challenge_type, p.account_size::text AS account_size,
         p.base_price::text AS base_price, p.billing_kind, p.currency, p.status, p.model_id,
         p.model_rule_version_id, m.model_code
    FROM challenge_products p JOIN challenge_models m ON m.id = p.model_id
   WHERE p.billing_kind = 'WEEKLY'`;

describe("rolling checkout after the migrate-job bootstrap (P0-7)", () => {
  let db: IsolatedTestDatabase;
  let admin: SeededAdmin;
  const clock: Clock = { now: () => new Date() };
  let provider: MockPaymentProvider;
  let rolling: RollingBillingService;
  let payments: DrizzlePaymentPersistence;
  let initiation: InitiateBillingPayment;
  let settlement: NowPaymentsTestRig;
  let resolver: DrizzleActiveChallengeRuleResolver;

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
  const activeCatalog = async () =>
    (
      await q<CatalogRow>(
        `${CATALOG_SELECT} AND p.status = 'ACTIVE' ORDER BY p.challenge_type, p.account_size`,
      )
    ).rows;
  const catalogFingerprint = async () =>
    (
      await q<CatalogRow>(
        `${CATALOG_SELECT} ORDER BY p.challenge_type, p.account_size, p.product_version`,
      )
    ).rows
      .map((r) => `${r.id}:${r.status}:${r.base_price}`)
      .join("|");

  beforeAll(async () => {
    db = await openFactoryDatabase();
    // The migrate job: migrations are applied above, then the real bootstrap on the empty database.
    const boot = await bootstrapEmptyRollingAuthority(db.client.pool);
    expect(boot.kind).toBe("ACTIVATED");
    admin = await seedAdmin(db, new Date());
    const creation = new CreateChallengeUseCase(
      new DrizzleChallengeLifecyclePersistence(db.client),
      new DrizzleChallengeRiskBootstrap(),
      new UtcEvaluationTradingDay(),
      clock,
      { generate: randomUUID },
    );
    const commerce = new DrizzleCommercePersistence(db.client);
    resolver = new DrizzleActiveChallengeRuleResolver(db.client);
    const orders = new CreateChallengeOrderUseCase(commerce, creation, resolver, clock, {
      generate: randomUUID,
    });
    const fulfillment = new FulfillPaidChallengeOrderUseCase(commerce, creation, clock);
    rolling = new RollingBillingService({
      database: db.client,
      clock,
      orders,
      fulfillment,
      eligibility: ALLOW_ALL_ELIGIBILITY,
    });
    const router = new BillingRouter(new LegacyBillingRetirement(db.client, clock), rolling);
    payments = new DrizzlePaymentPersistence(db.client, router);
    provider = new MockPaymentProvider({ clock });
    initiation = new InitiateBillingPayment(router, payments, provider, testPaymentPolicy());
    settlement = new NowPaymentsTestRig({
      persistence: payments,
      provider,
      fulfillment,
      clock,
      billing: router,
    });
  });

  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  function issued(result: IssueResult): RollingObligationView {
    if (result.outcome !== "ISSUED") throw new Error(`NOT_ISSUED:${JSON.stringify(result)}`);
    return result.obligation;
  }

  /** The purchase the controller makes (`RollingBillingService.issue`), then invoice and settlement. */
  async function buyAndSettle(productId: string) {
    const userId = await seedUser(db, new Date());
    const obligation = issued(
      await rolling.issue({
        userId,
        kind: "PURCHASE",
        productId,
        weeks: 1,
        idempotencyKey: randomUUID(),
      }),
    );
    const created = await initiation.execute({
      userId,
      obligationId: obligation.obligationId,
      idempotencyKey: randomUUID(),
    });
    const payment = await payments.getPaymentByPublicId(created.paymentId);
    const invoice = await provider.getInvoice(payment.providerReference!);
    await settlement.apply({
      invoice: { ...invoice, status: "completed", receivedAmount: "0.001" },
      trigger: "SCHEDULED",
    });
    const settled = await row<{
      state: string;
      amount: string;
      unit_price: string;
      price_version_id: string;
      plan: string;
      account_size: string;
      challenge_type: string;
      original_account_size: string;
      challenge_model_id: string;
      phases: number;
      step_count: number;
      phase_model_code: string;
      phase_target: string;
      order_final: string;
      receipt_amounts: string[];
    }>(
      `SELECT o.state, o.amount::text AS amount, o.unit_price::text AS unit_price, o.price_version_id,
              s.plan, s.account_size::text AS account_size, c.challenge_type,
              c.original_account_size::text AS original_account_size, c.challenge_model_id,
              (SELECT count(*)::int FROM challenge_phases ph WHERE ph.challenge_id = c.id) AS phases,
              (SELECT (ph.rule_snapshot->>'stepCount')::int FROM challenge_phases ph
                WHERE ph.challenge_id = c.id AND ph.phase_number = 1) AS step_count,
              (SELECT ph.rule_snapshot->>'modelId' FROM challenge_phases ph
                WHERE ph.challenge_id = c.id AND ph.phase_number = 1) AS phase_model_code,
              (SELECT ph.profit_target_pct::text FROM challenge_phases ph
                WHERE ph.challenge_id = c.id AND ph.phase_number = 1) AS phase_target,
              (SELECT co.final_amount::text FROM challenge_orders co WHERE co.checkout_id = s.initial_checkout_id) AS order_final,
              (SELECT array_agg(DISTINCT e.amount::text) FROM ledger_transactions t
                 JOIN ledger_entries e ON e.ledger_transaction_id = t.id WHERE t.source_id = $2) AS receipt_amounts
         FROM billing_obligations o
         JOIN weekly_subscriptions s ON s.id = o.subscription_id
         JOIN challenges c ON c.id = s.evaluation_challenge_id
        WHERE o.id = $1`,
      [obligation.obligationId, payment.id],
    );
    return { userId, obligation, settled: { ...settled, invoice_amount: invoice.amount } };
  }

  it("the bootstrap left the generation LIVE with the ten rolling products ACTIVE and the 9..99 rows RETIRED", async () => {
    expect((await readAuthorityState(db.client.pool)).phase).toBe("LIVE");
    const active = await activeCatalog();
    expect(
      active.map((r) => [r.challenge_type, r.account_size, r.base_price, r.model_code]),
    ).toEqual(
      (["ONE_STEP", "TWO_STEP"] as const).flatMap((plan) =>
        Object.entries(APPROVED[plan]).map(([size, price]) => [
          plan,
          size,
          price,
          MODEL_CODE[plan],
        ]),
      ),
    );
    const retired = (
      await q<{ base_price: string }>(
        `SELECT base_price::text AS base_price FROM challenge_products
          WHERE challenge_type = 'ONE_STEP' AND billing_kind = 'WEEKLY' AND status = 'RETIRED'
          ORDER BY account_size`,
      )
    ).rows.map((r) => r.base_price);
    expect(retired).toEqual([
      "9.00000000",
      "19.00000000",
      "29.00000000",
      "49.00000000",
      "99.00000000",
    ]);
  });

  it("A: every ACTIVE product is bought and settled at its published price and provisions its own plan and size", async () => {
    const active = await activeCatalog();
    expect(active).toHaveLength(10);
    for (const product of active) {
      const { settled } = await buyAndSettle(product.id);
      const price = APPROVED[product.challenge_type][product.account_size];
      if (price === undefined) throw new Error(`UNEXPECTED_PRODUCT: ${product.account_size}`);
      expect({ product: `${product.challenge_type}/${product.account_size}`, ...settled }).toEqual({
        product: `${product.challenge_type}/${product.account_size}`,
        state: "SETTLED",
        amount: price,
        unit_price: price,
        price_version_id: settled.price_version_id,
        plan: product.challenge_type,
        account_size: product.account_size,
        challenge_type: product.challenge_type,
        original_account_size: product.account_size,
        challenge_model_id: product.model_id,
        // Phase 1 opens at purchase; a Two-Step phase 2 is created when phase 1 qualifies.
        phases: 1,
        step_count: product.challenge_type === "ONE_STEP" ? 1 : 2,
        phase_model_code: MODEL_CODE[product.challenge_type],
        phase_target: product.challenge_type === "ONE_STEP" ? "12.00000000" : "6.00000000",
        order_final: price,
        receipt_amounts: [price],
        invoice_amount: settled.invoice_amount,
      });
      expect(settled.invoice_amount).not.toBeNull();
      expect(decimalEquals(settled.invoice_amount!, price)).toBe(true);
      const version = await row<{ version: number; status: string; unit_price: string }>(
        `SELECT version, status, unit_price::text AS unit_price FROM subscription_price_versions WHERE id = $1`,
        [settled.price_version_id],
      );
      expect(version).toEqual({ version: 1, status: "PUBLISHED", unit_price: price });
    }
  });

  it("B: a RETIRED 9..99 product is refused by the purchase service and by the product snapshot", async () => {
    const retired = await row<CatalogRow>(
      `${CATALOG_SELECT} AND p.status = 'RETIRED' AND p.challenge_type = 'ONE_STEP' AND p.account_size = 10000`,
    );
    expect(retired.base_price).toBe("9.00000000");
    const userId = await seedUser(db, new Date());
    await expect(
      rolling.issue({
        userId,
        kind: "PURCHASE",
        productId: retired.id,
        weeks: 1,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "WEEKLY_PRODUCT_NOT_SALEABLE" });
    // The snapshot itself (commerce order, bundle and competition callers) refuses the retired row.
    const successor = await row<CatalogRow>(
      `${CATALOG_SELECT} AND p.status = 'ACTIVE' AND p.challenge_type = 'ONE_STEP' AND p.account_size = 10000`,
    );
    const rules = await resolver.current(successor.id);
    expect(() =>
      buildProductSnapshot(
        {
          id: retired.id,
          productVersion: retired.product_version,
          challengeType: retired.challenge_type,
          accountSize: retired.account_size,
          basePrice: retired.base_price,
          billingKind: retired.billing_kind,
          currency: retired.currency,
          status: retired.status,
          modelId: retired.model_id,
          modelRuleVersionId: successor.model_rule_version_id,
        },
        rules.ruleSnapshot,
        rules.ruleSnapshotVersion,
      ),
    ).toThrow(expect.objectContaining({ code: "CHALLENGE_PRODUCT_NOT_ACTIVE" }));
    // The rule resolver (first step of every order and of a competition reward) refuses it too.
    await expect(resolver.current(retired.id)).rejects.toMatchObject({
      code: "CHALLENGE_RULE_CONFIGURATION_INVALID",
    });
  });

  it("C: after an Admin publishes version 2 the purchase charges version 2; a second bootstrap run changes nothing", async () => {
    const product = await row<CatalogRow>(
      `${CATALOG_SELECT} AND p.status = 'ACTIVE' AND p.challenge_type = 'TWO_STEP' AND p.account_size = 50000`,
    );
    const before = await catalogFingerprint();
    const v2 = await new SubscriptionPriceService(db.client).publish(admin.adminId, {
      plan: "TWO_STEP",
      size: "50000",
      unitPrice: "44.50000000",
      reason: "P0-7 version 2 checkout test",
      expectedVersion: 1,
    });
    expect([v2.version, v2.unitPrice]).toEqual([2, "44.50000000"]);
    // State (2): publication writes only subscription_price_versions; the catalog row is untouched.
    expect(await catalogFingerprint()).toBe(before);
    const afterPublication = await buyAndSettle(product.id);
    expect(afterPublication.settled).toMatchObject({
      state: "SETTLED",
      amount: "44.50000000",
      unit_price: "44.50000000",
      price_version_id: v2.id,
      order_final: "44.50000000",
      receipt_amounts: ["44.50000000"],
      challenge_type: "TWO_STEP",
      original_account_size: "50000.00000000",
      step_count: 2,
      phase_model_code: "PROP_VENTURAS_TWO_STEP",
    });

    // State (3): the migrate job runs again on the next deploy. LIVE is a no-op: no re-flip.
    const again = await bootstrapEmptyRollingAuthority(db.client.pool);
    expect(again.kind).toBe("ALREADY_LIVE");
    expect(await catalogFingerprint()).toBe(before);
    const afterRerun = await buyAndSettle(product.id);
    expect(afterRerun.settled).toMatchObject({
      state: "SETTLED",
      amount: "44.50000000",
      price_version_id: v2.id,
      challenge_type: "TWO_STEP",
    });
  });

  it("D: a contradictory ACTIVE catalog row is still refused with CHALLENGE_PRODUCT_CONFIGURATION_INVALID", async () => {
    const one = await row<CatalogRow>(
      `${CATALOG_SELECT} AND p.status = 'ACTIVE' AND p.challenge_type = 'ONE_STEP' AND p.account_size = 10000`,
    );
    const two = await row<CatalogRow>(
      `${CATALOG_SELECT} AND p.status = 'ACTIVE' AND p.challenge_type = 'TWO_STEP' AND p.account_size = 10000`,
    );
    const oneRules = await resolver.current(one.id);
    const twoRules = await resolver.current(two.id);
    const asPersisted = (r: CatalogRow) => ({
      id: r.id,
      productVersion: r.product_version,
      challengeType: r.challenge_type,
      accountSize: r.account_size,
      basePrice: r.base_price,
      billingKind: r.billing_kind,
      currency: r.currency,
      status: r.status,
      modelId: r.model_id,
      modelRuleVersionId: r.model_rule_version_id,
    });
    // The untouched rows are accepted (control).
    expect(
      buildProductSnapshot(asPersisted(one), oneRules.ruleSnapshot, oneRules.ruleSnapshotVersion)
        .basePrice,
    ).toBe("14.99000000");
    expect(
      buildProductSnapshot(asPersisted(two), twoRules.ruleSnapshot, twoRules.ruleSnapshotVersion)
        .challengeType,
    ).toBe("TWO_STEP");
    const corrupt: Array<[string, CatalogRow, typeof oneRules]> = [
      ["superseded 9..99 price", { ...one, base_price: "9.00000000" }, oneRules],
      ["the other plan's price", { ...one, base_price: "11.99000000" }, oneRules],
      ["a version 2 price on the catalog row", { ...two, base_price: "44.50000000" }, twoRules],
      ["wrong currency", { ...one, currency: "EUR" }, oneRules],
      ["non-canonical size", { ...one, account_size: "15000.00000000" }, oneRules],
      ["Two-Step row under the One-Step rules", two, oneRules],
      ["Two-Step type on the One-Step model", { ...one, challenge_type: "TWO_STEP" }, oneRules],
    ];
    for (const [label, product, rules] of corrupt) {
      let code: string | undefined;
      try {
        buildProductSnapshot(asPersisted(product), rules.ruleSnapshot, rules.ruleSnapshotVersion);
      } catch (error: unknown) {
        code = (error as { code?: string }).code;
      }
      expect([label, code]).toEqual([label, "CHALLENGE_PRODUCT_CONFIGURATION_INVALID"]);
    }
  });
});
