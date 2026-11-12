import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { flipRollingCatalog, withTransaction } from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { MockPaymentProvider, type PaymentInvoice } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import { ALLOW_ALL_ELIGIBILITY, type BillingPort } from "../../billing/billing-port.js";
import { BillingRouter } from "../../billing/billing-router.js";
import { LegacyBillingRetirement } from "../../billing/legacy-billing-retirement.js";
import { RollingBillingService } from "../../billing/rolling-billing-service.js";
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

/**
 * Puts a freshly migrated test database on the catalog a deploy produces: the real
 * `flipRollingCatalog` (the step the migrate-job bootstrap runs at activation) retires the 9..99
 * One-Step rows, writes One-Step rows at the PUBLISHED rolling prices and activates Two-Step
 * (spec 9.1, D-73). The authority phase is not changed. Production never sells from the pre-flip
 * catalog, so a test that buys must not either (PV-PROD-READY-001 P0-7).
 */
export async function deployRollingCatalog(database: IsolatedTestDatabase): Promise<void> {
  await withTransaction(database.client.pool, (transaction) => flipRollingCatalog(transaction));
}

/** Settable clock; starts at the real instant (rolling grants use the database clock). */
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
  /** The production wiring: `BillingRouter(LegacyBillingRetirement, RollingBillingService)`. */
  readonly billing: BillingPort;
  readonly persistence: DrizzlePaymentPersistence;
  readonly fulfillment: FulfillPaidChallengeOrderUseCase;
  readonly provider: MockPaymentProvider;
  readonly rig: NowPaymentsTestRig;
  /** A fresh user, rolling one-week obligation and bound hosted invoice (AWAITING_PAYMENT). */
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
  /** The exact net payable amount of the obligation (USD, 8 decimals). */
  readonly amount: string;
  readonly payment: PaymentIntentRecord;
  readonly invoice: PaymentInvoice;
}

/**
 * Opens one disposable database with the rolling billing fixture the settlement tests drive (one
 * purchased week through the real `RollingBillingService`, the router with the legacy retirement
 * port as in production), wired to the real persistence and application services over the fake
 * provider.
 */
export async function openPaymentTestWorld(): Promise<PaymentTestWorld> {
  const database = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
  await deployRollingCatalog(database);
  await database.client.query(
    "UPDATE challenge_model_rule_versions SET effective_at=$1 WHERE status='ACTIVE'",
    [new Date("2026-01-01T00:00:00Z")],
  );
  const start = new Date();
  const clock = new MutableClock(start);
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
  const fulfillment = new FulfillPaidChallengeOrderUseCase(commerce, creation, clock);
  const rolling = new RollingBillingService({
    database: database.client,
    clock,
    orders,
    fulfillment,
    eligibility: ALLOW_ALL_ELIGIBILITY,
  });
  const billing: BillingPort = new BillingRouter(
    new LegacyBillingRetirement(database.client, clock),
    rolling,
  );
  const persistence = new DrizzlePaymentPersistence(database.client, billing);
  const provider = new MockPaymentProvider({ clock });
  const rig = new NowPaymentsTestRig({ persistence, provider, fulfillment, clock, billing });
  await database.client.query(
    "INSERT INTO display_id_counters(namespace,next_value,updated_at) VALUES('CHALLENGE_1S',926000,$1) ON CONFLICT(namespace) DO NOTHING",
    [start],
  );
  const product = (
    await database.client.query<{ id: string }>(
      "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND status='ACTIVE' AND account_size=10000 AND challenge_type='ONE_STEP'",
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
      const issuedResult = await rolling.issue({
        userId,
        kind: "PURCHASE",
        productId: product.id,
        weeks: 1,
        idempotencyKey: randomUUID(),
      });
      if (issuedResult.outcome !== "ISSUED") throw new Error("TEST_PURCHASE_NOT_ISSUED");
      const purchased = issuedResult.obligation;
      const reserved = await billing.reservePayment({
        userId,
        obligationId: purchased.obligationId,
        idempotencyKey: randomUUID(),
        provider: "MOCK",
        network: "NOWPAYMENTS_HOSTED",
      });
      const invoiceId = options.invoiceId ?? `np-${reserved.public_payment_id}`;
      const created = await provider.createInvoice({
        amount: purchased.amount,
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
        amount: purchased.amount,
        payment,
        invoice,
      });
    },
    async close() {
      await database.close();
    },
  };
}
