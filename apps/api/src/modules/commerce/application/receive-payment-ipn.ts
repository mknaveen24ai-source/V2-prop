import { createHash } from "node:crypto";
import type { JsonObject } from "@propfirm/contracts/api";
import type { PaymentCallbackEvent, PaymentProvider } from "@propfirm/providers";
import { NowPaymentsIpnUnusableError, PaymentProviderError } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import { commerceError } from "../domain/commerce-domain.js";
import type { PaymentPersistencePort } from "./payment-ports.js";

export interface ReceivedPaymentIpn {
  readonly id: string;
  /** False for a replay (identical bytes or a reserialized duplicate): still a normal 200. */
  readonly inserted: boolean;
}

/** An authenticated IPN that cannot be stored (no usable identity): refused with 400, never queued. */
export class PaymentIpnRejectedError extends Error {
  readonly code = "PAYMENT_CALLBACK_REJECTED";
  constructor(detail: string) {
    super(detail);
    this.name = "PaymentIpnRejectedError";
  }
}

/** An IPN whose signature did not verify: 401 and a security event, no other row. */
export class PaymentIpnSignatureError extends Error {
  readonly code = "PAYMENT_CALLBACK_SIGNATURE_INVALID";
  constructor() {
    super("Payment callback signature is invalid");
    this.name = "PaymentIpnSignatureError";
  }
}

function claimsEvidence(event: PaymentCallbackEvent): JsonObject {
  const claims = event.claims;
  if (claims === null) throw new PaymentIpnRejectedError("callback carries no claims");
  return {
    providerPaymentId: claims.providerPaymentId,
    providerInvoiceId: claims.providerInvoiceId,
    parentPaymentId: claims.parentPaymentId,
    orderId: claims.orderId,
    status: claims.status,
    priceAmount: claims.priceAmount,
    priceCurrency: claims.priceCurrency,
    payCurrency: claims.payCurrency,
    payAmount: claims.payAmount,
    actuallyPaid: claims.actuallyPaid,
    outcomeAmount: claims.outcomeAmount,
    outcomeCurrency: claims.outcomeCurrency,
    network: claims.network,
    updatedAt: claims.updatedAt === null ? null : claims.updatedAt.toISOString(),
  };
}

/**
 * IPN ingestion (design section 9): verify, then one INSERT ... ON CONFLICT DO NOTHING into the
 * durable inbox, then acknowledge. Nothing else runs inline: the IPN is a trigger, never evidence,
 * and settlement re-proves everything through authenticated retrieval. A database failure
 * propagates (the controller answers 503 so the provider retries).
 */
export class ReceivePaymentIpnUseCase {
  constructor(
    private readonly persistence: PaymentPersistencePort,
    private readonly provider: PaymentProvider,
    private readonly clock: Clock,
    private readonly maximumBodyBytes: number,
  ) {}

  async execute(input: {
    readonly rawBody: Buffer;
    readonly signatureHeader: string | readonly string[] | undefined;
    /** Rate-limit style fingerprint of the caller (IP and user agent), never the raw values. */
    readonly sourceFingerprint: string;
  }): Promise<ReceivedPaymentIpn> {
    if (input.rawBody.length > this.maximumBodyBytes) {
      throw commerceError("PAYMENT_CALLBACK_TOO_LARGE", "Payment callback body is too large");
    }
    let event: PaymentCallbackEvent;
    try {
      event = this.provider.verifyCallback(input.rawBody, input.signatureHeader);
    } catch (error: unknown) {
      if (error instanceof PaymentProviderError && error.code === "PAYMENT_CALLBACK_INVALID") {
        try {
          await this.persistence.recordInvalidSignature({
            fingerprint: input.sourceFingerprint,
            bodyBytes: input.rawBody.length,
            receivedAt: this.clock.now(),
          });
        } catch {
          // The refusal does not depend on the audit row being written.
        }
        throw new PaymentIpnSignatureError();
      }
      if (error instanceof NowPaymentsIpnUnusableError) {
        return this.receiveUnusable(error, input.rawBody.length);
      }
      if (error instanceof PaymentProviderError) {
        throw new PaymentIpnRejectedError(error.code);
      }
      throw error;
    }
    const provider = this.provider.id;
    if (provider !== "NOWPAYMENTS" && provider !== "MOCK") {
      throw new PaymentIpnRejectedError("provider cannot receive callbacks");
    }
    if (event.financialIdentity === null || !/^[0-9a-f]{64}$/.test(event.fingerprint)) {
      throw new PaymentIpnRejectedError("callback has no financial identity");
    }
    if (provider === "NOWPAYMENTS" && event.signatureProfile === null) {
      throw new PaymentIpnRejectedError("callback has no matched signature profile");
    }
    return this.persistence.insertInboxRow({
      provider,
      rawBodySha256: createHash("sha256").update(input.rawBody).digest("hex"),
      financialIdentity: event.financialIdentity,
      signatureProfile: provider === "NOWPAYMENTS" ? event.signatureProfile : null,
      providerPaymentId: event.transactionId,
      providerOrderId: event.orderId,
      providerStatus: event.status,
      evidence: claimsEvidence(event),
      bodyBytes: input.rawBody.length,
      receivedAt: this.clock.now(),
    });
  }

  /**
   * NP-FIX M1: the HMAC matched but the claims are unusable (schema or precision). The sender is
   * authentic, so this is never answered as a signature failure and never silently dropped: when a
   * payment id is readable, a minimal trigger row (no claims, no raw body) is stored so the inbox
   * processor retrieves authenticated evidence (a failure there ends in FAILED_REVIEW), and a
   * distinct ops event records the payment id only. Without a readable id nothing can be looked
   * up, so the event is recorded and the request is refused 400 (the provider's own retries stop).
   */
  private async receiveUnusable(
    error: NowPaymentsIpnUnusableError,
    bodyBytes: number,
  ): Promise<ReceivedPaymentIpn> {
    const receivedAt = this.clock.now();
    const trigger = error.trigger;
    try {
      await this.persistence.recordUnparseableIpn({
        providerPaymentId: trigger?.providerPaymentId ?? null,
        reason: error.reason,
        bodyBytes,
        receivedAt,
      });
    } catch {
      // The durable trigger below (or the refusal) does not depend on the ops event.
    }
    const provider = this.provider.id;
    if (trigger === null || (provider !== "NOWPAYMENTS" && provider !== "MOCK")) {
      throw new PaymentIpnRejectedError("callback claims are unusable and carry no payment id");
    }
    return this.persistence.insertInboxRow({
      provider,
      rawBodySha256: trigger.fingerprint,
      financialIdentity: createHash("sha256")
        .update(`unusable-claims:${trigger.fingerprint}`)
        .digest("hex"),
      signatureProfile: provider === "NOWPAYMENTS" ? trigger.signatureProfile : null,
      providerPaymentId: trigger.providerPaymentId,
      providerOrderId: null,
      providerStatus: null,
      evidence: { unusableClaims: true, reason: error.reason },
      bodyBytes,
      receivedAt,
    });
  }
}
