import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  failure,
  installCommerceFetch,
  renderCommerceRoute,
  success,
} from "./commerce-test-fixtures";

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
  model: "ROLLING",
  fundedAccountId: activeFundedAccount.fundedAccountId,
  fundedAccountStatus: "ACTIVE",
  tradingAccountStatus: "ACTIVE",
  kycApproved: true,
  hasActivePayout: false,
  openPositionCount: 0,
  pendingOrderCount: 0,
  paidPayoutCount: 5,
  nextPayoutNumber: 6,
  minimumMet: true,
  lifecycleState: "OPEN",
  entitled: true,
  activeHoldReasons: [],
  blockers: [],
  payoutProgression: ["60.00000000", "70.00000000", "80.00000000", "90.00000000", "100.00000000"],
  balanceThreshold: "100.00000000",
  minimumGrossAmount: "200.00000000",
  eligibleGrossAmount: "200.00000000",
  balanceEligible: true,
  requiresFullAmount: false,
  settlementMode: "PARTIAL",
  nextTraderSplitPct: "60.00000000",
  proceedHold: { held: false, payoutId: null, payoutStatus: null, since: null },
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

  it("keeps rendering other accounts when one account's payout eligibility is refused", async () => {
    const refused = {
      ...activeFundedAccount,
      fundedAccountId: "66000000-0000-4000-8000-000000000002",
      publicAccountId: "UF-2001",
    };
    installCommerceFetch({
      "GET /api/v1/funded": success([activeFundedAccount, refused]),
      "GET /api/v1/payouts/eligibility": (input) => {
        const url = new URL(
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
          "https://web.example.test",
        );
        return Promise.resolve(
          url.searchParams.get("fundedAccountId") === refused.fundedAccountId
            ? failure(409, "PAYOUT_LIFECYCLE_UNMAPPED", "Payout lifecycle is not mapped")
            : success(payoutEligibility),
        );
      },
    });

    renderCommerceRoute("/app/funded");

    expect(await screen.findByText("Payout cycle unavailable for this account")).toBeVisible();
    expect(screen.getByText("UF-1042")).toBeVisible();
    expect(screen.getByText("UF-2001")).toBeVisible();
    expect(screen.getByText(/60% split · payout #6/)).toBeVisible();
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
