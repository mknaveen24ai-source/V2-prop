import { NowPaymentsTestRig, testPaymentPolicy } from "../commerce/testing/nowpayments-test-rig.js";
/**
 * PV-ROLLING-MODEL-002 Phase 9 (design R8, S7-R1; T5) on a real PostgreSQL schema.
 *
 * A legacy obligation and a standalone-purchase payment are issued exactly as before the cutover, then
 * the owner generation moves to LIVE and the retired wiring (`BillingRouter(LegacyBillingRetirement,
 * null)`, so a rolling obligation cannot even be reached) is used. LIVE is final in a database, so the
 * scenarios run in order inside one database.
 */
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  setAuthorityStateForTest,
  setDatabaseRiskClock,
  withLegacyHistoryFixture,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { MockPaymentProvider, type PaymentInvoice } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CreateChallengeUseCase } from "../challenges/application/index.js";
import {
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeRiskBootstrap,
  UtcEvaluationTradingDay,
} from "../challenges/infrastructure/index.js";
import { FulfillPaidChallengeOrderUseCase } from "../commerce/application/fulfill-paid-challenge-order.js";
import { DrizzleCommercePersistence } from "../commerce/infrastructure/drizzle-commerce-persistence.js";
import { DrizzlePaymentPersistence } from "../commerce/infrastructure/drizzle-payment-persistence.js";
import { BillingRouter } from "./billing-router.js";
import { InitiateBillingPayment } from "./initiate-billing-payment.js";
import { LegacyBillingRetirement } from "./legacy-billing-retirement.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);
const AT = new Date("2026-10-17T12:00:00.000Z");
const clock: Clock = { now: () => new Date(AT) };

