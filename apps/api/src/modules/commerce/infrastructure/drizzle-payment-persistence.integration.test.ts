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
  AdminPaymentReviewUseCases,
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
const ADMIN_ID = "36000000-0000-4000-8000-000000000004";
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
  readonly reviews: number;
  readonly attributions: number;
  readonly commissions: number;
  readonly security_events: number;
}

describe("Day 36-37 payment operations flow against PostgreSQL", () => {
  let testDatabase: IsolatedTestDatabase;
  let provider: MockPaymentProvider;
  let payments: DrizzlePaymentPersistence;
  let initiate: InitiateChallengePaymentUseCase;
  let webhook: ProcessBtcPayWebhookUseCase;
  let fulfill: FulfillPaidChallengeOrderUseCase;
  let checkout: CreateChallengeOrderUseCase;
  let reviews: AdminPaymentReviewUseCases;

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
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,'day37-admin@example.test','Day37-Admin@example.test','Day 37 Admin',
               'SUPER_ADMIN','ACTIVE',$2,$2)`,
      [ADMIN_ID, NOW],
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
    reviews = new AdminPaymentReviewUseCases(payments, provider, fulfill, policy, new FixedClock());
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

  async function createPayableCheckout(
    idempotencyKey: string = randomUUID(),
    affiliateCode?: string,
  ) {
    return checkout.execute({
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      idempotencyKey,
      ...(affiliateCode === undefined ? {} : { affiliateCode }),
    });
  }

  async function seedAffiliate(
    options: { readonly overrideRate?: string; readonly ownerUserId?: UserId } = {},
  ) {
    const affiliateId = randomUUID();
    const codeId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO affiliate_profiles
         (id,user_id,status,qualifying_purchase_count_projection,commission_override_pct,
          override_effective_at,created_at,updated_at,version)
       VALUES ($1,$2,'ACTIVE',0,$3,$4,$4,$4,0)`,
      [affiliateId, options.ownerUserId ?? SECOND_USER_ID, options.overrideRate ?? null, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO affiliate_codes
         (id,affiliate_id,code_normalized,code_display,code_source,status,created_at,updated_at,version)
       VALUES ($1,$2,'DAY37AFF','Day37Aff','CUSTOM','ACTIVE',$3,$3,0)`,
      [codeId, affiliateId, NOW],
    );
    return { affiliateId, codeId };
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
         (SELECT COUNT(*)::int FROM drawdown_states) AS drawdown,
         (SELECT COUNT(*)::int FROM payment_mismatch_reviews) AS reviews,
         (SELECT COUNT(*)::int FROM affiliate_attributions) AS attributions,
         (SELECT COUNT(*)::int FROM affiliate_commissions) AS commissions,
         (SELECT COUNT(*)::int FROM security_events) AS security_events`,
      [],
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error("State counts are missing");
    return row;
  }

  function reviewRequest(publicPaymentId: string, reason = "Provider evidence reviewed") {
    return {
      publicPaymentId,
      adminId: ADMIN_ID,
      adminSessionId: randomUUID(),
      reason,
      requestId: randomUUID(),
    };
  }

  async function createMismatch(input: {
    readonly key: string;
    readonly due: string;
    readonly paid: string;
    readonly manuallyMarked?: boolean;
    readonly additionalStatus?: string | null;
    readonly paymentMethodId?: string;
    readonly affiliateCode?: string;
  }) {
    const created = await createPayableCheckout(input.key, input.affiliateCode);
    const payment = await startPayment(created.publicCheckoutId, `${input.key}-payment`);
    const current = await provider.getInvoice(`mock-${payment.paymentId}`);
    provider.putInvoice(
      {
        ...current,
        status: "Settled",
        manuallyMarked: input.manuallyMarked ?? false,
        additionalStatus: input.additionalStatus ?? null,
      },
      [
        {
          paymentMethodId: input.paymentMethodId ?? "BTC-CHAIN",
          due: input.due,
          paid: input.paid,
        },
      ],
    );
    const settled = rawEvent(`${input.key}-delivery`, current.id, "InvoiceSettled");
    await webhook.execute(settled.body, settled.signature);
    return { created, payment, invoiceId: current.id };
  }

  async function createIdentityMismatchWithoutMethodEvidence(input: {
    readonly key: string;
    readonly affiliateCode?: string;
  }) {
    const created = await createPayableCheckout(input.key, input.affiliateCode);
    const payment = await startPayment(created.publicCheckoutId, `${input.key}-payment`);
    const current = await provider.getInvoice(`mock-${payment.paymentId}`);
    provider.putInvoice({ ...current, storeId: "foreign-store", status: "Settled" }, []);
    const settled = rawEvent(`${input.key}-delivery`, current.id, "InvoiceSettled");
    await webhook.execute(settled.body, settled.signature);
    return { created, payment };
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

  it("recognizes one affiliate commission only after normal paid fulfillment and replay", async () => {
    const { affiliateId } = await seedAffiliate({ overrideRate: "12.50000000" });
    const created = await createPayableCheckout("affiliate-auto", "DAY37AFF");
    const payment = await startPayment(created.publicCheckoutId, "affiliate-auto-payment");
    const invoiceId = await setInvoice(payment.paymentId, "Settled", "0", "0.0002");
    const settled = rawEvent("affiliate-auto-settled", invoiceId, "InvoiceSettled");
    await webhook.execute(settled.body, settled.signature);
    const redelivery = rawEvent("affiliate-auto-redelivery", invoiceId, "InvoiceSettled", true);
    await webhook.execute(redelivery.body, redelivery.signature);
    await fulfill.execute(
      created.checkoutId,
      (await payments.getPaymentReviewContext(payment.paymentId)).id,
    );

    const commission = await testDatabase.client.query<
      {
        affiliate_id: string;
        qualifying_purchase_count_snapshot: string;
        tier_rate: string;
        override_rate_snapshot: string | null;
        applied_rate: string;
        commission_basis: string;
        commission_amount: string;
        currency: string;
        projection: string;
      } & Record<string, unknown>
    >(
      `SELECT commission.affiliate_id,commission.qualifying_purchase_count_snapshot,
              commission.tier_rate,commission.override_rate_snapshot,commission.applied_rate,
              commission.commission_basis,commission.commission_amount,commission.currency,
              profile.qualifying_purchase_count_projection AS projection
         FROM affiliate_commissions commission
         JOIN affiliate_profiles profile ON profile.id=commission.affiliate_id`,
      [],
    );
    expect(commission.rows).toEqual([
      {
        affiliate_id: affiliateId,
        qualifying_purchase_count_snapshot: "1",
        tier_rate: "10.00000000",
        override_rate_snapshot: "12.50000000",
        applied_rate: "12.50000000",
        commission_basis: "16.00000000",
        commission_amount: "2.00000000",
        currency: "USD",
        projection: "1",
      },
    ]);
    expect(await counts()).toMatchObject({ commissions: 1, challenges: 1, accounts: 1 });
  });

  it("fulfills a paid self-referral under concurrent replay without commission effects", async () => {
    const { affiliateId } = await seedAffiliate({ ownerUserId: USER_ID });
    const created = await createPayableCheckout("self-affiliate-auto", "DAY37AFF");
    const payment = await startPayment(created.publicCheckoutId, "self-affiliate-auto-payment");
    const invoiceId = await setInvoice(payment.paymentId, "Settled", "0", "0.0002");
    const deliveries = Array.from({ length: 20 }, (_, index) =>
      rawEvent(`self-affiliate-auto-${index}`, invoiceId, "InvoiceSettled", index > 0),
    );

    await Promise.all(
      deliveries.map((delivery) => webhook.execute(delivery.body, delivery.signature)),
    );
    const context = await payments.getPaymentReviewContext(payment.paymentId);
    await fulfill.execute(created.checkoutId, context.id);

    const profile = await testDatabase.client.query<
      { qualifying_purchase_count_projection: string } & Record<string, unknown>
    >("SELECT qualifying_purchase_count_projection FROM affiliate_profiles WHERE id=$1", [
      affiliateId,
    ]);
    expect(profile.rows[0]?.qualifying_purchase_count_projection).toBe("0");
    expect(await counts()).toMatchObject({
      attributions: 1,
      commissions: 0,
      challenges: 1,
      accounts: 1,
    });
  });

  it("fulfills an approved self-referral mismatch without commission effects", async () => {
    const { affiliateId } = await seedAffiliate({ ownerUserId: USER_ID });
    const { payment } = await createMismatch({
      key: "self-affiliate-approved",
      due: "0.0001",
      paid: "0.0001",
      affiliateCode: "DAY37AFF",
    });

    await expect(reviews.approve(reviewRequest(payment.paymentId))).resolves.toMatchObject({
      status: "CONFIRMED",
      decision: "APPROVED",
    });
    const profile = await testDatabase.client.query<
      { qualifying_purchase_count_projection: string } & Record<string, unknown>
    >("SELECT qualifying_purchase_count_projection FROM affiliate_profiles WHERE id=$1", [
      affiliateId,
    ]);
    expect(profile.rows[0]?.qualifying_purchase_count_projection).toBe("0");
    expect(await counts()).toMatchObject({
      attributions: 1,
      reviews: 1,
      commissions: 0,
      challenges: 1,
      accounts: 1,
    });
  });

  it("serializes 50 approvals into one decision, fulfillment and affiliate commission", async () => {
    await seedAffiliate();
    const { created, payment } = await createMismatch({
      key: "fifty-approvals",
      due: "0.0001",
      paid: "0.0001",
      affiliateCode: "DAY37AFF",
    });
    await expect(reviews.list(10, 0)).resolves.toMatchObject({
      items: [{ paymentId: payment.paymentId, mismatchReason: "UNDERPAYMENT" }],
      pagination: { limit: 10, offset: 0, hasMore: false },
    });
    await expect(reviews.detail(payment.paymentId)).resolves.toMatchObject({
      paymentId: payment.paymentId,
      checkoutStatus: "AWAITING_PAYMENT",
      orders: [
        {
          orderId: created.orders[0]?.publicOrderId,
          status: "AWAITING_PAYMENT",
          finalAmount: "16.00000000",
          currency: "USD",
        },
      ],
      events: [{ eventType: "InvoiceSettled" }],
      decision: null,
    });

    const outcomes = await Promise.all(
      Array.from({ length: 50 }, () => reviews.approve(reviewRequest(payment.paymentId))),
    );
    expect(outcomes).toHaveLength(50);
    expect(outcomes.every((outcome) => outcome.decision === "APPROVED")).toBe(true);
    expect(await counts()).toMatchObject({
      reviews: 1,
      challenges: 1,
      accounts: 1,
      commissions: 1,
      security_events: 1,
    });
    await expect(reviews.list(10, 0)).resolves.toMatchObject({ items: [] });
    await expect(reviews.detail(payment.paymentId)).resolves.toMatchObject({
      status: "CONFIRMED",
      decision: { decision: "APPROVED" },
    });
  }, 30_000);

  it("serializes 50 evidence-less identity rejections into one fail-closed decision", async () => {
    await seedAffiliate();
    const { payment } = await createIdentityMismatchWithoutMethodEvidence({
      key: "fifty-rejections",
      affiliateCode: "DAY37AFF",
    });
    await expect(reviews.approve(reviewRequest(payment.paymentId))).rejects.toMatchObject({
      code: "PAYMENT_REVIEW_REASON_NOT_APPROVABLE",
    });
    await expect(payments.getPaymentReviewContext(payment.paymentId)).resolves.toMatchObject({
      status: "MISMATCH_REVIEW",
      expectedAssetQuantity: null,
      receivedAssetQuantity: null,
    });
    const outcomes = await Promise.all(
      Array.from({ length: 50 }, () => reviews.reject(reviewRequest(payment.paymentId))),
    );
    expect(outcomes.every((outcome) => outcome.decision === "REJECTED")).toBe(true);
    await expect(reviews.reject(reviewRequest(payment.paymentId))).resolves.toMatchObject({
      status: "FAILED",
      decision: "REJECTED",
      replayed: true,
    });
    await expect(reviews.approve(reviewRequest(payment.paymentId))).rejects.toMatchObject({
      code: "PAYMENT_REVIEW_ALREADY_REJECTED",
    });
    expect(await payments.getOwnPayment(USER_ID, payment.checkoutId)).toMatchObject({
      status: "FAILED",
    });
    const decision = await testDatabase.client.query<
      {
        decision: string;
        expected_asset_quantity: string | null;
        received_asset_quantity: string | null;
      } & Record<string, unknown>
    >(
      `SELECT decision,expected_asset_quantity,received_asset_quantity
         FROM payment_mismatch_reviews`,
      [],
    );
    expect(decision.rows).toEqual([
      {
        decision: "REJECTED",
        expected_asset_quantity: null,
        received_asset_quantity: null,
      },
    ]);
    expect(await counts()).toMatchObject({
      reviews: 1,
      attributions: 1,
      challenges: 0,
      accounts: 0,
      commissions: 0,
      security_events: 1,
    });
  }, 30_000);

  it("allows exactly one durable outcome in an approve versus reject race", async () => {
    const { payment } = await createMismatch({
      key: "approve-reject-race",
      due: "0.0001",
      paid: "0.0001",
    });
    const outcomes = await Promise.allSettled([
      reviews.approve(reviewRequest(payment.paymentId, "Approve race")),
      reviews.reject(reviewRequest(payment.paymentId, "Reject race")),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    const durable = await testDatabase.client.query<
      { decision: string; status: string } & Record<string, unknown>
    >(
      `SELECT review.decision,payment.status
         FROM payment_mismatch_reviews review
         JOIN payments payment ON payment.id=review.payment_id`,
      [],
    );
    expect(durable.rows).toHaveLength(1);
    expect(durable.rows[0]).toSatisfy(
      (row: { decision: string; status: string }) =>
        (row.decision === "APPROVED" && row.status === "CONFIRMED") ||
        (row.decision === "REJECTED" && row.status === "FAILED"),
    );
    const state = await counts();
    expect(state.reviews).toBe(1);
    expect(state.challenges).toBe(durable.rows[0]?.decision === "APPROVED" ? 1 : 0);
    expect(state.accounts).toBe(durable.rows[0]?.decision === "APPROVED" ? 1 : 0);
  });

  it("blocks manual provider marking without funds and foreign invoice authority", async () => {
    const manual = await createMismatch({
      key: "manual-no-funds",
      due: "0.0002",
      paid: "0",
      manuallyMarked: true,
    });
    await expect(reviews.approve(reviewRequest(manual.payment.paymentId))).rejects.toMatchObject({
      code: "PAYMENT_REVIEW_FUNDS_UNPROVEN",
    });
    expect((await counts()).reviews).toBe(0);

    await resetDatabaseTables(testDatabase);
    await testDatabase.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,360001,'day36@example.test','Day36@example.test','ACTIVE',$3,$3),
              ($2,360002,'day36-other@example.test','Day36-Other@example.test','ACTIVE',$3,$3)`,
      [USER_ID, SECOND_USER_ID, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,'day37-admin@example.test','Day37-Admin@example.test','Day 37 Admin',
               'SUPER_ADMIN','ACTIVE',$2,$2)`,
      [ADMIN_ID, NOW],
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
    const foreign = await createMismatch({
      key: "foreign-authority",
      due: "0.0001",
      paid: "0.0001",
    });
    const authoritative = await provider.getInvoice(foreign.invoiceId);
    provider.putInvoice({ ...authoritative, storeId: "foreign-store", orderId: randomUUID() }, [
      { paymentMethodId: "BTC-CHAIN", due: "0.0001", paid: "0.0001" },
    ]);
    await expect(reviews.approve(reviewRequest(foreign.payment.paymentId))).rejects.toMatchObject({
      code: "PAYMENT_REVIEW_IDENTITY_MISMATCH",
    });
    await expect(
      reviews.reject(reviewRequest(foreign.payment.paymentId, "Foreign authority rejected")),
    ).resolves.toMatchObject({ status: "FAILED", decision: "REJECTED" });
    expect((await counts()).reviews).toBe(1);
  });

  it("routes only authoritative late settlement from EXPIRED to review before approval", async () => {
    const created = await createPayableCheckout("late-payment");
    const payment = await startPayment(created.publicCheckoutId, "late-payment-intent");
    const invoiceId = await setInvoice(payment.paymentId, "Expired", "0.0002", "0");
    const expired = rawEvent("late-expired", invoiceId, "InvoiceExpired");
    await webhook.execute(expired.body, expired.signature);
    await expect(payments.getOwnPayment(USER_ID, created.publicCheckoutId)).resolves.toMatchObject({
      status: "EXPIRED",
    });

    await setInvoice(payment.paymentId, "Settled", "0", "0.0002");
    const settled = rawEvent("late-settled", invoiceId, "InvoiceSettled");
    await webhook.execute(settled.body, settled.signature);
    await expect(reviews.detail(payment.paymentId)).resolves.toMatchObject({
      status: "MISMATCH_REVIEW",
      mismatchReason: "LATE_PAYMENT",
      decision: null,
    });
    expect(await counts()).toMatchObject({ challenges: 0, accounts: 0, security_events: 1 });

    await reviews.approve(reviewRequest(payment.paymentId, "Late funds reconciled"));
    expect(await counts()).toMatchObject({ reviews: 1, challenges: 1, accounts: 1 });
  });

  it("never resurrects FAILED after a later authoritative settlement", async () => {
    const created = await createPayableCheckout("failed-terminal");
    const payment = await startPayment(created.publicCheckoutId, "failed-terminal-payment");
    const invoiceId = await setInvoice(payment.paymentId, "Invalid", "0.0002", "0");
    const invalid = rawEvent("failed-invalid", invoiceId, "InvoiceInvalid");
    await webhook.execute(invalid.body, invalid.signature);
    await setInvoice(payment.paymentId, "Settled", "0", "0.0002");
    const settled = rawEvent("failed-later-settled", invoiceId, "InvoiceSettled");
    await webhook.execute(settled.body, settled.signature);
    await expect(payments.getOwnPayment(USER_ID, created.publicCheckoutId)).resolves.toMatchObject({
      status: "FAILED",
    });
    expect(await counts()).toMatchObject({ reviews: 0, challenges: 0, accounts: 0 });
  });

  it("recovers approval crashes both before fulfillment and after fulfillment commit", async () => {
    for (const crashAfterFulfillment of [false, true]) {
      const { payment } = await createMismatch({
        key: `approval-crash-${crashAfterFulfillment}`,
        due: "0.0001",
        paid: "0.0001",
      });
      const crashing = new AdminPaymentReviewUseCases(
        payments,
        provider,
        {
          execute: async (checkoutId: string, paymentId: string) => {
            if (crashAfterFulfillment) await fulfill.execute(checkoutId, paymentId);
            throw new Error("simulated response loss");
          },
        } as never,
        policy,
        new FixedClock(),
      );
      await expect(crashing.approve(reviewRequest(payment.paymentId))).rejects.toThrow(
        "simulated response loss",
      );
      await expect(reviews.approve(reviewRequest(payment.paymentId))).resolves.toMatchObject({
        decision: "APPROVED",
        replayed: true,
      });
    }
    expect(await counts()).toMatchObject({ reviews: 2, challenges: 2, accounts: 2 });
  });
});
