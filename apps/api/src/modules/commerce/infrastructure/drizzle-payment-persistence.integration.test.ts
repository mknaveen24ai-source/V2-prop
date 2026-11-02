/* eslint-disable @typescript-eslint/require-await */
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import type {
  PaymentCallbackEvent,
  PaymentInvoice,
  PaymentProvider,
  SupportedPaymentCurrency,
} from "@propfirm/providers";
import { WeeklyBillingCalendar, type Clock } from "@propfirm/shared/time";
import { WeeklyBillingService } from "../../billing/weekly-billing-service.js";
import { CreateChallengeUseCase } from "../../challenges/application/index.js";
import {
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeRiskBootstrap,
  UtcEvaluationTradingDay,
} from "../../challenges/infrastructure/index.js";
import { CreateChallengeOrderUseCase } from "../application/create-challenge-order.js";
import { DrizzleCommercePersistence } from "./drizzle-commerce-persistence.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FulfillPaidChallengeOrderUseCase } from "../application/fulfill-paid-challenge-order.js";
import type { PaymentSettlementTransaction } from "../application/payment-settlement-transaction.js";
import { PaymentSettlementService } from "../application/payment-settlement.js";
import { ProcessPlisioCallbackUseCase } from "../application/process-plisio-callback.js";
import { ReconcilePaymentsUseCase } from "../application/reconcile-payments.js";
import { DrizzleActiveChallengeRuleResolver } from "./drizzle-active-challenge-rule-resolver.js";
import { DrizzlePaymentPersistence } from "./drizzle-payment-persistence.js";

let NOW: Date;
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

class FixedClock implements Clock {
  now(): Date {
    return new Date(NOW);
  }
}

function invoice(orderId: string, overrides: Partial<PaymentInvoice> = {}): PaymentInvoice {
  return Object.freeze({
    id: "txn-root",
    orderId,
    amount: "9.00000000",
    currency: "USD",
    status: "new",
    checkoutLink: "https://plisio.net/invoice/txn-root",
    expiresAt: new Date(NOW.getTime() + 60 * 60_000),
    createdAt: NOW,
    cryptoAmount: "0.000250000000000000",
    cryptoCurrency: "BTC",
    receivedAmount: "0",
    confirmations: 0,
    parentId: null,
    childIds: Object.freeze([]),
    switchId: null,
    ...overrides,
  });
}

function callback(
  orderId: string,
  overrides: Partial<PaymentCallbackEvent> = {},
): PaymentCallbackEvent {
  return Object.freeze({
    fingerprint: "a".repeat(64),
    transactionId: "txn-root",
    orderId,
    status: "completed",
    amount: "9.00000000",
    currency: "USD",
    cryptoAmount: "0.000250000000000000",
    cryptoCurrency: "BTC",
    receivedAmount: "0.000250000000000000",
    confirmations: 2,
    parentId: null,
    childIds: Object.freeze([]),
    switchId: null,
    ...overrides,
  });
}

function provider(input: {
  readonly verify?: (rawBody: Buffer) => PaymentCallbackEvent;
  readonly get?: (transactionId: string) => Promise<PaymentInvoice>;
}): PaymentProvider {
  return {
    createInvoice: vi.fn(async () => {
      throw new Error("not used");
    }),
    getInvoice: vi.fn(
      input.get ??
        (async () => {
          throw new Error("not used");
        }),
    ),
    findInvoiceByOrderNumber: vi.fn(async () => null),
    listSupportedCurrencies: vi.fn(async (): Promise<readonly SupportedPaymentCurrency[]> =>
      Object.freeze([]),
    ),
    verifyCallback: vi.fn(
      input.verify ??
        (() => {
          throw new Error("not used");
        }),
    ),
    normalizeStatus: (status: string) => status.trim().toLowerCase().replaceAll("_", " "),
  };
}

function transactionBoundFulfillment(
  execute: (checkoutId: string, paymentId: string) => Promise<unknown>,
  real: FulfillPaidChallengeOrderUseCase,
): FulfillPaidChallengeOrderUseCase {
  return {
    prepareTransactionBoundExecution: () => real.prepareTransactionBoundExecution(),
    executeInTransaction: async (
      transaction: PaymentSettlementTransaction,
      targetCheckoutId: string,
      targetPaymentId: string,
      prepared: Awaited<
        ReturnType<FulfillPaidChallengeOrderUseCase["prepareTransactionBoundExecution"]>
      >,
    ) => {
      await execute(targetCheckoutId, targetPaymentId);
      return real.executeInTransaction(transaction, targetCheckoutId, targetPaymentId, prepared);
    },
  } as unknown as FulfillPaidChallengeOrderUseCase;
}

