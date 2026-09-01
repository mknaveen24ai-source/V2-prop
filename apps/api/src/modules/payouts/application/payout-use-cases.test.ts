import { describe, expect, it } from "vitest";
import {
  ReviewPayoutUseCase,
  type PayoutApplicationPort,
  type PayoutSnapshot,
} from "./payout-use-cases.js";

const PAYOUT = Object.freeze({
  id: "payout-1",
  fundedAccountId: "funded-1",
  status: "UNDER_REVIEW",
  requestedAmount: "100.00000000",
  eligibleAmount: "125.00000000",
  destination: Object.freeze({
    asset: "USDT",
    network: "TRON",
    walletNormalized: "wallet-1",
  }),
}) satisfies PayoutSnapshot;

function testPort(snapshot: PayoutSnapshot = PAYOUT) {
  const decisions: Parameters<PayoutApplicationPort["recordDecisionAtomically"]>[0][] = [];
  const port: PayoutApplicationPort = {
    createNonScaling: () => Promise.reject(new Error("not used")),
    load: () => Promise.resolve(snapshot),
    applyTransition: () => Promise.resolve(),
    recordDecisionAtomically: (input) => {
      decisions.push(input);
      return Promise.resolve();
    },
  };
  return { port, decisions };
}

describe("payout review application audit", () => {
  it.each([
    { kind: "APPROVE", amount: "100.00000000" } as const,
    { kind: "REJECT", treatment: "KEEP" } as const,
    { kind: "CANCEL" } as const,
  ])("requires an Admin actor before $kind mutation", async (action) => {
    const { port, decisions } = testPort();
    await expect(
      new ReviewPayoutUseCase(port).decide("payout-1", {
        ...action,
        adminId: " ",
        internalReason: "reviewed",
        customerSafeReason: "Customer explanation",
      }),
    ).rejects.toThrow("PAYOUT_ADMIN_REQUIRED");
    expect(decisions).toHaveLength(0);
  });

  it("validates required reasons and approved amount before any mutation", async () => {
    const blank = testPort();
    await expect(
      new ReviewPayoutUseCase(blank.port).decide("payout-1", {
        kind: "REJECT",
        treatment: "KEEP",
        adminId: "admin-1",
        internalReason: " ",
        customerSafeReason: "Could not approve",
      }),
    ).rejects.toThrow("PAYOUT_INTERNAL_REASON_REQUIRED");
    expect(blank.decisions).toHaveLength(0);

    const excessive = testPort();
    await expect(
      new ReviewPayoutUseCase(excessive.port).decide("payout-1", {
        kind: "APPROVE",
        amount: "100.00000001",
        adminId: "admin-1",
        internalReason: "reviewed",
        customerSafeReason: null,
      }),
    ).rejects.toThrow();
    expect(excessive.decisions).toHaveLength(0);

    const illegal = testPort();
    await expect(
      new ReviewPayoutUseCase(illegal.port).decide("payout-1", {
        kind: "INVALID",
        adminId: "admin-1",
        internalReason: "reviewed",
        customerSafeReason: "Customer explanation",
      } as unknown as Parameters<ReviewPayoutUseCase["decide"]>[1]),
    ).rejects.toThrow("PAYOUT_DECISION_INVALID");
    expect(illegal.decisions).toHaveLength(0);
  });

  it("stores immutable review evidence and keeps internal/customer reasons separate", async () => {
    const { port, decisions } = testPort();
    const decision = await new ReviewPayoutUseCase(port).decide("payout-1", {
      kind: "APPROVE",
      amount: "75.00000000",
      adminId: "admin-1",
      internalReason: " private risk evidence ",
      customerSafeReason: " Approved at the verified eligible amount ",
    });

    expect(decision).toMatchObject({
      decision: "APPROVE_REDUCED",
      approvedAmount: "75.00000000",
      forfeitedAmount: "25.00000000",
    });
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({
      payoutId: "payout-1",
      expectedStatus: "UNDER_REVIEW",
      resultingStatus: "APPROVED",
      adminId: "admin-1",
      originalRequestedAmount: "100.00000000",
      eligibleAmountSnapshot: "125.00000000",
      internalReason: "private risk evidence",
      customerSafeReason: "Approved at the verified eligible amount",
      effects: [{ kind: "RECORD_PAYOUT_FORFEITURE", amount: "25.00000000" }],
    });
    expect(decisions[0]?.reviewId).toMatch(/^[0-9a-f-]{36}$/);
    expect(decisions[0]?.decidedAt).toBeInstanceOf(Date);
  });

  it("requires customer-safe evidence for reduced, rejected, and cancelled decisions", async () => {
    for (const action of [
      { kind: "APPROVE", amount: "75.00000000" } as const,
      { kind: "REJECT", treatment: "FORFEIT" } as const,
      { kind: "CANCEL" } as const,
    ]) {
      const snapshot =
        action.kind === "CANCEL" ? { ...PAYOUT, status: "REQUESTED" as const } : PAYOUT;
      const { port, decisions } = testPort(snapshot);
      await expect(
        new ReviewPayoutUseCase(port).decide("payout-1", {
          ...action,
          adminId: "admin-1",
          internalReason: "reviewed",
          customerSafeReason: " ",
        }),
      ).rejects.toThrow("PAYOUT_CUSTOMER_SAFE_REASON_REQUIRED");
      expect(decisions).toHaveLength(0);
    }
  });
});
