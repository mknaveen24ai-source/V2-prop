import { describe, expect, it } from "vitest";
import {
  nowPaymentsSettlementDecision,
  type NowPaymentsPolicyEvidence,
  type NowPaymentsPolicyInput,
  type NowPaymentsPolicyPayment,
} from "./nowpayments-policy.js";

const PAYMENT_ID = "11111111-1111-4111-8111-111111111111";
const INVOICE = "4522625843";

function input(
  evidence: Partial<NowPaymentsPolicyEvidence> = {},
  overrides: Partial<Omit<NowPaymentsPolicyInput, "evidence" | "payment">> & {
    payment?: Partial<NowPaymentsPolicyPayment>;
  } = {},
): NowPaymentsPolicyInput {
  return {
    payment: {
      publicPaymentId: PAYMENT_ID,
      expectedUsdAmount: "25.00000000",
      currency: "USD",
      boundInvoiceId: INVOICE,
      currentStatus: "AWAITING_PAYMENT",
      hasBillingObligation: true,
      ...overrides.payment,
    },
    evidence: {
      providerPaymentId: "5745459419",
      providerInvoiceId: INVOICE,
      parentPaymentId: null,
      originType: null,
      orderId: PAYMENT_ID,
      status: "finished",
      priceAmount: "25",
      priceCurrency: "usd",
      payCurrency: "btc",
      network: "btc",
      payAmount: "0.000350000000000000",
      actuallyPaid: "0.000350000000000000",
      actuallyPaidAtFiat: null,
      requiredCryptoAmountFirstSeen: "0.000350000000000000",
      ...evidence,
    },
    allowlist: overrides.allowlist ?? [
      { code: "btc", asset: "BTC", network: "BITCOIN_MAINNET" },
      { code: "usdttrc20", asset: "USDT", network: "TRON_TRC20" },
    ],
    siblings: overrides.siblings ?? [],
    invoiceMembership: overrides.invoiceMembership ?? "UNAVAILABLE",
  };
}

