import { describe, expect, it } from "vitest";
import {
  invoiceBindingMismatch,
  nextPaymentStatus,
  nextPaymentStatusWithEvidence,
  paymentMethodEvidence,
  providerPaymentMethodFor,
  settlementEvidenceMismatch,
  settlementAuthority,
  targetStatusForBtcPayEvent,
  type PaymentNetworkPolicy,
} from "./payment-policy.js";

const policy: PaymentNetworkPolicy = {
  expectedStoreId: "store-1",
  enabledNetworks: ["BTC:BITCOIN_MAINNET", "USDT:TRON_TRC20", "USDT:POLYGON_POS"],
  paymentMethodIds: {
    "BTC:BITCOIN_MAINNET": "BTC-CHAIN",
    "USDT:TRON_TRC20": "USDT-TRON",
    "USDT:POLYGON_POS": "USDT-Polygon",
    "USDT:BSC_BEP20": null,
  },
};

const invoice = {
  id: "invoice-1",
  storeId: "store-1",
  orderId: "payment-1",
  amount: "16.00000000",
  currency: "USD",
  status: "Settled",
  additionalStatus: null,
  checkoutLink: "https://pay.example.test/i/invoice-1",
  expiresAt: null,
  manuallyMarked: false,
};

describe("Day 36 payment state policy", () => {
  it.each([
    ["InvoiceCreated", "AWAITING_PAYMENT"],
    ["InvoiceReceivedPayment", "DETECTED"],
    ["InvoiceProcessing", "CONFIRMING"],
    ["InvoicePaymentSettled", "CONFIRMING"],
    ["InvoiceSettled", "CONFIRMED"],
    ["InvoiceExpired", "EXPIRED"],
    ["InvoiceInvalid", "FAILED"],
  ] as const)("maps %s to %s", (event, status) => {
    expect(targetStatusForBtcPayEvent(event)).toBe(status);
  });

  it("fails closed on an unknown provider event", () => {
    expect(() => targetStatusForBtcPayEvent("InvoiceMagic")).toThrow(
      "BTCPay event type is unsupported",
    );
  });

  it.each(["AWAITING_PAYMENT", "DETECTED", "CONFIRMING"])(
    "does not downgrade CONFIRMED to %s",
    (target) => {
      expect(nextPaymentStatus("CONFIRMED", target as "AWAITING_PAYMENT")).toBe("CONFIRMED");
    },
  );

  it("does not undo terminal payment states", () => {
    expect(nextPaymentStatus("EXPIRED", "CONFIRMED")).toBe("EXPIRED");
    expect(nextPaymentStatus("MISMATCH_REVIEW", "CONFIRMED")).toBe("MISMATCH_REVIEW");
    expect(nextPaymentStatus("REFUNDED", "DETECTED")).toBe("REFUNDED");
  });

  it("allows only authoritative EXPIRED to mismatch-review late routing", () => {
    expect(nextPaymentStatusWithEvidence("EXPIRED", "MISMATCH_REVIEW", false)).toBe("EXPIRED");
    expect(nextPaymentStatusWithEvidence("EXPIRED", "MISMATCH_REVIEW", true)).toBe(
      "MISMATCH_REVIEW",
    );
    expect(nextPaymentStatusWithEvidence("FAILED", "MISMATCH_REVIEW", true)).toBe("FAILED");
    expect(nextPaymentStatusWithEvidence("CONFIRMED", "MISMATCH_REVIEW", true)).toBe("CONFIRMED");
  });

  it("advances normal states monotonically", () => {
    expect(nextPaymentStatus("CREATED", "AWAITING_PAYMENT")).toBe("AWAITING_PAYMENT");
    expect(nextPaymentStatus("AWAITING_PAYMENT", "CONFIRMING")).toBe("CONFIRMING");
    expect(nextPaymentStatus("CONFIRMING", "DETECTED")).toBe("CONFIRMING");
  });

  it("exposes only exact configured provider payment-method IDs", () => {
    expect(providerPaymentMethodFor(policy, "BTC", "BITCOIN_MAINNET")).toBe("BTC-CHAIN");
    expect(providerPaymentMethodFor(policy, "USDT", "TRON_TRC20")).toBe("USDT-TRON");
    expect(providerPaymentMethodFor(policy, "USDT", "POLYGON_POS")).toBe("USDT-Polygon");
    expect(() => providerPaymentMethodFor(policy, "USDT", "BSC_BEP20")).toThrow(
      "Payment network is disabled",
    );
  });

  it("detects every local invoice binding mismatch without floating-point conversion", () => {
    const local = {
      publicPaymentId: "payment-1",
      expectedUsdAmount: "16.00000000",
      currency: "USD",
    };
    expect(invoiceBindingMismatch(local, invoice, "store-1")).toBeNull();
    expect(invoiceBindingMismatch(local, { ...invoice, storeId: "other" }, "store-1")).toBe(
      "WRONG_STORE",
    );
    expect(invoiceBindingMismatch(local, { ...invoice, orderId: "other" }, "store-1")).toBe(
      "WRONG_ORDER_ID",
    );
    expect(invoiceBindingMismatch(local, { ...invoice, amount: "16.01" }, "store-1")).toBe(
      "WRONG_USD_AMOUNT",
    );
    expect(invoiceBindingMismatch(local, { ...invoice, currency: "EUR" }, "store-1")).toBe(
      "WRONG_CURRENCY",
    );
  });
});

