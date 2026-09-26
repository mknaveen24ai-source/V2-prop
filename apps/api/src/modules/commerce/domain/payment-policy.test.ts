import type { PaymentInvoice } from "@propfirm/providers";
import { describe, expect, it } from "vitest";
import {
  invoiceBindingMismatch,
  nextPaymentStatus,
  plisioSettlementDecision,
} from "./payment-policy.js";

function invoice(overrides: Partial<PaymentInvoice> = {}): PaymentInvoice {
  return Object.freeze({
    id: "txn-1",
    orderId: "payment-1",
    amount: "25.00000000",
    currency: "USD",
    status: "new",
    checkoutLink: "https://plisio.net/invoice/txn-1",
    expiresAt: null,
    createdAt: null,
    cryptoAmount: "0.001",
    cryptoCurrency: "BTC",
    receivedAmount: "0",
    confirmations: 0,
    parentId: null,
    childIds: [],
    switchId: null,
    ...overrides,
  });
}

describe("Plisio payment policy", () => {
  it.each([
    ["new", "AWAITING_PAYMENT"],
    ["pending", "DETECTED"],
    ["pending internal", "CONFIRMING"],
    ["completed", "CONFIRMED"],
    ["expired", "EXPIRED"],
    ["cancelled", "EXPIRED"],
    ["error", "FAILED"],
  ] as const)("maps %s to %s", (providerStatus, targetStatus) => {
    expect(
      plisioSettlementDecision(invoice({ status: providerStatus }), "AWAITING_PAYMENT"),
    ).toMatchObject({
      targetStatus,
    });
  });

  it("routes mismatch, duplicate and late funds to review rather than confirming", () => {
    expect(plisioSettlementDecision(invoice({ status: "mismatch" }), "CONFIRMING")).toMatchObject({
      targetStatus: "MISMATCH_REVIEW",
      mismatchReason: "AMOUNT_MISMATCH",
    });
    expect(
      plisioSettlementDecision(invoice({ status: "cancelled duplicate" }), "AWAITING_PAYMENT"),
    ).toMatchObject({ targetStatus: "CONFIRMING", mismatchReason: null });
    expect(
      plisioSettlementDecision(
        invoice({ status: "completed", receivedAmount: "0.001" }),
        "EXPIRED",
      ),
    ).toMatchObject({
      targetStatus: "MISMATCH_REVIEW",
      mismatchReason: "LATE_PAYMENT",
      authoritativeLateSettlement: true,
    });
  });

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
