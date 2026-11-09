import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { MockPaymentProvider, type PaymentInvoice } from "@propfirm/providers";
import { WeeklyBillingCalendar, type Clock } from "@propfirm/shared/time";
import { WeeklyBillingService } from "../../billing/weekly-billing-service.js";
import { CreateChallengeUseCase } from "../../challenges/application/index.js";
import {
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeRiskBootstrap,
  UtcEvaluationTradingDay,
} from "../../challenges/infrastructure/index.js";
import { CreateChallengeOrderUseCase } from "../application/create-challenge-order.js";
import { FulfillPaidChallengeOrderUseCase } from "../application/fulfill-paid-challenge-order.js";
import type { PaymentIntentRecord } from "../application/payment-ports.js";
import { DrizzleActiveChallengeRuleResolver } from "../infrastructure/drizzle-active-challenge-rule-resolver.js";
import { DrizzleCommercePersistence } from "../infrastructure/drizzle-commerce-persistence.js";
import { DrizzlePaymentPersistence } from "../infrastructure/drizzle-payment-persistence.js";
import { NowPaymentsTestRig } from "./nowpayments-test-rig.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

/** Settable clock; defaults to a Saturday noon inside the weekly payment window. */
export class MutableClock implements Clock {
  constructor(public instant: Date) {}
  now(): Date {
    return new Date(this.instant);
  }
  advanceSeconds(seconds: number): void {
    this.instant = new Date(this.instant.getTime() + seconds * 1_000);
  }
}

export interface PaymentTestWorld {
  readonly database: IsolatedTestDatabase;
  readonly clock: MutableClock;
  readonly billing: WeeklyBillingService;
  readonly persistence: DrizzlePaymentPersistence;
  readonly fulfillment: FulfillPaidChallengeOrderUseCase;
  readonly provider: MockPaymentProvider;
  readonly rig: NowPaymentsTestRig;
  /** A fresh user, weekly obligation and bound hosted invoice (AWAITING_PAYMENT). */
  freshPayment(options?: {
    readonly invoiceId?: string;
    /** False leaves the payment CREATED with the provider invoice issued but not bound. */
    readonly bind?: boolean;
  }): Promise<BoundTestPayment>;
  close(): Promise<void>;
}

export interface BoundTestPayment {
  readonly userId: string;
  readonly obligationId: string;
  readonly subscriptionId: string;
  readonly payment: PaymentIntentRecord;
  readonly invoice: PaymentInvoice;
}

/**
 * Opens one disposable database with the legacy weekly billing fixture the settlement tests drive
 * (a Saturday noon clock inside the payment window), wired to the real persistence and application
 * services over the fake provider.
 */
export async function openPaymentTestWorld(): Promise<PaymentTestWorld> {
  const database = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
  const active = (
    await database.client.query<{ effective_at: Date }>(
      "SELECT effective_at FROM challenge_model_rule_versions WHERE status='ACTIVE' AND rule_version=4",
      [],
    )
  ).rows[0]!;
  const start = new Date(active.effective_at);
  start.setUTCDate(start.getUTCDate() + ((6 - start.getUTCDay() + 7) % 7 || 7));
  start.setUTCHours(12, 0, 0, 0);
  const clock = new MutableClock(start);
  if (!new WeeklyBillingCalendar(clock).paymentWindowOpen(start)) {
    throw new Error("TEST_CLOCK_OUTSIDE_PAYMENT_WINDOW");
  }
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
  const billing = new WeeklyBillingService(
    database.client,
    new WeeklyBillingCalendar(clock),
    orders,
  );
  const fulfillment = new FulfillPaidChallengeOrderUseCase(commerce, creation, clock);
  const persistence = new DrizzlePaymentPersistence(database.client, billing);
  const provider = new MockPaymentProvider({ clock });
  const rig = new NowPaymentsTestRig({ persistence, provider, fulfillment, clock, billing });
  await database.client.query(
    "INSERT INTO display_id_counters(namespace,next_value,updated_at) VALUES('CHALLENGE_1S',926000,$1) ON CONFLICT(namespace) DO NOTHING",
    [start],
  );
  const product = (
    await database.client.query<{ id: string }>(
      "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND status='ACTIVE' AND account_size=10000",
      [],
    )
  ).rows[0]!;
  let display = 926_001;

  return {
    database,
    clock,
    billing,
    persistence,
    fulfillment,
    provider,
    rig,
    async freshPayment(options = {}) {
      const userId = randomUUID();
      await database.client.query(
        `INSERT INTO users
           (id,display_number,email_normalized,email_original,status,created_at,updated_at)
         VALUES ($1,$2,$3,$3,'ACTIVE',$4,$4)`,
        [userId, display++, `np-${userId}@example.test`, clock.now()],
      );
      const purchased = await billing.purchase({
        userId,
        productId: product.id,
        idempotencyKey: randomUUID(),
      });
      const reserved = await billing.reservePayment({
        userId,
        obligationId: purchased.obligationId,
        idempotencyKey: randomUUID(),
        provider: "MOCK",
        network: "NOWPAYMENTS_HOSTED",
      });
      const invoiceId = options.invoiceId ?? `np-${reserved.public_payment_id}`;
      const created = await provider.createInvoice({
        amount: "9.00000000",
        currency: "USD",
        orderId: reserved.public_payment_id,
        publicCheckoutId: purchased.obligationId,
        publicPaymentId: reserved.public_payment_id,
        orderName: "settlement fixture",
        checkoutDeadline: new Date(clock.now().getTime() + 3_600_000),
        payCurrencies: ["btc"],
        intentFingerprint: "0".repeat(64),
      });
      const invoice: PaymentInvoice = Object.freeze({
        ...created,
        id: invoiceId,
        providerInvoiceId: invoiceId,
      });
      provider.putInvoice(invoice);
      const payment =
        options.bind === false
          ? await persistence.getPaymentByPublicId(reserved.public_payment_id)
          : await persistence.bindPaymentInvoice({
              paymentId: reserved.id,
              invoice,
              boundAt: clock.now(),
              nextReconciliationAt: new Date(clock.now().getTime() + 60_000),
            });
      return Object.freeze({
        userId,
        obligationId: purchased.obligationId,
        subscriptionId: purchased.subscriptionId,
        payment,
        invoice,
      });
    },
    async close() {
      await database.close();
    },
  };
}
