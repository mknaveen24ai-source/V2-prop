import { randomUUID } from "node:crypto";
import type { PaymentProvider, ProviderPaymentEvidence } from "@propfirm/providers";
import { PaymentProviderError } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import {
  normalizeNowPaymentsStatus,
  type InvoiceMembershipProof,
  type NowPaymentsSiblingEvidence,
} from "../domain/nowpayments-policy.js";
import type {
  ClaimedInboxEntry,
  InboxDisposition,
  PaymentIntentRecord,
  PaymentPersistencePort,
} from "./payment-ports.js";
import type { PaymentSettlementService } from "./payment-settlement.js";

export interface PaymentInboxConfig {
  readonly batchSize: number;
  readonly claimTtlSeconds: number;
  readonly maximumConsecutiveFailures: number;
  readonly baseBackoffSeconds: number;
}

export interface PaymentInboxCounts {
  readonly claimed: number;
  readonly completed: number;
  readonly unbound: number;
  readonly failed: number;
  readonly escalated: number;
  readonly lost: number;
}

const ORDER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Authenticated events with no local intent are rechecked hourly for a week, then held visible. */
const UNBOUND_RECHECK_SECONDS = 3_600;
const UNBOUND_GIVE_UP_SECONDS = 7 * 24 * 3_600;

/** Deterministic refusals: retrying cannot change them, so they go straight to review. */
const DETERMINISTIC_CODES: ReadonlySet<string> = new Set([
  "PAYMENT_PROVIDER_BINDING_MISMATCH",
  "PAYMENT_PROVIDER_PRECISION_UNSUPPORTED",
  "PAYMENT_PROVIDER_INVALID",
  "PAYMENT_EVIDENCE_IDENTITY_MISMATCH",
]);
const CLAIM_LOST_CODES: ReadonlySet<string> = new Set([
  "PAYMENT_INBOX_CLAIM_LOST",
  "PAYMENT_RECONCILIATION_CLAIM_LOST",
]);

function errorCode(error: unknown): string {
  if (error instanceof PaymentProviderError) return error.code;
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^[A-Z][A-Z0-9_]*$/.test(code)) return code;
  }
  return "PAYMENT_INBOX_PROCESSING_FAILED";
}

/**
 * Discovery for rule 2 and 5: the JWT-backed invoice listing, called only when it can change the
 * decision (the invoice id is missing from the status endpoint, or the payment is finished).
 * Listing errors propagate: a transient outage is a counted failure, never a silent "unproven".
 */
export async function discoverInvoicePayments(
  provider: PaymentProvider,
  payment: PaymentIntentRecord,
  evidence: ProviderPaymentEvidence,
): Promise<{
  readonly siblings: readonly NowPaymentsSiblingEvidence[];
  readonly membership: InvoiceMembershipProof;
}> {
  const bound = payment.providerReference;
  const status = normalizeNowPaymentsStatus(evidence.status);
  const useful =
    evidence.providerInvoiceId === null || status === "finished" || status === "partially paid";
  if (bound === null || !provider.capabilities.listPaymentsByInvoice || !useful) {
    return { siblings: [], membership: "UNAVAILABLE" };
  }
  const listed = await provider.listPaymentsByInvoice(bound);
  const member = listed.some((row) => row.providerPaymentId === evidence.providerPaymentId);
  return {
    membership: member ? "MEMBER" : "NOT_MEMBER",
    siblings: listed
      .filter((row) => row.providerPaymentId !== evidence.providerPaymentId)
      .map((row) => ({
        providerPaymentId: row.providerPaymentId,
        status: row.status,
        actuallyPaid: row.actuallyPaid,
      })),
  };
}

export function backoffSeconds(base: number, consecutiveFailures: number): number {
  return Math.min(3_600, base * 2 ** Math.min(consecutiveFailures, 6));
}

/**
 * Processes durable inbox rows (design section 9): claim with generation fencing, authenticated
 * retrieval OUTSIDE any transaction, binding by the UUID `order_id`, then one locked settlement
 * transaction that also completes the inbox row under the same fence. A processor that lost its
 * claim changes nothing.
 */
