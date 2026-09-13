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
import { MockPaymentProvider } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  CreateChallengeUseCase,
  type BrokerTradingDayPort,
  type IdGenerator,
} from "../../challenges/application/index.js";
import {
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeRiskBootstrap,
} from "../../challenges/infrastructure/index.js";
import {
  CreateChallengeOrderUseCase,
  FulfillPaidChallengeOrderUseCase,
  InitiateChallengePaymentUseCase,
  ProcessBtcPayWebhookUseCase,
} from "../application/index.js";
import type { PaymentNetworkPolicy } from "../domain/index.js";
import { CanonicalChallengeRuleSnapshotProvider } from "./canonical-challenge-rule-snapshot.js";
import { DrizzleCommercePersistence } from "./drizzle-commerce-persistence.js";
import { DrizzlePaymentPersistence } from "./drizzle-payment-persistence.js";

const USER_ID = "36000000-0000-4000-8000-000000000001" as UserId;
const SECOND_USER_ID = "36000000-0000-4000-8000-000000000002" as UserId;
const PRODUCT_ID = "36000000-0000-4000-8000-000000000003" as ChallengeProductId;
const NOW = new Date("2026-09-12T12:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

class FixedClock implements Clock {
  now(): Date {
    return new Date(NOW);
  }
}

class FixedBrokerDay implements BrokerTradingDayPort {
  forInstant(): Promise<string> {
    return Promise.resolve("2026-09-12");
  }
}

class RandomIds implements IdGenerator {
  generate(): string {
    return randomUUID();
  }
}

const policy: PaymentNetworkPolicy = {
  expectedStoreId: "mock-store",
  enabledNetworks: ["BTC:BITCOIN_MAINNET", "USDT:TRON_TRC20", "USDT:POLYGON_POS"],
  paymentMethodIds: {
    "BTC:BITCOIN_MAINNET": "BTC-CHAIN",
    "USDT:TRON_TRC20": "USDT-TRON",
    "USDT:POLYGON_POS": "USDT-Polygon",
    "USDT:BSC_BEP20": null,
  },
};

interface StateCounts extends Record<string, unknown> {
  readonly payments: number;
  readonly events: number;
  readonly challenges: number;
  readonly accounts: number;
  readonly daily_risk: number;
  readonly drawdown: number;
}

describe("Day 36 BTCPay application flow against PostgreSQL", () => {
  let testDatabase: IsolatedTestDatabase;
  let provider: MockPaymentProvider;
  let payments: DrizzlePaymentPersistence;
  let initiate: InitiateChallengePaymentUseCase;
  let webhook: ProcessBtcPayWebhookUseCase;
  let fulfill: FulfillPaidChallengeOrderUseCase;
  let checkout: CreateChallengeOrderUseCase;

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
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,360001,'day36@example.test','Day36@example.test','ACTIVE',$3,$3),
              ($2,360002,'day36-other@example.test','Day36-Other@example.test','ACTIVE',$3,$3)`,
      [USER_ID, SECOND_USER_ID, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_products
         (id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at)
       VALUES ($1,1,'ONE_STEP',16000,16,'USD','ACTIVE',$2,$2)`,
      [PRODUCT_ID, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO display_id_counters (namespace,next_value,updated_at)
       VALUES ('CHALLENGE_1S',3601,$1),('CHALLENGE_2S',3601,$1),('CHALLENGE_3S',3601,$1)`,
      [NOW],
    );

    const lifecycle = new DrizzleChallengeLifecyclePersistence(testDatabase.client);
    const challengeCreation = new CreateChallengeUseCase(
      lifecycle,
      new DrizzleChallengeRiskBootstrap(),
      new FixedBrokerDay(),
      new FixedClock(),
      new RandomIds(),
    );
    const commerce = new DrizzleCommercePersistence(testDatabase.client);
    payments = new DrizzlePaymentPersistence(testDatabase.client);
    provider = new MockPaymentProvider();
    fulfill = new FulfillPaidChallengeOrderUseCase(commerce, challengeCreation, new FixedClock());
    checkout = new CreateChallengeOrderUseCase(
      commerce,
      challengeCreation,
      new CanonicalChallengeRuleSnapshotProvider(),
      new FixedClock(),
      new RandomIds(),
    );
    initiate = new InitiateChallengePaymentUseCase(
      payments,
      provider,
      policy,
      new FixedClock(),
      new RandomIds(),
    );
    webhook = new ProcessBtcPayWebhookUseCase(
      payments,
      provider,
      fulfill,
      policy,
      new FixedClock(),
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
  }, 30_000);

  async function createPayableCheckout(idempotencyKey: string = randomUUID()) {
    return checkout.execute({
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      idempotencyKey,
    });
  }

  async function startPayment(publicCheckoutId: string, idempotencyKey: string = randomUUID()) {
    return initiate.execute({
      userId: USER_ID,
      publicCheckoutId,
      idempotencyKey,
      asset: "BTC",
      network: "BITCOIN_MAINNET",
    });
  }

  function rawEvent(
    deliveryId: string,
    invoiceId: string,
    type: string,
    redelivery = false,
    evidence: Readonly<Record<string, unknown>> = {},
  ) {
    const body = Buffer.from(
      JSON.stringify({
        deliveryId,
        originalDeliveryId: redelivery ? "original-delivery" : null,
        isRedelivery: redelivery,
        type,
        storeId: "mock-store",
        invoiceId,
        ...(type === "InvoiceSettled" ? { manuallyMarked: false, overPaid: false } : {}),
        ...evidence,
      }),
    );
    return { body, signature: provider.signature(body) };
  }

  async function setInvoice(
    paymentId: string,
    status: string,
    due: string,
    paid: string,
    manuallyMarked = false,
    additionalStatus: string | null = null,
  ) {
    const current = await provider.getInvoice(`mock-${paymentId}`);
    provider.putInvoice({ ...current, status, manuallyMarked, additionalStatus }, [
      { paymentMethodId: "BTC-CHAIN", due, paid },
    ]);
    return current.id;
  }

  async function counts(): Promise<StateCounts> {
    const result = await testDatabase.client.query<StateCounts>(
      `SELECT
         (SELECT COUNT(*)::int FROM payments) AS payments,
         (SELECT COUNT(*)::int FROM payment_events) AS events,
         (SELECT COUNT(*)::int FROM challenges) AS challenges,
         (SELECT COUNT(*)::int FROM trading_accounts) AS accounts,
         (SELECT COUNT(*)::int FROM daily_risk_states) AS daily_risk,
         (SELECT COUNT(*)::int FROM drawdown_states) AS drawdown`,
      [],
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error("State counts are missing");
    return row;
  }

  it("runs the unified intent, Processing, Settled, fulfillment and replay flow", async () => {
    const created = await createPayableCheckout("unified");
    const payment = await startPayment(created.publicCheckoutId, "unified-payment");
    expect(payment).toMatchObject({
      checkoutId: created.publicCheckoutId,
      status: "AWAITING_PAYMENT",
      asset: "BTC",
      network: "BITCOIN_MAINNET",
    });
    expect(provider.createInputs).toHaveLength(1);
    expect(provider.createInputs[0]?.amount).toBe("16.00000000");

    const invoiceId = await setInvoice(payment.paymentId, "Processing", "0.0001", "0.0001");
    const processing = rawEvent("processing-delivery", invoiceId, "InvoiceProcessing");
    await webhook.execute(processing.body, processing.signature);
    expect(await counts()).toMatchObject({ challenges: 0, accounts: 0 });

    await setInvoice(payment.paymentId, "Settled", "0", "0.0002");
    const settled = rawEvent("settled-delivery", invoiceId, "InvoiceSettled");
    await webhook.execute(settled.body, settled.signature);

    const durable = await testDatabase.client.query<
      {
        payment_status: string;
        checkout_status: string;
        order_status: string;
      } & Record<string, unknown>
    >(
      `SELECT p.status AS payment_status,c.status AS checkout_status,o.status AS order_status
         FROM payments p
         JOIN challenge_checkouts c ON c.id=p.challenge_checkout_id
         JOIN challenge_orders o ON o.checkout_id=c.id
        WHERE p.public_payment_id=$1`,
      [payment.paymentId],
    );
    expect(durable.rows[0]).toEqual({
      payment_status: "CONFIRMED",
      checkout_status: "COMPLETED",
      order_status: "COMPLETED",
    });
    expect(await counts()).toMatchObject({
      payments: 1,
      events: 2,
      challenges: 1,
      accounts: 1,
      daily_risk: 1,
      drawdown: 1,
    });

    await webhook.execute(settled.body, settled.signature);
    const redelivery = rawEvent("settled-redelivery", invoiceId, "InvoiceSettled", true);
    await webhook.execute(redelivery.body, redelivery.signature);
    expect(await counts()).toMatchObject({
      payments: 1,
      events: 3,
      challenges: 1,
      accounts: 1,
      daily_risk: 1,
      drawdown: 1,
    });
  });

  it("handles the same delivery 100 times concurrently with one business effect", async () => {
    const created = await createPayableCheckout("hundred");
    const payment = await startPayment(created.publicCheckoutId, "hundred-payment");
    const invoiceId = await setInvoice(payment.paymentId, "Settled", "0", "0.0002");
    const settled = rawEvent("hundred-delivery", invoiceId, "InvoiceSettled");
    await Promise.all(
      Array.from({ length: 100 }, () => webhook.execute(settled.body, settled.signature)),
    );
    expect(await counts()).toMatchObject({ payments: 1, events: 1, challenges: 1, accounts: 1 });
  }, 30_000);

  it("creates one durable payment and one provider invoice under concurrent initiation", async () => {
    const created = await createPayableCheckout("concurrent-initiation");
    const attempts = await Promise.allSettled(
      Array.from({ length: 50 }, () =>
        startPayment(created.publicCheckoutId, "concurrent-initiation-payment"),
      ),
    );
    expect(attempts.some((attempt) => attempt.status === "fulfilled")).toBe(true);
    expect(provider.createInputs).toHaveLength(1);
    expect(await counts()).toMatchObject({ payments: 1, events: 0, challenges: 0, accounts: 0 });
  }, 30_000);

  it("serializes two different settled deliveries racing for the same payment", async () => {
    const created = await createPayableCheckout("two-settled");
    const payment = await startPayment(created.publicCheckoutId, "two-settled-payment");
    const invoiceId = await setInvoice(payment.paymentId, "Settled", "0", "0.0002");
    const first = rawEvent("settled-a", invoiceId, "InvoiceSettled");
    const second = rawEvent("settled-b", invoiceId, "InvoiceSettled", true);
    await Promise.all([
      webhook.execute(first.body, first.signature),
      webhook.execute(second.body, second.signature),
    ]);
    expect(await counts()).toMatchObject({ payments: 1, events: 2, challenges: 1, accounts: 1 });
  });

  it("resumes an event persisted before processing", async () => {
    const created = await createPayableCheckout("persisted-event");
    const payment = await startPayment(created.publicCheckoutId, "persisted-event-payment");
    const invoiceId = await setInvoice(payment.paymentId, "Settled", "0", "0.0002");
    const settled = rawEvent("persisted-event-delivery", invoiceId, "InvoiceSettled");
    await payments.recordDelivery({
      deliveryId: "persisted-event-delivery",
      payloadHash: (await import("node:crypto"))
        .createHash("sha256")
        .update(settled.body)
        .digest("hex"),
      normalizedStatus: "CONFIRMED",
      eventType: "InvoiceSettled",
      originalDeliveryId: null,
      isRedelivery: false,
      invoiceId,
      manuallyMarked: false,
      overPaid: false,
      receivedAt: NOW,
    });
    await webhook.execute(settled.body, settled.signature);
    expect(await counts()).toMatchObject({ events: 1, challenges: 1, accounts: 1 });
  });

  it("resumes CONFIRMED persistence before fulfillment and after committed fulfillment", async () => {
    for (const fulfillBeforeRetry of [false, true]) {
      const created = await createPayableCheckout(`crash-${fulfillBeforeRetry}`);
      const payment = await startPayment(
        created.publicCheckoutId,
        `crash-payment-${fulfillBeforeRetry}`,
      );
      const invoiceId = await setInvoice(payment.paymentId, "Settled", "0", "0.0002");
      const settled = rawEvent(`crash-delivery-${fulfillBeforeRetry}`, invoiceId, "InvoiceSettled");
      const delivery = await payments.recordDelivery({
        deliveryId: `crash-delivery-${fulfillBeforeRetry}`,
        payloadHash: (await import("node:crypto"))
          .createHash("sha256")
          .update(settled.body)
          .digest("hex"),
        normalizedStatus: "CONFIRMED",
        eventType: "InvoiceSettled",
        originalDeliveryId: null,
        isRedelivery: false,
        invoiceId,
        manuallyMarked: false,
        overPaid: false,
        receivedAt: NOW,
      });
      const record = await payments.findPaymentForInvoice(invoiceId, payment.paymentId);
      if (record === null) throw new Error("Payment correlation is missing");
      await payments.applyPaymentEvent({
        eventId: delivery.id,
        paymentId: record.id,
        invoice: await provider.getInvoice(invoiceId),
        targetStatus: "CONFIRMED",
        providerPaymentMethodId: "BTC-CHAIN",
        expectedAssetQuantity: "0.0002",
        receivedAssetQuantity: "0.0002",
        mismatchReason: null,
        manuallyMarked: false,
        overPaid: false,
        appliedAt: NOW,
      });
      if (fulfillBeforeRetry) await fulfill.execute(record.checkoutId, record.id);
      await webhook.execute(settled.body, settled.signature);
    }
    expect(await counts()).toMatchObject({
      payments: 2,
      events: 2,
      challenges: 2,
      accounts: 2,
      daily_risk: 2,
      drawdown: 2,
    });
  });

  it("blocks cross-user initiation and keeps a bad signature at zero durable mutations", async () => {
    const created = await createPayableCheckout("ownership");
    await expect(
      initiate.execute({
        userId: SECOND_USER_ID,
        publicCheckoutId: created.publicCheckoutId,
        idempotencyKey: "foreign",
        asset: "BTC",
        network: "BITCOIN_MAINNET",
      }),
    ).rejects.toMatchObject({ code: "CHALLENGE_CHECKOUT_NOT_FOUND" });
    const body = Buffer.from(
      JSON.stringify({
        deliveryId: "bad-signature",
        type: "InvoiceSettled",
        storeId: "mock-store",
        invoiceId: "foreign",
      }),
    );
    await expect(webhook.execute(body, "sha256=00")).rejects.toMatchObject({
      code: "PAYMENT_WEBHOOK_INVALID",
    });
    expect(await counts()).toMatchObject({ payments: 0, events: 0, challenges: 0, accounts: 0 });
  });

  it("fails manual settlement, wrong amount, wrong method and under/overpayment to review", async () => {
    const cases = [
      { key: "manual", manual: true, amount: "16.00000000", method: "BTC-CHAIN", due: "0" },
      { key: "amount", manual: false, amount: "17.00000000", method: "BTC-CHAIN", due: "0" },
      { key: "method", manual: false, amount: "16.00000000", method: "USDT-TRON", due: "0" },
      { key: "under", manual: false, amount: "16.00000000", method: "BTC-CHAIN", due: "0.1" },
      { key: "over", manual: false, amount: "16.00000000", method: "BTC-CHAIN", due: "-0.1" },
    ];
    for (const mismatch of cases) {
      const created = await createPayableCheckout(mismatch.key);
      const payment = await startPayment(created.publicCheckoutId, `${mismatch.key}-payment`);
      const current = await provider.getInvoice(`mock-${payment.paymentId}`);
      provider.putInvoice(
        {
          ...current,
          amount: mismatch.amount,
          status: "Settled",
          manuallyMarked: mismatch.manual,
        },
        [{ paymentMethodId: mismatch.method, due: mismatch.due, paid: "0.0002" }],
      );
      const settled = rawEvent(`${mismatch.key}-delivery`, current.id, "InvoiceSettled");
      await webhook.execute(settled.body, settled.signature);
    }
    const states = await testDatabase.client.query<
      { status: string; count: number } & Record<string, unknown>
    >("SELECT status,COUNT(*)::int AS count FROM payments GROUP BY status", []);
    expect(states.rows).toEqual([{ status: "MISMATCH_REVIEW", count: 5 }]);
    expect(await counts()).toMatchObject({ payments: 5, events: 5, challenges: 0, accounts: 0 });
  });

  it.each([
    ["manual settlement", { manuallyMarked: true, overPaid: false }, "MANUAL_SETTLEMENT"],
    ["overpayment", { manuallyMarked: false, overPaid: true }, "OVERPAYMENT"],
    [
      "missing manuallyMarked",
      { manuallyMarked: undefined, overPaid: false },
      "SETTLEMENT_EVIDENCE_MISSING",
    ],
    [
      "missing overPaid",
      { manuallyMarked: false, overPaid: undefined },
      "SETTLEMENT_EVIDENCE_MISSING",
    ],
  ] as const)("blocks signed %s evidence without provisioning", async (key, evidence, reason) => {
    const created = await createPayableCheckout(`evidence-${key}`);
    const payment = await startPayment(created.publicCheckoutId, `evidence-payment-${key}`);
    const invoiceId = await setInvoice(payment.paymentId, "Settled", "0", "0.0002");
    const settled = rawEvent(
      `evidence-delivery-${key}`,
      invoiceId,
      "InvoiceSettled",
      false,
      evidence,
    );
    await webhook.execute(settled.body, settled.signature);
    await webhook.execute(settled.body, settled.signature);

    await expect(payments.getOwnPayment(USER_ID, created.publicCheckoutId)).resolves.toMatchObject({
      status: "MISMATCH_REVIEW",
    });
    const metadata = await testDatabase.client.query<
      { provider_metadata: Record<string, unknown> } & Record<string, unknown>
    >("SELECT provider_metadata FROM payments WHERE public_payment_id=$1", [payment.paymentId]);
    expect(metadata.rows[0]?.provider_metadata).toMatchObject({ mismatchReason: reason });
    expect(await counts()).toMatchObject({ payments: 1, events: 1, challenges: 0, accounts: 0 });
  });

  it("blocks authoritative PaidOver and preserves review state after a later clean settlement", async () => {
    const created = await createPayableCheckout("paid-over");
    const payment = await startPayment(created.publicCheckoutId, "paid-over-payment");
    const invoiceId = await setInvoice(
      payment.paymentId,
      "Settled",
      "0",
      "0.0002",
      false,
      "PaidOver",
    );
    const paidOver = rawEvent("paid-over-delivery", invoiceId, "InvoiceSettled");
    await webhook.execute(paidOver.body, paidOver.signature);

    await setInvoice(payment.paymentId, "Settled", "0", "0.0002");
    const clean = rawEvent("clean-after-review", invoiceId, "InvoiceSettled", true);
    await webhook.execute(clean.body, clean.signature);

    await expect(payments.getOwnPayment(USER_ID, created.publicCheckoutId)).resolves.toMatchObject({
      status: "MISMATCH_REVIEW",
    });
    expect(await counts()).toMatchObject({ payments: 1, events: 2, challenges: 0, accounts: 0 });
  });

  it("does not downgrade CONFIRMED after delayed Processing or ReceivedPayment", async () => {
    const created = await createPayableCheckout("ordering");
    const payment = await startPayment(created.publicCheckoutId, "ordering-payment");
    const invoiceId = await setInvoice(payment.paymentId, "Settled", "0", "0.0002");
    const settled = rawEvent("ordering-settled", invoiceId, "InvoiceSettled");
    await webhook.execute(settled.body, settled.signature);
    for (const [delivery, type] of [
      ["late-processing", "InvoiceProcessing"],
      ["late-received", "InvoiceReceivedPayment"],
      ["late-expired", "InvoiceExpired"],
    ] as const) {
      const delayed = rawEvent(delivery, invoiceId, type);
      await webhook.execute(delayed.body, delayed.signature);
    }
    await expect(payments.getOwnPayment(USER_ID, created.publicCheckoutId)).resolves.toMatchObject({
      status: "CONFIRMED",
    });
    expect(await counts()).toMatchObject({ challenges: 1, accounts: 1 });
  });
});
