import type { PaymentInvoice } from "@propfirm/providers";
import { describe, expect, it } from "vitest";
import { invoiceBindingMismatch, nextPaymentStatus } from "./payment-policy.js";

function invoice(overrides: Partial<PaymentInvoice> = {}): PaymentInvoice {
  return Object.freeze({
    id: "txn-1",
    orderId: "payment-1",
    amount: "25.00000000",
    currency: "USD",
    status: "new",
    checkoutLink: "https://nowpayments.io/payment/?iid=txn-1",
    expiresAt: null,
    createdAt: null,
    cryptoAmount: "0.001",
    cryptoCurrency: "BTC",
    receivedAmount: "0",
    confirmations: 0,
    parentId: null,
    childIds: [],
    switchId: null,
    providerInvoiceId: "txn-1",
    validUntil: null,
    validUntilSource: "LOCAL_CHECKOUT",
    ...overrides,
  });
}

describe("payment policy", () => {
  it("requires exact order/currency/source-amount binding using decimal equality", () => {
    const expected = {
      publicPaymentId: "payment-1",
      expectedUsdAmount: "25.00000000",
      currency: "USD",
    };
    expect(invoiceBindingMismatch(expected, invoice({ amount: "25" }))).toBeNull();
    expect(invoiceBindingMismatch(expected, invoice({ orderId: "payment-2" }))).toBe(
      "WRONG_ORDER_ID",
    );
    expect(invoiceBindingMismatch(expected, invoice({ currency: "EUR" }))).toBe("WRONG_CURRENCY");
    expect(invoiceBindingMismatch(expected, invoice({ amount: "24.99" }))).toBe("WRONG_USD_AMOUNT");
  });

  it("keeps terminal states monotonic and only permits proven late funds into review", () => {
    expect(nextPaymentStatus("CONFIRMED", "FAILED")).toBe("CONFIRMED");
    expect(nextPaymentStatus("EXPIRED", "CONFIRMED")).toBe("EXPIRED");
    expect(nextPaymentStatus("EXPIRED", "MISMATCH_REVIEW", true)).toBe("MISMATCH_REVIEW");
    expect(nextPaymentStatus("CREATE_UNKNOWN", "AWAITING_PAYMENT")).toBe("AWAITING_PAYMENT");
  });
});