describe("Plisio payment persistence against PostgreSQL", () => {
  let database: IsolatedTestDatabase;
  let persistence: DrizzlePaymentPersistence;
  let userId: string;
  let checkoutId: string;
  let obligationId: string;
  let billing: WeeklyBillingService;
  let fulfillment: FulfillPaidChallengeOrderUseCase;

  beforeEach(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    // Derive the next Saturday noon from the actual migrated rule authority.
    const active = (
      await database.client.query<{ effective_at: Date }>(
        "SELECT effective_at FROM challenge_model_rule_versions WHERE status='ACTIVE' AND rule_version=4",
        [],
      )
    ).rows[0]!;
    NOW = new Date(active.effective_at);
    NOW.setUTCDate(NOW.getUTCDate() + ((6 - NOW.getUTCDay() + 7) % 7 || 7));
    NOW.setUTCHours(12, 0, 0, 0);
    expect(NOW.getTime()).toBeGreaterThan(active.effective_at.getTime());
    expect(new WeeklyBillingCalendar(new FixedClock()).paymentWindowOpen(NOW)).toBe(true);
    const clock = new FixedClock();
    const creation = new CreateChallengeUseCase(
      new DrizzleChallengeLifecyclePersistence(database.client),
      new DrizzleChallengeRiskBootstrap(),
      new UtcEvaluationTradingDay(),
      clock,
      { generate: randomUUID },
    );
    const commerce = new DrizzleCommercePersistence(database.client);
    const orders = new CreateChallengeOrderUseCase(
      commerce,
      creation,
      new DrizzleActiveChallengeRuleResolver(database.client),
      clock,
      { generate: randomUUID },
    );
    billing = new WeeklyBillingService(database.client, new WeeklyBillingCalendar(clock), orders);
    fulfillment = new FulfillPaidChallengeOrderUseCase(commerce, creation, clock);
    persistence = new DrizzlePaymentPersistence(database.client, billing);
    await database.client.query(
      "INSERT INTO display_id_counters(namespace,next_value,updated_at) VALUES('CHALLENGE_1S',926000,$1) ON CONFLICT(namespace) DO NOTHING",
      [NOW],
    );
    userId = randomUUID();
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,926001,$2,$2,'ACTIVE',$3,$3)`,
      [userId, `plisio-${userId}@example.test`, NOW],
    );
    const product = (
      await database.client.query<{
        id: string;
        model_id: string;
        model_rule_version_id: string;
        product_version: number;
      }>(
        "SELECT id,model_id,model_rule_version_id,product_version FROM challenge_products WHERE billing_kind='WEEKLY' AND status='ACTIVE' AND account_size=10000",
        [],
      )
    ).rows[0]!;
    const purchased = await billing.purchase({
      userId,
      productId: product.id,
      idempotencyKey: randomUUID(),
    });
    obligationId = purchased.obligationId;
    checkoutId = (
      await database.client.query<{ initial_checkout_id: string }>(
        "SELECT initial_checkout_id FROM weekly_subscriptions WHERE id=$1",
        [purchased.subscriptionId],
      )
    ).rows[0]!.initial_checkout_id;
  }, 30000);

  afterEach(async () => {
    if (database !== undefined) {
      await database.close();
    }
  }, 30_000);

  async function reserveAndBind() {
    const reserved = await billing.reservePayment({
      userId,
      obligationId,
      idempotencyKey: randomUUID(),
    });
    const root = invoice(reserved.public_payment_id);
    const bound = await persistence.bindPaymentInvoice({
      paymentId: reserved.id,
      invoice: root,
      boundAt: NOW,
      nextReconciliationAt: new Date(NOW.getTime() + 60_000),
    });
    return { bound, root };
  }

  it("reserves one payment under concurrency and stores the authoritative invoice binding", async () => {
    const attempts = await Promise.all(
      ["first", "second"].map((suffix) =>
        billing.reservePayment({ userId, obligationId, idempotencyKey: `${userId}:${suffix}` }),
      ),
    );
    expect(attempts.filter((attempt) => attempt.created)).toHaveLength(1);
    const firstId = attempts[0]!.id;
    const publicPaymentId = attempts[0]!.public_payment_id;
    expect(new Set(attempts.map((attempt) => attempt.id))).toEqual(new Set([firstId]));

    const bound = await persistence.bindPaymentInvoice({
      paymentId: firstId,
      invoice: invoice(publicPaymentId),
      boundAt: NOW,
      nextReconciliationAt: new Date(NOW.getTime() + 60_000),
    });
    expect(bound).toMatchObject({
      provider: "PLISIO",
      providerReference: "txn-root",
      status: "AWAITING_PAYMENT",
      checkoutLink: "https://plisio.net/invoice/txn-root",
    });
    const facts = await database.client.query<
      { payments: number; invoices: number; source_amount: string } & Record<string, unknown>
    >(
      `SELECT
         (SELECT COUNT(*)::int FROM payments WHERE challenge_checkout_id=$1) AS payments,
         (SELECT COUNT(*)::int FROM payment_provider_invoices WHERE payment_id=$2) AS invoices,
         (SELECT source_amount::text FROM payment_provider_invoices WHERE payment_id=$2) AS source_amount`,
      [checkoutId, firstId],
    );
    expect(facts.rows[0]).toEqual({ payments: 1, invoices: 1, source_amount: "9.00000000" });
  });

  it("claims exact callback replays and concurrent status updates with one fulfillment invocation", async () => {
    const { bound } = await reserveAndBind();
    const exact = callback(bound.publicPaymentId);
    const progressed = callback(bound.publicPaymentId, {
      fingerprint: "b".repeat(64),
      confirmations: 3,
    });
    const gateway = provider({
      verify: (rawBody) => (rawBody.toString("utf8") === "progressed" ? progressed : exact),
    });
    const execute = vi.fn(async () => ({ status: "COMPLETED" }));
    const settlement = new PaymentSettlementService(
      persistence,
      transactionBoundFulfillment(execute, fulfillment),
      { sourceCurrency: "USD", reconciliationStaleSeconds: 60 },
      new FixedClock(),
      billing,
    );
    const process = new ProcessPlisioCallbackUseCase(
      persistence,
      gateway,
      settlement,
      new FixedClock(),
      16_384,
    );

    await Promise.all([
      process.execute(Buffer.from("exact")),
      process.execute(Buffer.from("exact")),
      process.execute(Buffer.from("progressed")),
    ]);

    expect(execute).toHaveBeenCalledOnce();
    const facts = await database.client.query<
      {
        status: string;
        events: number;
        processed: number;
        redeliveries: number;
        observations: number;
      } & Record<string, unknown>
    >(
      `SELECT
         (SELECT status FROM payments WHERE id=$1) AS status,
         (SELECT COUNT(*)::int FROM payment_events WHERE payment_id=$1) AS events,
         (SELECT COUNT(*)::int FROM payment_events WHERE payment_id=$1 AND processed_at IS NOT NULL) AS processed,
         (SELECT COALESCE(SUM((safe_metadata->>'redeliveryCount')::int),0)::int
            FROM payment_events WHERE payment_id=$1) AS redeliveries,
         (SELECT COUNT(*)::int FROM payment_reconciliation_attempts WHERE payment_id=$1) AS observations`,
      [bound.id],
    );
    expect(facts.rows[0]).toEqual({
      status: "CONFIRMED",
      events: 2,
      processed: 2,
      redeliveries: 1,
      observations: 2,
    });
  });

  it("accepts a switched child only within the bound invoice family", async () => {
    const { bound } = await reserveAndBind();
    const child = callback(bound.publicPaymentId, {
      fingerprint: "c".repeat(64),
      transactionId: "txn-child",
      parentId: null,
      switchId: "txn-root",
      cryptoCurrency: "USDT_TRX",
      cryptoAmount: "9.000000000000000000",
      receivedAmount: "9.000000000000000000",
    });
    const execute = vi.fn(async () => ({ status: "COMPLETED" }));
    const settlement = new PaymentSettlementService(
      persistence,
      transactionBoundFulfillment(execute, fulfillment),
      { sourceCurrency: "USD", reconciliationStaleSeconds: 60 },
      new FixedClock(),
      billing,
    );
    const process = new ProcessPlisioCallbackUseCase(
      persistence,
      provider({ verify: () => child }),
      settlement,
      new FixedClock(),
      16_384,
    );

    await process.execute(Buffer.from("switched-child"));
    expect(execute).toHaveBeenCalledOnce();
    const family = await database.client.query<
      {
        provider_reference: string;
        child_parent: string;
        relationship: string;
        child_status: string;
      } & Record<string, unknown>
    >(
      `SELECT p.provider_reference,
              child.parent_transaction_id AS child_parent,
              child.relationship,
              child.provider_status AS child_status
         FROM payments p
         JOIN payment_provider_invoices child
           ON child.payment_id=p.id AND child.provider_transaction_id='txn-child'
        WHERE p.id=$1`,
      [bound.id],
    );
    expect(family.rows[0]).toEqual({
      provider_reference: "txn-root",
      child_parent: "txn-root",
      relationship: "CHILD",
      child_status: "completed",
    });
  });

  it("retains a worker claim across fulfillment failure and retries the confirmed payment safely", async () => {
    const { bound } = await reserveAndBind();
    await database.client.query("UPDATE payments SET next_reconciliation_at=$2 WHERE id=$1", [
      bound.id,
      new Date(NOW.getTime() - 1_000),
    ]);
    const completed = invoice(bound.publicPaymentId, {
      status: "completed",
      receivedAmount: "0.000250000000000000",
      confirmations: 2,
    });
    const execute = vi
      .fn()
      .mockRejectedValueOnce(new Error("forced fulfillment failure"))
      .mockResolvedValueOnce({ status: "COMPLETED" });
    const settlement = new PaymentSettlementService(
      persistence,
      transactionBoundFulfillment(execute, fulfillment),
      { sourceCurrency: "USD", reconciliationStaleSeconds: 60 },
      new FixedClock(),
      billing,
    );
    const reconcile = new ReconcilePaymentsUseCase(
      persistence,
      provider({ get: async () => completed }),
      settlement,
      new FixedClock(),
      { batchSize: 10, claimTtlSeconds: 60, maximumAttempts: 10, baseBackoffSeconds: 15 },
    );

    await expect(reconcile.executeBatch()).resolves.toEqual({
      claimed: 1,
      succeeded: 0,
      failed: 1,
    });
    const failed = await database.client.query<
      {
        status: string;
        claim: string | null;
        attempts: string;
        failures: number;
      } & Record<string, unknown>
    >(
      `SELECT p.status,p.reconciliation_claim_id AS claim,
              p.reconciliation_attempt_count::text AS attempts,
              (SELECT COUNT(*)::int FROM payment_reconciliation_attempts a
                WHERE a.payment_id=p.id AND a.outcome='FAILED') AS failures
         FROM payments p WHERE p.id=$1`,
      [bound.id],
    );
    expect(failed.rows[0]).toEqual({
      status: "AWAITING_PAYMENT",
      claim: null,
      attempts: "1",
      failures: 1,
    });

    await database.client.query("UPDATE payments SET next_reconciliation_at=$2 WHERE id=$1", [
      bound.id,
      new Date(NOW.getTime() - 1_000),
    ]);
    await expect(reconcile.executeBatch()).resolves.toEqual({
      claimed: 1,
      succeeded: 1,
      failed: 0,
    });
    expect(execute).toHaveBeenCalledTimes(2);
    const retried = await database.client.query<
      { claim: string | null; attempts: string; successes: number } & Record<string, unknown>
    >(
      `SELECT p.reconciliation_claim_id AS claim,p.reconciliation_attempt_count::text AS attempts,
              (SELECT COUNT(*)::int FROM payment_reconciliation_attempts a
                WHERE a.payment_id=p.id AND a.outcome='SUCCEEDED') AS successes
         FROM payments p WHERE p.id=$1`,
      [bound.id],
    );
    expect(retried.rows[0]).toEqual({ claim: null, attempts: "2", successes: 1 });
  });

  it("refuses obsolete payment creation and preserves historical provider read-only protection", async () => {
    const checkout = (
      await database.client.query<{ public_checkout_id: string }>(
        "SELECT public_checkout_id FROM challenge_checkouts WHERE id=$1",
        [checkoutId],
      )
    ).rows[0]!;
    await expect(
      persistence.reservePaymentIntent({
        id: randomUUID(),
        publicPaymentId: randomUUID(),
        publicCheckoutId: checkout.public_checkout_id,
        userId,
        idempotencyKey: randomUUID(),
        createdAt: NOW,
      }),
    ).rejects.toThrow("BILLING_PAYMENT_PURPOSE_REQUIRED");
    expect(
      (
        await database.client.query("SELECT id FROM payments WHERE challenge_checkout_id=$1", [
          checkoutId,
        ])
      ).rows,
    ).toEqual([]);

    // Retain historical-provider read protection using synthetic, isolated data.
    const paymentId = randomUUID();
    const publicPaymentId = randomUUID();
    await database.client.query(
      `INSERT INTO payments
         (id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,billing_obligation_id,asset,network,
          status,provider,provider_reference,provider_status,provider_metadata,confirmed_at,created_at,updated_at,version)
       VALUES ($1,$2,$3,$4,'SUBSCRIPTION_PURCHASE',$5,$7,'BTC','BITCOIN_MAINNET','CONFIRMED',
               'BTCPAY_SERVER','legacy-invoice-1','Settled','{}'::jsonb,$6,$6,$6,0)`,
      [paymentId, publicPaymentId, randomUUID(), userId, checkoutId, NOW, obligationId],
    );
    await expect(persistence.getPaymentByPublicId(publicPaymentId)).resolves.toMatchObject({
      publicPaymentId,
      provider: "BTCPAY_SERVER",
      providerReference: "legacy-invoice-1",
      status: "CONFIRMED",
    });
    await expect(
      persistence.bindPaymentInvoice({
        paymentId,
        invoice: invoice(publicPaymentId),
        boundAt: NOW,
        nextReconciliationAt: new Date(NOW.getTime() + 60_000),
      }),
    ).rejects.toMatchObject({ code: "PAYMENT_PROVIDER_INVALID" });
  });
});
