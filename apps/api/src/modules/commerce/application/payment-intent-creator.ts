import { createHash } from "node:crypto";
import type { PaymentInvoice, PaymentProvider } from "@propfirm/providers";
import { PaymentProviderError } from "@propfirm/providers";
import type { PaymentNetwork } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import { commerceError } from "../domain/commerce-domain.js";
import { invoiceBindingMismatch, type PaymentPolicy } from "../domain/payment-policy.js";
import type { PaymentIntentRecord, PaymentPersistencePort } from "./payment-ports.js";

/** Hosted checkout network written at creation for every active provider (the coin is evidence). */
export const HOSTED_PAYMENT_NETWORK: PaymentNetwork = "NOWPAYMENTS_HOSTED";

export interface PaymentIntentRequest {
  readonly orderName: string;
  readonly description?: string;
}

/**
 * The one creator of provider invoices (design section 6): challenge checkouts, rolling
 * obligations and the legacy initiator all go through it, so provider id, network, deadlines and
 * the ambiguity rules are never duplicated.
 *
 * Money safety: a durable local intent (fingerprint plus checkout deadline) is committed BEFORE
 * any provider call and only one caller wins it; a timeout, lost response or invalid success body
 * leaves `CREATE_UNKNOWN`, which is never retried, recreated or "recovered" by an empty lookup.
 */
export class PaymentIntentCreator {
  constructor(
    private readonly persistence: PaymentPersistencePort,
    private readonly provider: PaymentProvider,
    private readonly policy: PaymentPolicy,
    private readonly clock: Clock,
  ) {}

  /**
   * Refuses before any row exists: creation disabled, empty allowlist, or merchant coins that are
   * not a non-empty subset of the allowlist. Ingestion and reconciliation never call this.
   */
  async assertCreationAllowed(): Promise<void> {
    if (!this.policy.createEnabled || this.policy.acceptedCoins.length === 0) {
      throw commerceError("PAYMENT_CREATION_DISABLED", "Payment creation is not enabled");
    }
    if (this.provider.capabilities.listMerchantCoins) {
      const allowed = new Set(this.policy.acceptedCoins.map((coin) => coin.code));
      const enabled = await this.provider.listMerchantCoins();
      if (enabled.length === 0 || enabled.some((coin) => !allowed.has(coin))) {
        throw commerceError(
          "PAYMENT_PROVIDER_MERCHANT_COINS_MISMATCH",
          "Merchant coin settings do not match the accepted coin allowlist",
        );
      }
    }
  }

  /** The record to hand back to the caller: the payment after this creator ran (or lost the claim). */
  async create(
    payment: PaymentIntentRecord,
    request: PaymentIntentRequest,
  ): Promise<PaymentIntentRecord> {
    // A bound invoice, a historical provider's row or any state past CREATED is returned as is.
    if (payment.provider !== this.policy.providerId || payment.providerReference !== null) {
      return payment;
    }
    const codes = this.policy.acceptedCoins.map((coin) => coin.code).sort();
    const claim = await this.persistence.claimIntentCreation({
      paymentId: payment.id,
      ttlMinutes: this.policy.checkoutTtlMinutes,
      now: this.clock.now(),
      fingerprintOf: (context) =>
        createHash("sha256")
          .update(
            [
              context.obligationOrCheckoutId,
              context.expectedUsdAmount,
              codes.join(","),
              context.deadlineAt.toISOString(),
            ].join("|"),
          )
          .digest("hex"),
    });
    // Exactly one caller may contact the provider. Everyone else sees the row as it stands.
    if (!claim.claimed) return claim.payment;
    const claimed = claim.payment;
    const deadline = claimed.checkoutDeadlineAt;
    const fingerprint = claimed.intentFingerprint;
    if (deadline === null || fingerprint === null) {
      throw commerceError("PAYMENT_STATE_INVALID", "Claimed payment intent is incomplete");
    }

    let invoice: PaymentInvoice;
    try {
      invoice = await this.provider.createInvoice({
        amount: claimed.expectedUsdAmount,
        currency: this.policy.sourceCurrency,
        orderId: claimed.publicPaymentId,
        publicCheckoutId: claimed.publicCheckoutId,
        publicPaymentId: claimed.publicPaymentId,
        orderName: request.orderName,
        ...(request.description === undefined ? {} : { description: request.description }),
        checkoutDeadline: deadline,
        payCurrencies: codes,
        intentFingerprint: fingerprint,
      });
    } catch (error: unknown) {
      const definite = error instanceof PaymentProviderError && !error.ambiguousCreate;
      if (definite) {
        await this.persistence.markCreateFailed(claimed.id, error.code, this.clock.now());
        throw error;
      }
      // Ambiguous (timeout, lost response, invalid success body) or an unclassified failure after
      // the request may have left: fail closed, never recreate, never auto-adopt an invoice.
      await this.persistence.markCreateUnknown(
        claimed.id,
        error instanceof PaymentProviderError ? error.code : "PAYMENT_PROVIDER_FAILURE",
        this.clock.now(),
      );
      return this.persistence.getPaymentByPublicId(claimed.publicPaymentId);
    }

    const mismatch = invoiceBindingMismatch(claimed, invoice);
    if (mismatch !== null || invoice.providerInvoiceId !== invoice.id) {
      // The invoice exists at the provider but does not bind to this intent: an operator decides.
      await this.persistence.markCreateUnknown(
        claimed.id,
        "PAYMENT_PROVIDER_BINDING_MISMATCH",
        this.clock.now(),
      );
      return this.persistence.getPaymentByPublicId(claimed.publicPaymentId);
    }
    const boundAt = this.clock.now();
    // Validity is the local deadline written before the call (never a quote or provider estimate),
    // and the issue time can never be later than the bind time.
    const bound: PaymentInvoice = Object.freeze({
      ...invoice,
      expiresAt: deadline,
      createdAt:
        invoice.createdAt !== null && invoice.createdAt.getTime() <= boundAt.getTime()
          ? invoice.createdAt
          : boundAt,
    });
    return this.persistence.bindPaymentInvoice({
      paymentId: claimed.id,
      invoice: bound,
      boundAt,
      nextReconciliationAt: new Date(boundAt.getTime() + this.policy.pendingPollSeconds * 1_000),
    });
  }
}
