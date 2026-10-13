import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { installCommerceFetch, renderCommerceRoute, success } from "./commerce-test-fixtures";

const closedFundedAccount = Object.freeze({
  fundedAccountId: "66000000-0000-4000-8000-000000000001",
  publicAccountId: "UF-1042",
  originalFundedSize: "10000.00000000",
  status: "CLOSED",
  activatedAt: "2026-08-01T08:00:00.000Z",
  lastClosedTradeAt: "2026-09-01T08:00:00.000Z",
  inactivityDeadlineAt: null,
  tradingAccountId: null,
  balance: "10100.00000000",
  equity: "10100.00000000",
  staticFloor: "9800.00000000",
});

const activeFundedAccount = Object.freeze({
  ...closedFundedAccount,
  status: "ACTIVE",
  tradingAccountId: "76000000-0000-4000-8000-000000000001",
});

const payoutEligibility = Object.freeze({
  fundedAccountId: activeFundedAccount.fundedAccountId,
  fundedAccountStatus: "ACTIVE",
  paymentWindowOpen: true,
  billingAllowed: true,
  payoutProgression: ["60", "70", "80", "90", "100"],
  kycApproved: true,
  hasActivePayout: false,
  openPositionCount: 0,
  pendingOrderCount: 0,
  paidPayoutCount: 0,
  nextPayoutNumber: 1,
  nextTraderSplitPct: "60.00000000",
  eligibleGrossAmount: "200.00000000",
  minimumGrossAmount: "200.00000000",
  minimumMet: true,
  cycleStartedAt: "2026-09-01T08:00:00.000Z",
  eligibleAt: "2026-09-15T08:00:00.000Z",
  cycleOpen: true,
});

describe("funded account workspace", () => {
  it("explains why an inactive account cannot open the payout workspace", async () => {
    installCommerceFetch({
      "GET /api/v1/funded": success([closedFundedAccount]),
    });

    renderCommerceRoute("/app/funded");

    const payoutButton = await screen.findByRole("button", { name: "Open payout workspace" });
    expect(payoutButton).toBeDisabled();
    expect(payoutButton).toHaveAccessibleDescription(
      "Payout workspace becomes available when this account is eligible.",
    );
    expect(
      screen.getByText("Payout workspace becomes available when this account is eligible."),
    ).toBeVisible();
  });

  it("keeps the payout workspace available for an active account", async () => {
    installCommerceFetch({
      "GET /api/v1/funded": success([activeFundedAccount]),
      "GET /api/v1/payouts/eligibility": success(payoutEligibility),
    });

    renderCommerceRoute("/app/funded");

    expect(await screen.findByRole("link", { name: "Open payout workspace" })).toHaveAttribute(
      "href",
      `/app/payouts?fundedAccountId=${activeFundedAccount.fundedAccountId}`,
    );
    expect(
      screen.queryByText("Payout workspace becomes available when this account is eligible."),
    ).not.toBeInTheDocument();
  });
});

describe("current Universal payout policy", () => {
  it.each([true, false])("uses the API gross minimum and availability: %s", async (minimumMet) => {
    installCommerceFetch({
      "GET /api/v1/funded": success([activeFundedAccount]),
      "GET /api/v1/payouts": success([]),
      "GET /api/v1/payouts/eligibility": success({ ...payoutEligibility, minimumMet }),
    });
    renderCommerceRoute(`/app/payouts?fundedAccountId=${activeFundedAccount.fundedAccountId}`);
    const amount = await screen.findByLabelText("Gross profit amount");
    expect(
      await screen.findByText("Minimum gross payout: USD 200.00 (2% of original funded size)."),
    ).toBeVisible();
    expect(amount).toHaveAttribute("placeholder", "200.00000000");
    const submit = screen.getByRole("button", { name: "Submit payout request" });
    if (minimumMet) {
      expect(amount).toBeEnabled();
      expect(submit).toBeEnabled();
      expect(screen.getByText("60%", { exact: true })).toBeVisible();
    } else {
      expect(amount).toBeDisabled();
      expect(submit).toBeDisabled();
      expect(screen.getByText("Eligible gross profit must reach USD 200.00.")).toBeVisible();
    }
  });
});