describe("legacy billing retirement against PostgreSQL (T5)", () => {
  let db: IsolatedTestDatabase;
  let provider: MockPaymentProvider;
  let retirement: LegacyBillingRetirement;
  let router: BillingRouter;
  let retiredPayments: DrizzlePaymentPersistence;
  let retiredInitiation: InitiateBillingPayment;
  let retiredSettlement: NowPaymentsTestRig;
  let productId: string;
  let display = 940000;

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AT);
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    await db.client.query(
      "UPDATE challenge_model_rule_versions SET effective_at=$1 WHERE status='ACTIVE'",
      [new Date("2026-01-01T00:00:00Z")],
    );
    await setDatabaseRiskClock(db, AT);
    const creation = new CreateChallengeUseCase(
      new DrizzleChallengeLifecyclePersistence(db.client),
      new DrizzleChallengeRiskBootstrap(),
      new UtcEvaluationTradingDay(),
      clock,
      { generate: randomUUID },
    );
    const commerce = new DrizzleCommercePersistence(db.client);
    const fulfillment = new FulfillPaidChallengeOrderUseCase(commerce, creation, clock);
    provider = new MockPaymentProvider({ clock });
    retirement = new LegacyBillingRetirement(db.client, clock);
    router = new BillingRouter(retirement, null);
    retiredPayments = new DrizzlePaymentPersistence(db.client, router);
    retiredInitiation = new InitiateBillingPayment(
      router,
      retiredPayments,
      provider,
      testPaymentPolicy(),
    );
    retiredSettlement = new NowPaymentsTestRig({
      persistence: retiredPayments,
      provider,
      fulfillment,
      clock,
      billing: router,
      standaloneRetirement: retirement,
    });
    productId = (
      await db.client.query<{ id: string }>(
        "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND challenge_type='ONE_STEP' AND account_size=10000 AND status='ACTIVE'",
        [],
      )
    ).rows[0]!.id;
  }, 60_000);

  afterAll(async () => {
    vi.useRealTimers();
    if (db !== undefined) {
      await db.close();
      await db.destroy();
    }
  });

  async function newUser() {
    const id = randomUUID();
    await db.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,$2,$3,$3,'ACTIVE',$4,$4)",
      [id, display++, `${id}@retirement.test`, AT],
    );
    return id;
  }

  /**
   * A calendar-shaped (pre-cutover) obligation planted as history through the migration 0068 seam:
   * no code can create one any more. The database stays on the pre-cutover catalog (the 9..99 rows),
   * and the checkout with its one unpaid order is planted as that history too, as the old purchase
   * left it: today's checkout refuses the superseded 9..99 catalog price (P0-7, spec 9.1).
   */
  async function legacyObligation(userId: string) {
    const checkout = {
      checkoutId: await insertChallengeCheckoutFixture(db, {
        userId,
        challengeProductId: productId,
        productSnapshot: {
          schemaVersion: 2,
          challengeProductId: productId,
          basePrice: "9.00000000",
        },
        unitBaseAmount: "9.00000000",
        unitFinalAmount: "9.00000000",
        status: "AWAITING_PAYMENT",
        createdAt: AT,
      }),
    };
    await db.client.query(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
          base_amount,discount_amount,final_amount,currency,code_application_type,status,
          created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,$5,'{}'::jsonb,9,0,9,'USD','NONE','AWAITING_PAYMENT',$6,$6,NULL,0)`,
      [randomUUID(), randomUUID(), checkout.checkoutId, userId, productId, AT],
    );
    const subscriptionId = randomUUID();
    const obligationId = randomUUID();
    const start = new Date("2026-10-19T00:00:00.000Z");
    const end = new Date("2026-10-26T00:00:00.000Z");
    await withLegacyHistoryFixture(db, async (tx) => {
      await tx.query(
        `INSERT INTO weekly_subscriptions(id,user_id,initial_checkout_id,account_size,weekly_fee,unlock_fee,renewal_anchor,billing_state,created_at,updated_at)
         VALUES($1,$2,$3,10000,9,27,$4,'PENDING',$5,$5)`,
        [subscriptionId, userId, checkout.checkoutId, start, AT],
      );
      await tx.query(
        `INSERT INTO billing_obligations(id,subscription_id,purpose,period_start,period_end,deadline,amount,commission_basis,state,idempotency_key,created_at,updated_at)
         VALUES($1,$2,'SUBSCRIPTION_PURCHASE',$3,$4,$3,9,9,'DUE',$5,$6,$6)`,
        [obligationId, subscriptionId, start, end, `${userId}:purchase:${randomUUID()}`, AT],
      );
    });
    return { subscriptionId, obligationId };
  }

  /** The invoice of a legacy obligation as the pre-cutover stack had issued it (bound and open). */
  async function preCutoverInvoice(userId: string, obligationId: string): Promise<PaymentInvoice> {
    const paymentId = randomUUID();
    const publicPaymentId = randomUUID();
    const invoiceId = `pre-cutover-${paymentId}`;
    const validUntil = new Date(AT.getTime() + 3_600_000);
    await db.client.query(
      `INSERT INTO payments
         (id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,billing_obligation_id,asset,network,status,provider,
          provider_reference,provider_status,provider_metadata,created_at,updated_at,version)
       VALUES ($1,$2,$3,$4,'SUBSCRIPTION_PURCHASE',
               (SELECT s.initial_checkout_id FROM billing_obligations o JOIN weekly_subscriptions s ON s.id=o.subscription_id WHERE o.id=$5),
               $5,'CRYPTO','NOWPAYMENTS_HOSTED','AWAITING_PAYMENT','MOCK',$6,'new','{}'::jsonb,$7,$7,0)`,
      [
        paymentId,
        publicPaymentId,
        `${userId}:billing:${randomUUID()}`,
        userId,
        obligationId,
        invoiceId,
        AT,
      ],
    );
    await db.client.query(
      "UPDATE billing_obligations SET invoice_issued_at=$2, invoice_valid_until=$3, updated_at=$2, version=version+1 WHERE id=$1",
      [obligationId, AT, validUntil],
    );
    const invoice: PaymentInvoice = Object.freeze({
      id: invoiceId,
      providerInvoiceId: invoiceId,
      validUntil: null,
      validUntilSource: "LOCAL_CHECKOUT",
      orderId: publicPaymentId,
      amount: "9.00000000",
      currency: "USD",
      status: "new",
      checkoutLink: `https://example.test/invoice/${invoiceId}`,
      expiresAt: validUntil,
      createdAt: AT,
      cryptoAmount: "0.000250000000000000",
      cryptoCurrency: "BTC",
      receivedAmount: null,
      confirmations: 0,
      parentId: null,
      childIds: Object.freeze([]),
      switchId: null,
    });
    provider.putInvoice(invoice);
    return invoice;
  }

  /** Every table a legacy settlement could touch, as counts. */
  async function footprint(subscriptionId: string, obligationId: string) {
    const q = async (sql: string, params: unknown[]) =>
      (await db.client.query<{ n: string }>(sql, params)).rows[0]!.n;
    return {
      periods: await q("SELECT count(*)::text AS n FROM billing_periods WHERE subscription_id=$1", [
        subscriptionId,
      ]),
      commissions: await q(
        "SELECT count(*)::text AS n FROM weekly_affiliate_commissions WHERE obligation_id=$1",
        [obligationId],
      ),
      journals: await q(
        "SELECT count(*)::text AS n FROM ledger_transactions WHERE metadata->>'obligationId'=$1",
        [obligationId],
      ),
      outbox: await q(
        "SELECT count(*)::text AS n FROM outbox_messages WHERE event_type='LegacyBillingReviewRequired' AND aggregate_id=$1",
        [subscriptionId],
      ),
      dispositions: await q(
        "SELECT count(*)::text AS n FROM legacy_billing_dispositions WHERE obligation_id=$1",
        [obligationId],
      ),
    };
  }

  async function subscriptionFacts(subscriptionId: string) {
    return (
      await db.client.query<{
        paid_through: Date | null;
        evaluation_challenge_id: string | null;
        funded_account_id: string | null;
      }>(
        "SELECT paid_through, evaluation_challenge_id, funded_account_id FROM weekly_subscriptions WHERE id=$1",
        [subscriptionId],
      )
    ).rows[0]!;
  }

  let heldUser: string;
  let held: { subscriptionId: string; obligationId: string };
  let heldInvoice: PaymentInvoice;
  let refusedUser: string;
  let refused: { subscriptionId: string; obligationId: string };

  it("setup: two legacy obligations exist before the cutover, one with an issued invoice", async () => {
    heldUser = await newUser();
    held = await legacyObligation(heldUser);
    heldInvoice = await preCutoverInvoice(heldUser, held.obligationId);
    refusedUser = await newUser();
    refused = await legacyObligation(refusedUser);
    expect(heldInvoice.amount).not.toBeNull();
  }, 60_000);

  it("S7-R1 before LIVE: the gate is inert", async () => {
    const { assertStandalonePurchaseAllowed } =
      await import("../commerce/infrastructure/standalone-sale-gate.js");
    await expect(assertStandalonePurchaseAllowed(db.client)).resolves.toBeUndefined();
  });

  it("the cutover moves the generation to LIVE", async () => {
    await setAuthorityStateForTest(db, "LIVE");
  });

  it("a new legacy invoice is refused with LEGACY_BILLING_RETIRED and zero writes", async () => {
    const before = await footprint(refused.subscriptionId, refused.obligationId);
    const payments = async () =>
      (
        await db.client.query<{ n: string }>(
          "SELECT count(*)::text AS n FROM payments WHERE billing_obligation_id=$1",
          [refused.obligationId],
        )
      ).rows[0]!.n;
    const paymentsBefore = await payments();
    await expect(
      retiredInitiation.execute({
        userId: refusedUser,
        obligationId: refused.obligationId,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "LEGACY_BILLING_RETIRED" });
    expect(await payments()).toBe(paymentsBefore);
    expect(await footprint(refused.subscriptionId, refused.obligationId)).toEqual(before);
    expect(
      (
        await db.client.query<{ state: string }>(
          "SELECT state FROM billing_obligations WHERE id=$1",
          [refused.obligationId],
        )
      ).rows[0]!.state,
    ).toBe("DUE");
  });

  // The held path writes only journals, payments, outbox and the disposition: none of the LIVE barriers B1-B4
  // (legacy obligation, period, subscription, payment inserts) can fire, which this test proves by succeeding at LIVE.
  it("a legacy invoice paid after the cutover is held once: one receipt, REVIEW/MANUAL_REVIEW, nothing else moves; replay is stable", async () => {
    const before = await footprint(held.subscriptionId, held.obligationId);
    const factsBefore = await subscriptionFacts(held.subscriptionId);
    const paid: PaymentInvoice = {
      ...heldInvoice,
      status: "completed",
      receivedAmount: heldInvoice.amount ?? "0",
    };
    await expect(
      retiredSettlement.apply({ invoice: paid, trigger: "SCHEDULED" }),
    ).resolves.toBeTruthy();

    const after = await footprint(held.subscriptionId, held.obligationId);
    expect(after).toEqual({
      periods: before.periods,
      commissions: before.commissions,
      journals: "1",
      outbox: "1",
      dispositions: "1",
    });
    // The receipt is one balanced journal in the unallocated liability.
    const entries = (
      await db.client.query<{ ledger_scope: string; direction: string; amount: string }>(
        `SELECT e.ledger_scope, e.direction, e.amount::text AS amount
           FROM ledger_entries e JOIN ledger_transactions t ON t.id=e.ledger_transaction_id
          WHERE t.metadata->>'obligationId'=$1 ORDER BY e.direction`,
        [held.obligationId],
      )
    ).rows;
    expect(entries.map((e) => `${e.ledger_scope}:${e.direction}`).sort()).toEqual([
      "PROVIDER_CLEARING:DEBIT",
      "SUBSCRIPTION_RECEIVED_UNALLOCATED:CREDIT",
    ]);
    expect(new Set(entries.map((e) => e.amount)).size).toBe(1);
    const obligation = (
      await db.client.query<{ state: string; review_reason: string | null }>(
        "SELECT state, review_reason FROM billing_obligations WHERE id=$1",
        [held.obligationId],
      )
    ).rows[0]!;
    // A legacy row cannot carry review_reason (0063 CHECK); the reason is on the payment and the disposition.
    expect(obligation).toEqual({ state: "REVIEW", review_reason: null });
    const payment = (
      await db.client.query<{ status: string; manual_review_reason: string | null }>(
        "SELECT status, manual_review_reason FROM payments WHERE billing_obligation_id=$1",
        [held.obligationId],
      )
    ).rows[0]!;
    expect(payment).toEqual({
      status: "MANUAL_REVIEW",
      manual_review_reason: "LEGACY_INVOICE_PAID_AFTER_CUTOVER",
    });
    // No entitlement moved: the subscription is exactly as it was.
    expect(await subscriptionFacts(held.subscriptionId)).toEqual(factsBefore);

    // Replay of the same confirmation: the same result, no second receipt, event or disposition.
    await retiredSettlement.apply({ invoice: paid, trigger: "SCHEDULED" });
    expect(await footprint(held.subscriptionId, held.obligationId)).toEqual(after);
    // The observation of a payment that stays in review keeps its recorded reason.
    expect(
      (
        await db.client.query<{ status: string; manual_review_reason: string | null }>(
          "SELECT status, manual_review_reason FROM payments WHERE billing_obligation_id=$1",
          [held.obligationId],
        )
      ).rows[0],
    ).toEqual(payment);
  });

  it("S7-R1 at LIVE: a standalone challenge checkout refuses payment creation with LEGACY_PURCHASE_RETIRED and zero writes", async () => {
    const standalone = await standaloneCheckout();
    const paymentsBefore = await db.client.query(
      "SELECT id FROM payments WHERE challenge_checkout_id=$1",
      [standalone.checkoutId],
    );
    await expect(
      new DrizzlePaymentPersistence(db.client, router).reservePaymentIntent({
        id: randomUUID(),
        publicPaymentId: randomUUID(),
        publicCheckoutId: standalone.publicCheckoutId,
        userId: standalone.userId,
        idempotencyKey: randomUUID(),
        createdAt: AT,
        provider: "MOCK",
        network: "NOWPAYMENTS_HOSTED",
      }),
    ).rejects.toMatchObject({ code: "LEGACY_PURCHASE_RETIRED" });
    expect(
      (
        await db.client.query("SELECT id FROM payments WHERE challenge_checkout_id=$1", [
          standalone.checkoutId,
        ])
      ).rowCount,
    ).toBe(paymentsBefore.rowCount);
  });

  let standaloneProductFact: { id: string; base_price: string } | undefined;
  async function standaloneProduct() {
    if (standaloneProductFact !== undefined) return standaloneProductFact;
    const weeklyProduct = (
      await db.client.query<{ model_id: string; model_rule_version_id: string }>(
        "SELECT model_id, model_rule_version_id FROM challenge_products WHERE id=$1",
        [productId],
      )
    ).rows[0]!;
    // A standalone (ONE_TIME) product is retired in the catalog; a historical one is seeded as the bundle suites do.
    standaloneProductFact = { id: randomUUID(), base_price: "20.00000000" };
    await db.client.query(
      `INSERT INTO challenge_products
         (id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at,model_id,model_rule_version_id,billing_kind)
       VALUES ($1,2,'ONE_STEP',10000,$2,'USD','RETIRED',$3,$3,$4,$5,'ONE_TIME')`,
      [
        standaloneProductFact.id,
        standaloneProductFact.base_price,
        AT,
        weeklyProduct.model_id,
        weeklyProduct.model_rule_version_id,
      ],
    );
    return standaloneProductFact;
  }

  async function standaloneCheckout() {
    const userId = await newUser();
    const product = await standaloneProduct();
    const checkoutId = randomUUID();
    const publicCheckoutId = randomUUID();
    await db.client.query(
      `INSERT INTO challenge_checkouts(id,public_checkout_id,user_id,challenge_product_id,checkout_kind,product_snapshot,quantity,
          unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,total_discount_amount,total_final_amount,
          currency,code_application_type,status,idempotency_key,request_fingerprint,created_at,updated_at)
       VALUES($1,$2,$3,$4,'SINGLE','{}'::jsonb,1,$5,0,$5,$5,0,$5,'USD','NONE','AWAITING_PAYMENT',$6,$6,$7,$7)`,
      [checkoutId, publicCheckoutId, userId, product.id, product.base_price, randomUUID(), AT],
    );
    return { checkoutId, publicCheckoutId, userId, amount: product.base_price };
  }

  it("S7-R1 at LIVE: a late confirmation of a standalone invoice is held, nothing is granted", async () => {
    const standalone = await standaloneCheckout();
    const paymentId = randomUUID();
    const publicPaymentId = randomUUID();
    await db.client.query(
      `INSERT INTO payments
         (id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,asset,network,status,provider,
          provider_reference,provider_status,provider_metadata,created_at,updated_at,version)
       VALUES ($1,$2,$3,$4,'CHALLENGE_PURCHASE',$5,'CRYPTO','NOWPAYMENTS_HOSTED','AWAITING_PAYMENT','MOCK','late-standalone','new','{}'::jsonb,$6,$6,0)`,
      [paymentId, publicPaymentId, randomUUID(), standalone.userId, standalone.checkoutId, AT],
    );
    const invoice: PaymentInvoice = {
      id: "late-standalone",
      providerInvoiceId: "late-standalone",
      validUntil: null,
      validUntilSource: "LOCAL_CHECKOUT",
      orderId: publicPaymentId,
      amount: standalone.amount,
      currency: "USD",
      status: "completed",
      checkoutLink: "https://example.test/invoice/late-standalone",
      expiresAt: new Date(AT.getTime() + 3_600_000),
      createdAt: AT,
      cryptoAmount: "0.000250000000000000",
      cryptoCurrency: "BTC",
      receivedAmount: standalone.amount,
      confirmations: 2,
      parentId: null,
      childIds: Object.freeze([]),
      switchId: null,
    };
    await retiredSettlement.apply({ invoice, trigger: "SCHEDULED" });
    await retiredSettlement.apply({ invoice, trigger: "SCHEDULED" });
    const payment = (
      await db.client.query<{ status: string; manual_review_reason: string | null }>(
        "SELECT status, manual_review_reason FROM payments WHERE id=$1",
        [paymentId],
      )
    ).rows[0]!;
    expect(payment).toEqual({
      status: "MANUAL_REVIEW",
      manual_review_reason: "STANDALONE_PURCHASE_PAID_AFTER_CUTOVER",
    });
    const count = async (sql: string) =>
      (await db.client.query<{ n: string }>(sql, [standalone.checkoutId])).rows[0]!.n;
    expect(
      await count(
        "SELECT count(*)::text AS n FROM ledger_transactions WHERE idempotency_key = 'standalone-receipt-held:' || (SELECT id::text FROM payments WHERE challenge_checkout_id=$1)",
      ),
    ).toBe("1");
    expect(
      await count("SELECT count(*)::text AS n FROM challenge_orders WHERE checkout_id=$1"),
    ).toBe("0");
    expect(
      (
        await db.client.query<{ n: string }>(
          "SELECT count(*)::text AS n FROM outbox_messages WHERE event_type='LegacyPurchaseReviewRequired' AND aggregate_id=$1",
          [paymentId],
        )
      ).rows[0]!.n,
    ).toBe("1");
  });
});
