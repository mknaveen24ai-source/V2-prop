import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { installCommerceFetch, renderCommerceRoute, success } from "./commerce-test-fixtures";

const FUNDED_ID = "66000000-0000-4000-8000-000000000001";
const account = Object.freeze({
  fundedAccountId: FUNDED_ID,
  publicAccountId: "UF-1042",
  originalFundedSize: "10000.00000000",
  status: "ACTIVE",
  activatedAt: "2026-08-01T08:00:00.000Z",
  lastClosedTradeAt: "2026-09-01T08:00:00.000Z",
  inactivityDeadlineAt: null,
  tradingAccountId: "76000000-0000-4000-8000-000000000001",
  balance: "10100.00000000",
  equity: "10100.00000000",
  staticFloor: "9800.00000000",
});

function rollingEligibility(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    model: "ROLLING",
    fundedAccountId: FUNDED_ID,
    fundedAccountStatus: "ACTIVE",
    tradingAccountStatus: "ACTIVE",
    kycApproved: true,
    hasActivePayout: false,
    openPositionCount: 0,
    pendingOrderCount: 0,
    paidPayoutCount: 1,
    nextPayoutNumber: 2,
    minimumMet: true,
    lifecycleState: "OPEN",
    entitled: true,
    activeHoldReasons: [],
    blockers: [],
    payoutProgression: ["60.00000000", "70.00000000", "80.00000000", "90.00000000", "100.00000000"],
    balanceThreshold: "100.00000000",
    minimumGrossAmount: "200.00000000",
    eligibleGrossAmount: "1234.56780000",
    balanceEligible: true,
    requiresFullAmount: true,
    settlementMode: "FULL",
    nextTraderSplitPct: "70.00000000",
    proceedHold: { held: false, payoutId: null, payoutStatus: null, since: null },
    ...overrides,
  };
}

function visit(eligibility: unknown) {
  installCommerceFetch({
    "GET /api/v1/funded": success([account]),
    "GET /api/v1/payouts": success([]),
    "GET /api/v1/payouts/eligibility": success(eligibility),
  });
  renderCommerceRoute(`/app/payouts?fundedAccountId=${FUNDED_ID}`);
}

describe("rolling payout workspace", () => {
  it("prefills the exact eligible gross and makes it read-only for a full-amount payout", async () => {
    visit(rollingEligibility());
    const amount = await screen.findByLabelText("Gross profit amount");
    await screen.findByText(/cannot be edited/);
    expect(amount).toHaveValue("1234.56780000");
    expect(amount).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: "Submit payout request" })).toBeEnabled();
    expect(document.body.textContent).not.toMatch(/Saturday|Sunday|payment window|opens .* UTC/i);
  });

  it("keeps the amount editable and unfilled when the server allows a partial payout", async () => {
    visit(rollingEligibility({ requiresFullAmount: false, settlementMode: "PARTIAL" }));
    const amount = await screen.findByLabelText("Gross profit amount");
    await screen.findByText(/Minimum gross payout: USD 200.00/);
    expect(amount).toHaveValue("");
    expect(amount).not.toHaveAttribute("readonly");
  });

  it.each(["PAID", "REJECTED", "CANCELLED"])(
    "blocks a new request and explains a %s payout awaiting Proceed",
    async (payoutStatus) => {
      visit(
        rollingEligibility({
          activeHoldReasons: ["PAYOUT_PROCEED_REQUIRED"],
          proceedHold: {
            held: true,
            payoutId: "77000000-0000-4000-8000-000000000001",
            payoutStatus,
            since: "2026-11-05T00:00:00.000Z",
          },
        }),
      );
      expect(await screen.findByText("Trading access is held")).toBeVisible();
      expect(screen.getByRole("button", { name: "Submit payout request" })).toBeDisabled();
      expect(screen.getByText(/Payout status and trading access are separate/)).toBeVisible();
    },
  );
});