describe("nowPaymentsSettlementDecision", () => {
  it("confirms a finished, fully proven, bound payment (rule 7)", () => {
    expect(nowPaymentsSettlementDecision(input())).toMatchObject({
      kind: "CONFIRMED",
      targetStatus: "CONFIRMED",
      reason: null,
      rule: 7,
    });
  });

  it("accepts an overpayment and a USDT TRC20 coin with a normalized network", () => {
    expect(
      nowPaymentsSettlementDecision(
        input({
          payCurrency: "usdttrc20",
          network: "TRX",
          payAmount: "25.1",
          requiredCryptoAmountFirstSeen: "25.1",
          actuallyPaid: "25.2",
        }),
      ),
    ).toMatchObject({ kind: "CONFIRMED" });
  });

  describe("ordered rules and reason codes", () => {
    it.each([
      ["rule 1 order id belongs to another intent", { orderId: "other" }, 1, "WRONG_ORDER_ID"],
      ["rule 2 other invoice id", { providerInvoiceId: "999" }, 2, "WRONG_INVOICE"],
      ["rule 3 currency", { priceCurrency: "eur" }, 3, "WRONG_CURRENCY"],
      ["rule 3 USD price differs", { priceAmount: "24.99999999" }, 3, "WRONG_USD_AMOUNT"],
      ["rule 3 USD price is garbage", { priceAmount: "1e2" }, 3, "INVALID_AMOUNT"],
      [
        "rule 4 coin not on the allowlist",
        { payCurrency: "eth", network: null },
        4,
        "ASSET_NOT_APPROVED",
      ],
      ["rule 4 generic usdt is not accepted", { payCurrency: "usdt" }, 4, "ASSET_NOT_APPROVED"],
      ["rule 4 wrong network for the coin", { network: "eth" }, 4, "ASSET_NOT_APPROVED"],
      ["rule 5 repeated deposit", { originType: "REPEATED" }, 5, "MULTI_PAYMENT"],
      ["rule 5 child payment", { parentPaymentId: "1" }, 5, "MULTI_PAYMENT"],
      ["rule 6 partially paid", { status: "partially_paid" }, 6, "UNDERPAID"],
      ["rule 6 refunded", { status: "refunded" }, 6, "PROVIDER_REFUNDED"],
      ["rule 6 unknown status", { status: "overpaid" }, 6, "STATUS_UNKNOWN"],
      ["rule 6 failed with funds", { status: "failed" }, 6, "RECEIVED_BUT_NOT_SETTLEABLE"],
      ["rule 6 expired with funds", { status: "expired" }, 6, "RECEIVED_BUT_NOT_SETTLEABLE"],
    ] as const)("%s", (_name, evidence, rule, reason) => {
      expect(nowPaymentsSettlementDecision(input(evidence))).toMatchObject({
        kind: "REVIEW",
        targetStatus: "MISMATCH_REVIEW",
        reason,
        rule,
      });
    });

    it("applies the first matching rule when several fail", () => {
      const decision = nowPaymentsSettlementDecision(
        input({ orderId: "x", priceAmount: "1", payCurrency: "eth", status: "refunded" }),
      );
      expect(decision).toMatchObject({ reason: "WRONG_ORDER_ID", rule: 1 });
    });
  });

  describe("rule 2 invoice binding", () => {
    it("holds when no invoice is bound locally", () => {
      expect(
        nowPaymentsSettlementDecision(input({}, { payment: { boundInvoiceId: null } })),
      ).toMatchObject({ reason: "INVOICE_BINDING_UNPROVEN", rule: 2 });
    });

    it("needs list membership when the status endpoint omits the invoice id", () => {
      expect(nowPaymentsSettlementDecision(input({ providerInvoiceId: null }))).toMatchObject({
        reason: "INVOICE_BINDING_UNPROVEN",
      });
      expect(
        nowPaymentsSettlementDecision(
          input({ providerInvoiceId: null }, { invoiceMembership: "NOT_MEMBER" }),
        ),
      ).toMatchObject({ reason: "INVOICE_BINDING_UNPROVEN" });
      expect(
        nowPaymentsSettlementDecision(
          input({ providerInvoiceId: null }, { invoiceMembership: "MEMBER" }),
        ),
      ).toMatchObject({ kind: "CONFIRMED" });
    });
  });

  describe("NP-FIX M3 zero-fund observations never enter sticky review", () => {
    it("keeps a first waiting payment pending when the invoice cannot yet be proven", () => {
      expect(
        nowPaymentsSettlementDecision(
          input({ status: "waiting", actuallyPaid: "0", providerInvoiceId: null }),
        ),
      ).toMatchObject({
        kind: "PENDING",
        targetStatus: "AWAITING_PAYMENT",
        reason: "INVOICE_BINDING_UNPROVEN",
        rule: 2,
        authoritativeLateSettlement: false,
      });
    });

    it.each([
      ["rule 1", { orderId: "other" }, 1],
      ["rule 2", { providerInvoiceId: "999" }, 2],
      ["rule 3", { priceAmount: "24" }, 3],
      ["rule 4", { network: "eth" }, 4],
      ["rule 5", { parentPaymentId: "1" }, 5],
    ] as const)("stays pending on a %s hit without funds", (_name, evidence, rule) => {
      for (const status of ["waiting", "confirming", "confirmed", "sending"]) {
        expect(
          nowPaymentsSettlementDecision(input({ ...evidence, status, actuallyPaid: "0" })),
        ).toMatchObject({ kind: "PENDING", rule });
      }
    });

    it("still reviews when funds exist, or when the status is final, partial, refunded or unknown", () => {
      expect(
        nowPaymentsSettlementDecision(
          input({ providerInvoiceId: null, status: "confirming", actuallyPaid: "0.1" }),
        ),
      ).toMatchObject({ kind: "REVIEW", reason: "INVOICE_BINDING_UNPROVEN" });
      for (const status of ["finished", "partially_paid", "refunded", "overpaid", "failed"]) {
        expect(
          nowPaymentsSettlementDecision(input({ orderId: "other", status, actuallyPaid: "0" })),
        ).toMatchObject({ kind: "REVIEW", reason: "WRONG_ORDER_ID" });
      }
    });

    it("an unbound intent (CREATED or CREATE_UNKNOWN) still goes to operator review", () => {
      expect(
        nowPaymentsSettlementDecision(
          input({ status: "waiting", actuallyPaid: "0" }, { payment: { boundInvoiceId: null } }),
        ),
      ).toMatchObject({ kind: "REVIEW", reason: "INVOICE_BINDING_UNPROVEN" });
    });
  });

  describe("rule 5 siblings", () => {
    it("holds when another payment carries funds or may still collect them", () => {
      for (const sibling of [
        { providerPaymentId: "2", status: "finished", actuallyPaid: "0.1" },
        { providerPaymentId: "2", status: "waiting", actuallyPaid: "0" },
        { providerPaymentId: "2", status: "expired", actuallyPaid: "0.0000001" },
        { providerPaymentId: "2", status: "expired", actuallyPaid: "bad" },
      ]) {
        expect(nowPaymentsSettlementDecision(input({}, { siblings: [sibling] }))).toMatchObject({
          reason: "MULTI_PAYMENT",
          rule: 5,
        });
      }
    });

    it("ignores itself and an unfunded terminal sibling", () => {
      expect(
        nowPaymentsSettlementDecision(
          input(
            {},
            {
              siblings: [
                { providerPaymentId: "5745459419", status: "finished", actuallyPaid: "1" },
                { providerPaymentId: "2", status: "expired", actuallyPaid: "0" },
                { providerPaymentId: "3", status: "failed", actuallyPaid: null },
              ],
            },
          ),
        ),
      ).toMatchObject({ kind: "CONFIRMED" });
    });
  });

  describe("rule 6 status map", () => {
    it.each([
      ["waiting", "AWAITING_PAYMENT"],
      ["confirming", "DETECTED"],
      ["confirmed", "CONFIRMING"],
      ["sending", "CONFIRMING"],
      ["WAITING", "AWAITING_PAYMENT"],
    ] as const)("maps %s to pending %s", (status, targetStatus) => {
      expect(nowPaymentsSettlementDecision(input({ status, actuallyPaid: "0" }))).toMatchObject({
        kind: "PENDING",
        targetStatus,
        reason: null,
      });
    });

    it.each([
      ["failed", "FAILED"],
      ["expired", "EXPIRED"],
    ] as const)("closes %s without funds", (status, targetStatus) => {
      expect(nowPaymentsSettlementDecision(input({ status, actuallyPaid: "0" }))).toMatchObject({
        kind: "CLOSED",
        targetStatus,
        reason: null,
      });
    });

    it("marks funded review as authoritative late settlement and unfunded as not", () => {
      expect(
        nowPaymentsSettlementDecision(input({ status: "partially_paid", actuallyPaid: "0.0001" })),
      ).toMatchObject({ authoritativeLateSettlement: true });
      expect(
        nowPaymentsSettlementDecision(input({ status: "partially_paid", actuallyPaid: "0" })),
      ).toMatchObject({ authoritativeLateSettlement: false });
    });
  });

  describe("rule 7 full-amount proof independent of status (NP-A5)", () => {
    it.each([
      ["underpaid finished", { actuallyPaid: "0.00034999999999999" }],
      ["missing first-seen snapshot", { requiredCryptoAmountFirstSeen: null }],
      ["zero first-seen snapshot", { requiredCryptoAmountFirstSeen: "0" }],
      [
        "paid below the latest quote after a merchant re-estimate",
        { payAmount: "0.00036", requiredCryptoAmountFirstSeen: "0.00035", actuallyPaid: "0.00035" },
      ],
      ["fiat equivalent below the price", { actuallyPaidAtFiat: "24.99" }],
      ["unparsable fiat equivalent", { actuallyPaidAtFiat: "x" }],
      ["unparsable paid quantity", { actuallyPaid: "1e-3" }],
    ] as const)("holds %s", (_name, evidence) => {
      expect(nowPaymentsSettlementDecision(input(evidence))).toMatchObject({
        kind: "REVIEW",
        reason: "FULL_AMOUNT_UNPROVEN",
        rule: 7,
      });
    });

    it("never compares an outcome amount to the USD price (NP-A5 trap)", () => {
      // outcome_amount equal to the USD price is not an input of the policy at all: an underpaid
      // finished payment stays held no matter what the converted amount says.
      expect(
        nowPaymentsSettlementDecision(
          input({
            actuallyPaid: "0.0001",
            payAmount: "0.00035",
            requiredCryptoAmountFirstSeen: "0.00035",
          }),
        ),
      ).toMatchObject({ reason: "FULL_AMOUNT_UNPROVEN" });
    });

    it("compares exact decimals with eighteen fractional digits (no float rounding)", () => {
      expect(
        nowPaymentsSettlementDecision(
          input({
            payAmount: "0.100000000000000001",
            requiredCryptoAmountFirstSeen: "0.100000000000000001",
            actuallyPaid: "0.100000000000000000",
          }),
        ),
      ).toMatchObject({ reason: "FULL_AMOUNT_UNPROVEN" });
      expect(
        nowPaymentsSettlementDecision(
          input({
            payAmount: "0.100000000000000001",
            requiredCryptoAmountFirstSeen: "0.100000000000000001",
            actuallyPaid: "0.100000000000000001",
            actuallyPaidAtFiat: "25.00000000",
          }),
        ),
      ).toMatchObject({ kind: "CONFIRMED" });
    });
  });

  describe("late finished payments on a closed local payment", () => {
    it("holds a standalone checkout as LATE_PAYMENT", () => {
      expect(
        nowPaymentsSettlementDecision(
          input({}, { payment: { currentStatus: "EXPIRED", hasBillingObligation: false } }),
        ),
      ).toMatchObject({
        kind: "REVIEW",
        reason: "LATE_PAYMENT",
        authoritativeLateSettlement: true,
      });
    });

    it("leaves lateness of a rolling obligation to the binder gate", () => {
      expect(
        nowPaymentsSettlementDecision(
          input({}, { payment: { currentStatus: "EXPIRED", hasBillingObligation: true } }),
        ),
      ).toMatchObject({ kind: "CONFIRMED", authoritativeLateSettlement: true });
    });
  });
});
