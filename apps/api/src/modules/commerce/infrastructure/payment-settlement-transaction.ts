import type { DatabaseTransaction } from "@propfirm/database";
import type { PaymentSettlementTransaction } from "../application/payment-settlement-transaction.js";

const transactions = new WeakMap<PaymentSettlementTransaction, DatabaseTransaction>();

export function paymentSettlementTransactionForDatabaseTransaction(
  transaction: DatabaseTransaction,
): PaymentSettlementTransaction {
  const capability: PaymentSettlementTransaction = Object.freeze({
    kind: "PAYMENT_SETTLEMENT_TRANSACTION",
  });
  transactions.set(capability, transaction);
  return capability;
}

export function databaseTransactionForPaymentSettlement(
  capability: PaymentSettlementTransaction,
): DatabaseTransaction {
  const transaction = transactions.get(capability);
  if (transaction === undefined) {
    throw new Error("PAYMENT_SETTLEMENT_TRANSACTION_INVALID");
  }
  return transaction;
}
