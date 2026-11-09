import type { PaymentSettlementTransaction } from "./payment-settlement-transaction.js";

/**
 * PV-ROLLING-MODEL-002 Phase 9, S7-R1 (no second sales model): from the rolling cutover (owner
 * generation `LIVE`) an evaluation is sold only through rolling billing, so a standalone
 * `CHALLENGE_PURCHASE` payment can no longer grant anything.
 *
 * A confirmation that still arrives for a standalone invoice issued before the cutover is held for
 * review: the money is kept in the unallocated liability, the payment goes to `MANUAL_REVIEW`, and
 * no challenge, entitlement or commission is created. Before `LIVE` the port answers `false` and the
 * pre-cutover behavior is unchanged.
 */
export interface StandalonePurchaseRetirementPort {
  /** True when the confirmed standalone payment was held (the caller must not fulfill it). */
  holdLateStandalone(
    transaction: PaymentSettlementTransaction,
    paymentId: string,
    at: Date,
  ): Promise<boolean>;
}
