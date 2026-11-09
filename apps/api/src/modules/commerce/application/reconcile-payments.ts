import { randomUUID } from "node:crypto";
import type { PaymentProvider } from "@propfirm/providers";
import { PaymentProviderError } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import type { PaymentIntentRecord, PaymentPersistencePort } from "./payment-ports.js";
import { backoffSeconds } from "./process-payment-inbox.js";
import type { PaymentSettlementService } from "./payment-settlement.js";

export interface PaymentReconciliationConfig {
  readonly batchSize: number;
  readonly claimTtlSeconds: number;
  /** F3: this many CONSECUTIVE failures escalate a payment to MANUAL_REVIEW. */
  readonly maximumConsecutiveFailures: number;
  readonly pendingPollSeconds: number;
  readonly baseBackoffSeconds: number;
  /** How long past the checkout deadline an unpaid payment keeps being watched. */
  readonly lateWatchSeconds: number;
}

export interface PaymentReconciliationCounts {
  readonly claimed: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly createUnknown: number;
  readonly expired: number;
}

const CLAIM_LOST_CODES: ReadonlySet<string> = new Set([
  "PAYMENT_INBOX_CLAIM_LOST",
  "PAYMENT_RECONCILIATION_CLAIM_LOST",
]);

/**
 * Pending-payment reconciliation (design section 10). Claims due payments of the active provider
 * only (retired PLISIO rows are never polled) with no cumulative cap, retrieves authenticated
 * evidence for every provider payment of the invoice, and applies it through the same locked
 * settlement transaction as the inbox. A successful observation, pending or not, resets the
 * consecutive failures and reschedules; only consecutive failures can escalate (F3).
 */
export class ReconcilePaymentsUseCase {
  constructor(
    private readonly persistence: PaymentPersistencePort,
    private readonly provider: PaymentProvider,
    private readonly settlement: PaymentSettlementService,
    private readonly clock: Clock,
    private readonly config: PaymentReconciliationConfig,
  ) {}

  async executeBatch(): Promise<PaymentReconciliationCounts> {
    const now = this.clock.now();
    const swept = await this.persistence.sweepPaymentLifecycle({
      provider: this.provider.id,
      now,
      staleCreatedBefore: new Date(now.getTime() - this.config.claimTtlSeconds * 1_000),
      lateWatchSeconds: this.config.lateWatchSeconds,
    });
    const claimId = randomUUID();
    const payments = await this.persistence.claimReconciliationBatch({
      provider: this.provider.id,
      claimId,
      now,
      claimExpiredBefore: new Date(now.getTime() - this.config.claimTtlSeconds * 1_000),
      batchSize: this.config.batchSize,
    });
    let succeeded = 0;
    let failed = 0;
    for (const payment of payments) {
      try {
        const providerStatus = await this.poll(payment, "SCHEDULED", claimId);
        await this.persistence.recordReconciliationSuccess({
          paymentId: payment.id,
          provider: this.provider.id,
          claimId,
          at: this.clock.now(),
          pendingPollSeconds: this.config.pendingPollSeconds,
          providerStatus,
        });
        succeeded += 1;
      } catch (error: unknown) {
        const code =
          error instanceof PaymentProviderError
            ? error.code
            : typeof (error as { code?: unknown })?.code === "string"
              ? String((error as { code: string }).code)
              : "RECONCILIATION_FAILED";
        if (CLAIM_LOST_CODES.has(code)) continue;
        failed += 1;
        const at = this.clock.now();
        const delay = backoffSeconds(
          this.config.baseBackoffSeconds,
          payment.reconciliationConsecutiveFailures + 1,
        );
        await this.persistence.recordReconciliationFailure({
          paymentId: payment.id,
          provider: this.provider.id,
          claimId,
          trigger: "SCHEDULED",
          errorCode: code,
          attemptedAt: at,
          retryAt: new Date(at.getTime() + delay * 1_000),
          maximumConsecutiveFailures: this.config.maximumConsecutiveFailures,
        });
      }
    }
    return Object.freeze({
      claimed: payments.length,
      succeeded,
      failed,
      createUnknown: swept.createUnknown,
      expired: swept.expired,
    });
  }

  /** Admin "Reconcile with provider": same evidence path, no polling claim, resets the failures. */
  async executeOne(publicPaymentId: string): Promise<void> {
    const payment = await this.persistence.getPaymentByPublicId(publicPaymentId);
    if (payment.provider !== this.provider.id) {
      // R1 L6: a historical (retired provider) payment is refused, never reported as reconciled.
      throw new PaymentProviderError(
        "PAYMENT_PROVIDER_CAPABILITY_UNSUPPORTED",
        "Payment belongs to a provider that is not active",
        false,
      );
    }
    const observed = await this.poll(payment, "ADMIN", undefined);
    if (observed === "NONE" && payment.providerReference === null) {
      // A CREATE_UNKNOWN payment has no invoice id and there is no verified lookup by order id:
      // the operator must act from the provider dashboard. Never create a second invoice.
      throw new PaymentProviderError(
        "PAYMENT_PROVIDER_NOT_FOUND",
        "No provider payment is known for this intent",
        false,
      );
    }
  }

  /** Returns the last observed raw provider status, or null when nothing was observed. */
  private async poll(
    payment: PaymentIntentRecord,
    trigger: "SCHEDULED" | "ADMIN",
    claimId: string | undefined,
  ): Promise<string | null> {
    const known = await this.persistence.listKnownProviderPaymentIds(payment.id);
    const listingAvailable =
      payment.providerReference !== null && this.provider.capabilities.listPaymentsByInvoice;
    const listed =
      listingAvailable && payment.providerReference !== null
        ? await this.provider.listPaymentsByInvoice(payment.providerReference)
        : [];
    const ids = [...new Set([...known, ...listed.map((row) => row.providerPaymentId)])];
    let last: string | null = null;
    for (const id of ids) {
      const evidence = await this.provider.getPaymentEvidence(id);
      const retrievedAt = this.clock.now();
      // Without the JWT listing nothing can prove membership or other payments (fail closed in
      // the policy); stored evidence still supplies the known siblings under the lock.
      const discovery = listingAvailable
        ? {
            membership: listed.some((row) => row.providerPaymentId === id)
              ? ("MEMBER" as const)
              : ("NOT_MEMBER" as const),
            siblings: listed
              .filter((row) => row.providerPaymentId !== id)
              .map((row) => ({
                providerPaymentId: row.providerPaymentId,
                status: row.status,
                actuallyPaid: row.actuallyPaid,
              })),
          }
        : { membership: "UNAVAILABLE" as const, siblings: [] };
      await this.settlement.applyEvidence({
        payment,
        evidence,
        trigger,
        listedSiblings: discovery.siblings,
        invoiceMembership: discovery.membership,
        retrievedAt,
        ...(claimId === undefined ? {} : { claimId }),
      });
      last = evidence.status;
    }
    return last ?? (trigger === "ADMIN" ? "NONE" : null);
  }
}