describe("authoritative settlement policy", () => {
  it("extracts exact recognized payment evidence without JavaScript Number money", () => {
    expect(
      paymentMethodEvidence(
        [{ paymentMethodId: "USDT-TRON", due: "1.25", paid: "14.75" }],
        policy,
        { requireReceivedFunds: true, preferredPaymentMethodId: "BTC-CHAIN" },
      ),
    ).toEqual({
      paymentMethodId: "USDT-TRON",
      asset: "USDT",
      network: "TRON_TRC20",
      expectedAssetQuantity: "16",
      receivedAssetQuantity: "14.75",
    });
  });

  it("blocks absent funds, disabled methods, ambiguous methods and excess precision", () => {
    expect(() =>
      paymentMethodEvidence([{ paymentMethodId: "BTC-CHAIN", due: "0.1", paid: "0" }], policy, {
        requireReceivedFunds: true,
        preferredPaymentMethodId: "BTC-CHAIN",
      }),
    ).toThrow("Authoritative received funds are not proven");
    expect(() =>
      paymentMethodEvidence([{ paymentMethodId: "USDT-BSC", due: "0", paid: "1" }], policy, {
        requireReceivedFunds: true,
        preferredPaymentMethodId: "USDT-BSC",
      }),
    ).toThrow("not uniquely recognized");
    expect(() =>
      paymentMethodEvidence(
        [
          { paymentMethodId: "BTC-CHAIN", due: "0", paid: "1" },
          { paymentMethodId: "USDT-TRON", due: "0", paid: "1" },
        ],
        policy,
        { requireReceivedFunds: true, preferredPaymentMethodId: "BTC-CHAIN" },
      ),
    ).toThrow("span multiple payment methods");
    expect(() =>
      paymentMethodEvidence(
        [{ paymentMethodId: "BTC-CHAIN", due: "0", paid: "0.123456789" }],
        policy,
        { requireReceivedFunds: true, preferredPaymentMethodId: "BTC-CHAIN" },
      ),
    ).toThrow("quantities are invalid");
  });

  it("requires explicit safe webhook settlement evidence", () => {
    expect(settlementEvidenceMismatch({ manuallyMarked: false, overPaid: false })).toBeNull();
    expect(settlementEvidenceMismatch({ manuallyMarked: true, overPaid: false })).toBe(
      "MANUAL_SETTLEMENT",
    );
    expect(settlementEvidenceMismatch({ manuallyMarked: false, overPaid: true })).toBe(
      "OVERPAYMENT",
    );
    expect(settlementEvidenceMismatch({ manuallyMarked: undefined, overPaid: false })).toBe(
      "SETTLEMENT_EVIDENCE_MISSING",
    );
    expect(settlementEvidenceMismatch({ manuallyMarked: false, overPaid: undefined })).toBe(
      "SETTLEMENT_EVIDENCE_MISSING",
    );
  });

  it("confirms only Settled with the exact selected payment method and zero due", () => {
    expect(
      settlementAuthority(
        invoice,
        [{ paymentMethodId: "BTC-CHAIN", due: "0", paid: "0.00020000" }],
        "BTC-CHAIN",
      ),
    ).toEqual({
      targetStatus: "CONFIRMED",
      reason: null,
      expectedAssetQuantity: "0.0002",
      receivedAssetQuantity: "0.00020000",
      paymentMethodId: "BTC-CHAIN",
    });
  });

  it("never confirms a manually marked settlement", () => {
    expect(
      settlementAuthority(
        { ...invoice, manuallyMarked: true },
        [{ paymentMethodId: "BTC-CHAIN", due: "0", paid: "0.1" }],
        "BTC-CHAIN",
      ),
    ).toMatchObject({ targetStatus: "MISMATCH_REVIEW", reason: "MANUAL_SETTLEMENT" });
  });

  it("never confirms PaidOver or another incompatible additional status", () => {
    expect(
      settlementAuthority(
        { ...invoice, additionalStatus: "PaidOver" },
        [{ paymentMethodId: "BTC-CHAIN", due: "0", paid: "0.1" }],
        "BTC-CHAIN",
      ),
    ).toMatchObject({ targetStatus: "MISMATCH_REVIEW", reason: "OVERPAYMENT" });
    expect(
      settlementAuthority(
        { ...invoice, additionalStatus: "PaidPartial" },
        [{ paymentMethodId: "BTC-CHAIN", due: "0", paid: "0.1" }],
        "BTC-CHAIN",
      ),
    ).toMatchObject({
      targetStatus: "MISMATCH_REVIEW",
      reason: "INCOMPATIBLE_ADDITIONAL_STATUS",
    });
  });

  it.each(["New", "Processing", "Processing (paid)"])(
    "does not treat provider status %s as whole-invoice settlement",
    (status) => {
      expect(() =>
        settlementAuthority(
          { ...invoice, status },
          [{ paymentMethodId: "BTC-CHAIN", due: "0", paid: "0.1" }],
          "BTC-CHAIN",
        ),
      ).toThrow("Authoritative BTCPay invoice is not Settled");
    },
  );

  it.each([
    ["0.1", "UNDERPAYMENT"],
    ["-0.1", "OVERPAYMENT"],
  ] as const)("fails closed when due is %s", (due, reason) => {
    expect(
      settlementAuthority(
        invoice,
        [{ paymentMethodId: "USDT-TRON", due, paid: "15" }],
        "USDT-TRON",
      ),
    ).toMatchObject({ targetStatus: "MISMATCH_REVIEW", reason });
  });

  it("fails closed on wrong asset or network payment-method identity", () => {
    expect(
      settlementAuthority(
        invoice,
        [{ paymentMethodId: "USDT-Polygon", due: "0", paid: "16" }],
        "USDT-TRON",
      ),
    ).toMatchObject({ targetStatus: "MISMATCH_REVIEW", reason: "WRONG_PAYMENT_METHOD" });
  });

  it("fails closed when more than one payment method received funds", () => {
    expect(
      settlementAuthority(
        invoice,
        [
          { paymentMethodId: "USDT-TRON", due: "0", paid: "16" },
          { paymentMethodId: "BTC-CHAIN", due: "0", paid: "0.1" },
        ],
        "USDT-TRON",
      ),
    ).toMatchObject({
      targetStatus: "MISMATCH_REVIEW",
      reason: "MULTIPLE_PAYMENT_METHODS_RECEIVED",
    });
  });

  it("requires authoritative payment-method amount evidence", () => {
    expect(() =>
      settlementAuthority(
        invoice,
        [{ paymentMethodId: "BTC-CHAIN", due: null, paid: "0.1" }],
        "BTC-CHAIN",
      ),
    ).toThrow("settlement payment-method evidence is unavailable");
  });
});
