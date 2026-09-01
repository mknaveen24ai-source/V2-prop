import { randomUUID } from "node:crypto";
import {
  approvePayout,
  assertNonScalingPayoutEligible,
  cancelPayout,
  confirmPayoutDestination,
  markPayoutPaid,
  markPayoutProcessing,
  rejectPayout,
  startPayoutReview,
  type NonScalingPayoutFacts,
  type PayoutDecision,
  type PayoutDestinationInput,
  type PayoutStatus,
} from "../domain/index.js";

export interface PayoutSnapshot {
  readonly id: string;
  readonly fundedAccountId: string;
  readonly status: PayoutStatus;
  readonly requestedAmount: string;
  readonly eligibleAmount: string;
  readonly destination: Readonly<{ asset: string; network: string; walletNormalized: string }>;
}

export interface PayoutApplicationPort {
  createNonScaling(input: {
    readonly fundedAccountId: string;
    readonly eligibility: ReturnType<typeof assertNonScalingPayoutEligible>;
    readonly destination: ReturnType<typeof confirmPayoutDestination>;
  }): Promise<PayoutSnapshot>;
  load(payoutId: string): Promise<PayoutSnapshot | null>;
  applyTransition(input: {
    readonly payoutId: string;
    readonly expectedStatus: PayoutStatus;
    readonly resultingStatus: PayoutStatus;
    readonly decision?: PayoutDecision;
  }): Promise<void>;
  recordDecisionAtomically(input: {
    readonly reviewId: string;
    readonly payoutId: string;
    readonly expectedStatus: PayoutStatus;
    readonly resultingStatus: PayoutStatus;
    readonly adminId: string;
    readonly decision: PayoutDecision;
    readonly originalRequestedAmount: string;
    readonly eligibleAmountSnapshot: string;
    readonly internalReason: string;
    readonly customerSafeReason: string | null;
    readonly decidedAt: Date;
    readonly effects: PayoutDecision["effects"];
  }): Promise<void>;
}

export class RequestNonScalingPayoutUseCase {
  constructor(private readonly port: PayoutApplicationPort) {}

  execute(input: {
    readonly fundedAccountId: string;
    readonly facts: NonScalingPayoutFacts;
    readonly destination: PayoutDestinationInput;
  }): Promise<PayoutSnapshot> {
    return this.port.createNonScaling({
      fundedAccountId: input.fundedAccountId,
      eligibility: assertNonScalingPayoutEligible(input.facts),
      destination: confirmPayoutDestination(input.destination),
    });
  }
}

async function requiredPayout(
  port: PayoutApplicationPort,
  payoutId: string,
): Promise<PayoutSnapshot> {
  const payout = await port.load(payoutId);
  if (payout === null) throw new Error("PAYOUT_NOT_FOUND");
  return payout;
}

export class ReviewPayoutUseCase {
  constructor(private readonly port: PayoutApplicationPort) {}

  async start(payoutId: string): Promise<void> {
    const payout = await requiredPayout(this.port, payoutId);
    await this.port.applyTransition({
      payoutId,
      expectedStatus: payout.status,
      resultingStatus: startPayoutReview(payout.status),
    });
  }

  async decide(
    payoutId: string,
    action:
      | Readonly<{
          kind: "APPROVE";
          amount: string;
          adminId: string;
          internalReason: string;
          customerSafeReason: string | null;
        }>
      | Readonly<{
          kind: "REJECT";
          treatment: "KEEP" | "FORFEIT";
          adminId: string;
          internalReason: string;
          customerSafeReason: string;
        }>
      | Readonly<{
          kind: "CANCEL";
          adminId: string;
          internalReason: string;
          customerSafeReason: string;
        }>,
  ): Promise<PayoutDecision> {
    const adminId = action.adminId.trim();
    const internalReason = action.internalReason.trim();
    if (adminId.length === 0) throw new Error("PAYOUT_ADMIN_REQUIRED");
    if (internalReason.length === 0) throw new Error("PAYOUT_INTERNAL_REASON_REQUIRED");
    const payout = await requiredPayout(this.port, payoutId);
    let decision: PayoutDecision;
    switch (action.kind) {
      case "APPROVE":
        decision = approvePayout(payout.status, payout.requestedAmount, action.amount);
        break;
      case "REJECT":
        decision = rejectPayout(payout.status, payout.requestedAmount, action.treatment);
        break;
      case "CANCEL":
        decision = cancelPayout(payout.status);
        break;
      default:
        throw new Error("PAYOUT_DECISION_INVALID");
    }
    const customerSafeReason = action.customerSafeReason?.trim() ?? null;
    if (
      (decision.decision === "APPROVE_REDUCED" ||
        decision.decision.startsWith("REJECT_") ||
        decision.decision === "CANCEL") &&
      (customerSafeReason === null || customerSafeReason.length === 0)
    ) {
      throw new Error("PAYOUT_CUSTOMER_SAFE_REASON_REQUIRED");
    }
    await this.port.recordDecisionAtomically({
      reviewId: randomUUID(),
      payoutId,
      expectedStatus: payout.status,
      resultingStatus: decision.status,
      adminId,
      decision,
      originalRequestedAmount: payout.requestedAmount,
      eligibleAmountSnapshot: payout.eligibleAmount,
      internalReason,
      customerSafeReason,
      decidedAt: new Date(),
      effects: decision.effects,
    });
    return decision;
  }

  async markProcessing(payoutId: string): Promise<void> {
    const payout = await requiredPayout(this.port, payoutId);
    await this.port.applyTransition({
      payoutId,
      expectedStatus: payout.status,
      resultingStatus: markPayoutProcessing(payout.status),
    });
  }

  async markPaid(payoutId: string, providerAccepted: boolean): Promise<void> {
    const payout = await requiredPayout(this.port, payoutId);
    await this.port.applyTransition({
      payoutId,
      expectedStatus: payout.status,
      resultingStatus: markPayoutPaid(payout.status, providerAccepted),
    });
  }
}