export class ProcessPaymentInboxUseCase {
  constructor(
    private readonly persistence: PaymentPersistencePort,
    private readonly provider: PaymentProvider,
    private readonly settlement: PaymentSettlementService,
    private readonly clock: Clock,
    private readonly config: PaymentInboxConfig,
  ) {}

  async executeBatch(): Promise<PaymentInboxCounts> {
    const now = this.clock.now();
    const claimId = randomUUID();
    const provider = this.provider.id;
    const entries = await this.persistence.claimInboxBatch({
      provider,
      claimId,
      now,
      claimExpiredBefore: new Date(now.getTime() - this.config.claimTtlSeconds * 1_000),
      batchSize: this.config.batchSize,
    });
    let completed = 0;
    let unbound = 0;
    let failed = 0;
    let escalated = 0;
    let lost = 0;
    for (const entry of entries) {
      try {
        const outcome = await this.processEntry(entry);
        if (outcome === "COMPLETED") completed += 1;
        else if (outcome === "UNBOUND") unbound += 1;
        else lost += 1;
      } catch (error: unknown) {
        const code = errorCode(error);
        if (CLAIM_LOST_CODES.has(code)) {
          lost += 1;
          continue;
        }
        failed += 1;
        const escalate =
          DETERMINISTIC_CODES.has(code) ||
          entry.consecutiveFailures + 1 >= this.config.maximumConsecutiveFailures;
        if (escalate) escalated += 1;
        const at = this.clock.now();
        const disposition: InboxDisposition = {
          kind: "FAILED",
          errorCode: code,
          escalate,
          retryAt: new Date(
            at.getTime() +
              backoffSeconds(this.config.baseBackoffSeconds, entry.consecutiveFailures + 1) * 1_000,
          ),
        };
        await this.persistence.settleInboxEntry(entry, disposition, at);
      }
    }
    return Object.freeze({ claimed: entries.length, completed, unbound, failed, escalated, lost });
  }

  private async processEntry(entry: ClaimedInboxEntry): Promise<"COMPLETED" | "UNBOUND" | "LOST"> {
    const evidence = await this.provider.getPaymentEvidence(entry.providerPaymentId);
    const retrievedAt = this.clock.now();
    if (evidence.providerPaymentId !== entry.providerPaymentId) {
      throw new PaymentProviderError(
        "PAYMENT_PROVIDER_BAD_RESPONSE",
        "Retrieved payment identity differs from the notification",
        false,
      );
    }
    // Binding is by the UUID order_id of the AUTHENTICATED evidence, never by IPN content.
    const orderId = evidence.orderId;
    const payment = ORDER_ID.test(orderId)
      ? await this.persistence.findPaymentForOrder(orderId)
      : null;
    if (payment === null || payment.provider !== entry.provider) {
      const give =
        retrievedAt.getTime() - entry.receivedAt.getTime() >= UNBOUND_GIVE_UP_SECONDS * 1_000;
      const settled = await this.persistence.settleInboxEntry(
        entry,
        {
          kind: "UNBOUND",
          reason: ORDER_ID.test(orderId) ? "PAYMENT_NOT_FOUND" : "ORDER_ID_NOT_A_UUID",
          dueAt: new Date(retrievedAt.getTime() + UNBOUND_RECHECK_SECONDS * 1_000),
          give,
        },
        retrievedAt,
      );
      return settled ? "UNBOUND" : "LOST";
    }
    const discovery = await discoverInvoicePayments(this.provider, payment, evidence);
    await this.settlement.applyEvidence({
      payment,
      evidence,
      trigger: "INBOX",
      listedSiblings: discovery.siblings,
      invoiceMembership: discovery.membership,
      retrievedAt,
      inbox: { id: entry.id, claimId: entry.claimId, claimGeneration: entry.claimGeneration },
    });
    return "COMPLETED";
  }
}
