import { randomUUID } from "node:crypto";
import type { PaymentProvider } from "@propfirm/providers";
import { PaymentProviderError } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import type { PaymentPersistencePort } from "./payment-ports.js";
import type { PaymentSettlementService } from "./payment-settlement.js";

export interface PaymentReconciliationConfig {
  readonly batchSize: number;
  readonly claimTtlSeconds: number;
  readonly maximumAttempts: number;
  readonly baseBackoffSeconds: number;
}

export class ReconcilePaymentsUseCase {
  constructor(
    private readonly persistence: PaymentPersistencePort,
    private readonly provider: PaymentProvider,
    private readonly settlement: PaymentSettlementService,
    private readonly clock: Clock,
    private readonly config: PaymentReconciliationConfig,
  ) {}

  async executeBatch(): Promise<Readonly<{ claimed: number; succeeded: number; failed: number }>> {
    const now = this.clock.now();
    const claimId = randomUUID();
    const payments = await this.persistence.claimReconciliationBatch({
      claimId,
      now,
      claimExpiredBefore: new Date(now.getTime() - this.config.claimTtlSeconds * 1_000),
      batchSize: this.config.batchSize,
      maximumAttempts: this.config.maximumAttempts,
    });
    let succeeded = 0;
    let failed = 0;
    for (const payment of payments) {
      try {
        const discovered =
          payment.providerReference === null
            ? await this.provider.findInvoiceByOrderNumber(payment.publicPaymentId)
            : await this.provider.getInvoice(payment.providerReference);
        if (discovered === null) {
          throw new PaymentProviderError(
            "PAYMENT_PROVIDER_NOT_FOUND",
            "Plisio reconciliation could not find the invoice",
            true,
          );
        }
        const invoice = await this.resolveInvoiceFamily(discovered);
        const applied = await this.settlement.apply({
          invoice,
          trigger: payment.status === "CREATE_UNKNOWN" ? "CREATE_RECOVERY" : "SCHEDULED",
          claimId,
        });
        if (!applied) {
          throw new PaymentProviderError(
            "PAYMENT_PROVIDER_BAD_RESPONSE",
            "Plisio reconciliation returned an unbound invoice",
            false,
          );
        }
        succeeded += 1;
      } catch (error: unknown) {
        failed += 1;
        const attempts = Math.max(1, payment.reconciliationAttemptCount + 1);
        const delay = Math.min(3_600, this.config.baseBackoffSeconds * 2 ** Math.min(attempts, 6));
        await this.persistence.recordReconciliationFailure({
          paymentId: payment.id,
          claimId,
          trigger: payment.status === "CREATE_UNKNOWN" ? "CREATE_RECOVERY" : "SCHEDULED",
          errorCode: error instanceof PaymentProviderError ? error.code : "RECONCILIATION_FAILED",
          attemptedAt: this.clock.now(),
          retryAt: new Date(this.clock.now().getTime() + delay * 1_000),
        });
      }
    }
    return Object.freeze({ claimed: payments.length, succeeded, failed });
  }

  async executeOne(publicPaymentId: string): Promise<void> {
    const payment = await this.persistence.getPaymentByPublicId(publicPaymentId);
    if (payment.provider !== "PLISIO") return;
    const discovered =
      payment.providerReference === null
        ? await this.provider.findInvoiceByOrderNumber(payment.publicPaymentId)
        : await this.provider.getInvoice(payment.providerReference);
    if (discovered === null) {
      throw new PaymentProviderError(
        "PAYMENT_PROVIDER_NOT_FOUND",
        "Plisio reconciliation could not find the invoice",
        true,
      );
    }
    const invoice = await this.resolveInvoiceFamily(discovered);
    const applied = await this.settlement.apply({ invoice, trigger: "ADMIN" });
    if (!applied) {
      throw new PaymentProviderError(
        "PAYMENT_PROVIDER_BAD_RESPONSE",
        "Plisio reconciliation returned an unbound invoice",
        false,
      );
    }
  }

  private async resolveInvoiceFamily(invoice: Awaited<ReturnType<PaymentProvider["getInvoice"]>>) {
    if (this.provider.normalizeStatus(invoice.status) === "completed") return invoice;
    const childIds = [...new Set(invoice.childIds)].filter((id) => id !== invoice.id).slice(0, 10);
    let preferred = invoice;
    for (const childId of childIds) {
      const child = await this.provider.getInvoice(childId);
      if (this.provider.normalizeStatus(child.status) === "completed") return child;
      if (
        this.provider.normalizeStatus(preferred.status) === "cancelled duplicate" &&
        this.provider.normalizeStatus(child.status) !== "cancelled duplicate"
      ) {
        preferred = child;
      }
    }
    return preferred;
  }
}
