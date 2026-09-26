/** Opaque capability for composing paid-order fulfillment inside payment settlement. */
export interface PaymentSettlementTransaction {
  readonly kind: "PAYMENT_SETTLEMENT_TRANSACTION";
}
