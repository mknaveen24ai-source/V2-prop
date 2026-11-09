import type { ProviderPaymentEvidence } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import type { BillingPort } from "../../billing/billing-port.js";
import type { PaymentPolicy } from "../domain/payment-policy.js";
import type { InvoiceMembershipProof, NowPaymentsSiblingEvidence } from "../domain/index.js";
import { normalizeNowPaymentsStatus } from "../domain/index.js";
import type { FulfillPaidChallengeOrderUseCase } from "./fulfill-paid-challenge-order.js";
import type {
  AppliedProviderEvidence,
  PaymentIntentRecord,
  PaymentPersistencePort,
  PaymentReconciliationTrigger,
} from "./payment-ports.js";
import type { StandalonePurchaseRetirementPort } from "./standalone-purchase-retirement.js";

export interface ApplyEvidenceCommand {
  readonly payment: PaymentIntentRecord;
  /** Authenticated provider retrieval (`GET /v1/payment/{id}`), never IPN content. */
  readonly evidence: ProviderPaymentEvidence;
  readonly trigger: PaymentReconciliationTrigger;
  readonly listedSiblings: readonly NowPaymentsSiblingEvidence[];
  readonly invoiceMembership: InvoiceMembershipProof;
  /**
   * When the evidence was retrieved. The binder's `verifiedAt` is the earlier of this and the first
   * authenticated funds observation (`payments.detected_at`); an IPN delay proves nothing.
   */
  readonly retrievedAt: Date;
  readonly claimId?: string;
  readonly inbox?: {
    readonly id: string;
    readonly claimId: string;
    readonly claimGeneration: number;
  };
}

/**
 * Applies authenticated provider evidence to a bound local payment through the locked settlement
 * transaction. The decision itself is the persistence layer's (recomputed under locks, F1): this
 * service only prepares the out-of-transaction fulfillment context and routes the confirmed money
 * to the billing router or the standalone checkout fulfillment.
 */
export class PaymentSettlementService {
  constructor(
    private readonly persistence: PaymentPersistencePort,
    private readonly fulfillment: FulfillPaidChallengeOrderUseCase,
    private readonly policy: PaymentPolicy,
    private readonly clock: Clock,
    private readonly billing?: BillingPort,
    /** S7-R1: holds a late confirmation of a standalone purchase at the rolling cutover. */
    private readonly standaloneRetirement?: StandalonePurchaseRetirementPort,
  ) {}

  async applyEvidence(command: ApplyEvidenceCommand): Promise<AppliedProviderEvidence> {
    const { payment, evidence } = command;
    const appliedAt = this.clock.now();
    // Only a finished payment can confirm, so only then is the fulfillment context prepared. The
    // authoritative decision is made again under the locks inside the persistence transaction.
    const candidate = normalizeNowPaymentsStatus(evidence.status) === "finished";
    const prepared = candidate ? await this.fulfillment.prepareTransactionBoundExecution() : null;
    return this.persistence.applyProviderEvidence({
      provider: payment.provider as "NOWPAYMENTS" | "MOCK",
      paymentId: payment.id,
      evidence,
      trigger: command.trigger,
      acceptedCoins: this.policy.acceptedCoins,
      listedSiblings: command.listedSiblings,
      invoiceMembership: command.invoiceMembership,
      retrievedAt: command.retrievedAt,
      appliedAt,
      pendingPollSeconds: this.policy.pendingPollSeconds,
      ...(command.claimId === undefined ? {} : { claimId: command.claimId }),
      ...(command.inbox === undefined ? {} : { inbox: command.inbox }),
      ...(prepared === null
        ? {}
        : {
            fulfill: async (transaction, checkoutId, paymentId, verifiedAt, invoice) => {
              if (payment.billingObligationId) {
                if (!this.billing) throw new Error("BILLING_FULFILLMENT_REQUIRED");
                return this.billing.fulfillInTransaction(
                  transaction,
                  paymentId,
                  invoice,
                  appliedAt,
                  this.fulfillment,
                  prepared,
                  verifiedAt,
                );
              }
              if (
                this.standaloneRetirement !== undefined &&
                (await this.standaloneRetirement.holdLateStandalone(
                  transaction,
                  paymentId,
                  appliedAt,
                ))
              )
                return true;
              return this.fulfillment.executeInTransaction(
                transaction,
                checkoutId,
                paymentId,
                prepared,
              );
            },
          }),
    });
  }
}
