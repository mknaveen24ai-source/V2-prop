/**
 * PV-ROLLING-MODEL-002 Phase 5 (design 4.5), Phase 9 cutover (design R8): selects the legacy or the
 * rolling billing port from data, per obligation (`purchased_weeks IS NOT NULL`). Live DI wires
 * `new BillingRouter(new LegacyBillingRetirement(...), rollingBillingService)`: a legacy obligation
 * goes to the retirement port (no new issuance, late money held for review), a rolling obligation to
 * the rolling service. `rolling === null` (a rolling obligation with no rolling service throws
 * `ROLLING_BILLING_NOT_ENABLED` BEFORE any write) exists only for isolated unit hosts and is
 * unreachable in the production wiring, which `rolling-cutover-composition.test.ts` pins.
 */
import type { DatabaseTransaction, QueryResultRow } from "@propfirm/database";
import type { PaymentInvoice } from "@propfirm/providers";
import type { PreparedChallengeCreationContext } from "../challenges/application/index.js";
import type { FulfillPaidChallengeOrderUseCase } from "../commerce/application/fulfill-paid-challenge-order.js";
import type { PaymentSettlementTransaction } from "../commerce/application/payment-settlement-transaction.js";
import { databaseTransactionForPaymentSettlement } from "../commerce/infrastructure/payment-settlement-transaction.js";
import {
  RollingBillingError,
  type BillingPort,
  type ReservedBillingPayment,
} from "./billing-port.js";
import type { LegacyBillingPort } from "./legacy-billing-retirement.js";

type BillingKind = "LEGACY" | "ROLLING";

export class BillingRouter implements BillingPort {
  constructor(
    private readonly legacy: LegacyBillingPort,
    private readonly rolling: BillingPort | null,
  ) {}

  private service(kind: BillingKind): BillingPort {
    if (kind === "LEGACY") return this.legacy;
    if (this.rolling === null) throw new RollingBillingError("ROLLING_BILLING_NOT_ENABLED");
    return this.rolling;
  }

  /** One read: the obligation of a payment is rolling exactly when `purchased_weeks IS NOT NULL`. */
  private async paymentKind(tx: DatabaseTransaction, paymentId: string): Promise<BillingKind> {
    const row = (
      await tx.query<{ rolling: boolean } & QueryResultRow>(
        `SELECT (o.purchased_weeks IS NOT NULL) AS rolling
           FROM billing_obligations o
          WHERE o.id = (SELECT p.billing_obligation_id FROM payments p WHERE p.id = $1)`,
        [paymentId],
      )
    ).rows[0];
    return row?.rolling === true ? "ROLLING" : "LEGACY";
  }

  async isRollingPayment(tx: DatabaseTransaction, paymentId: string): Promise<boolean> {
    return (await this.paymentKind(tx, paymentId)) === "ROLLING";
  }

  async lockPaymentAuthority(tx: DatabaseTransaction, paymentId: string): Promise<void> {
    return this.service(await this.paymentKind(tx, paymentId)).lockPaymentAuthority(tx, paymentId);
  }

  async bindInvoice(
    tx: DatabaseTransaction,
    paymentId: string,
    invoice: PaymentInvoice,
    at: Date,
  ): Promise<void> {
    return this.service(await this.paymentKind(tx, paymentId)).bindInvoice(
      tx,
      paymentId,
      invoice,
      at,
    );
  }

  async fulfillInTransaction(
    capability: PaymentSettlementTransaction,
    paymentId: string,
    invoice: PaymentInvoice,
    at: Date,
    fulfillment: FulfillPaidChallengeOrderUseCase,
    prepared: PreparedChallengeCreationContext,
    verifiedAt?: Date,
  ): Promise<boolean> {
    const tx = databaseTransactionForPaymentSettlement(capability);
    return this.service(await this.paymentKind(tx, paymentId)).fulfillInTransaction(
      capability,
      paymentId,
      invoice,
      at,
      fulfillment,
      prepared,
      verifiedAt,
    );
  }

  async observeCorrection(
    tx: DatabaseTransaction,
    paymentId: string,
    invoice: PaymentInvoice,
    at: Date,
  ): Promise<boolean> {
    return this.service(await this.paymentKind(tx, paymentId)).observeCorrection(
      tx,
      paymentId,
      invoice,
      at,
    );
  }

  async reservePayment(input: {
    userId: string;
    obligationId: string;
    idempotencyKey: string;
  }): Promise<ReservedBillingPayment> {
    const kind: BillingKind = (await this.legacy.isRollingObligation(input.obligationId))
      ? "ROLLING"
      : "LEGACY";
    return this.service(kind).reservePayment(input);
  }

  now(): Date {
    return this.legacy.now();
  }

  assertInvoiceCreatable(reserved?: { readonly rolling?: boolean }): void {
    if (reserved?.rolling === true) return;
    this.legacy.assertInvoiceCreatable();
  }
}
