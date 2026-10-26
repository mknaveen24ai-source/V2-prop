import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SubscriptionsRoute } from "../routes/subscriptions-route";
import { WeeklyCheckoutRoute } from "../routes/weekly-checkout-route";
import { BillingPaymentRoute } from "../routes/billing-payment-route";
import { AffiliateRoute } from "../routes/affiliate-route";
import * as api from "../lib/billing-api";
import * as products from "../lib/public-api";
vi.mock("../components/commerce-shell", () => ({
  CommerceShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("../lib/billing-api", async () => ({
  ...(await vi.importActual<typeof api>("../lib/billing-api")),
  billingDashboard: vi.fn(),
  affiliateDashboard: vi.fn(),
  billingPayment: vi.fn(),
  createBillingObligation: vi.fn(),
  createBillingInvoice: vi.fn(),
  purchaseSubscription: vi.fn(),
  previewWeeklyCoupon: vi.fn(),
  previewBillingCoupon: vi.fn(),
}));
vi.mock("../lib/public-api", () => ({ getChallengeProduct: vi.fn() }));
const subscription = {
  subscriptionId: "subscription-1",
  accountSize: "10000.00000000",
  weeklyFee: "9.00000000",
  fundedUnlockFee: "27.00000000",
  billingState: "FUNDED_LOCKED",
  paidThrough: "2026-10-12T00:00:00Z",
  renewalAnchor: "2026-10-05T00:00:00Z",
  billingEntitled: false,
  independentRiskStatus: "LOCKED",
  renewalEligible: false,
  fundedUnlockEligible: true,
  evaluationChallengeId: null,
  fundedAccountId: "funded-1",
};
const dashboard: api.BillingDashboard = {
  asOf: "2026-10-17T12:00:00Z",
  paymentWindowOpen: true,
  nextPaymentWindow: { start: "2026-10-17T00:00:00Z", end: "2026-10-19T00:00:00Z" },
  nextEligibleWeek: "2026-10-19T00:00:00Z",
  subscriptions: [subscription],
  payments: [],
};
function visit(node: React.ReactNode, path = "/") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="*" element={node} />
        <Route path="/app/billing/payments/:paymentId" element={<p>Invoice status route</p>} />
      </Routes>
    </MemoryRouter>,
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  vi.mocked(api.billingDashboard).mockResolvedValue(structuredClone(dashboard));
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
describe("weekly subscription interfaces", () => {
  it("keeps recoverable billing and independent risk statuses distinct, using backend unlock amounts", async () => {
    visit(<SubscriptionsRoute />);
    expect(await screen.findByText("FUNDED_LOCKED")).toBeVisible();
    expect(screen.getByText("LOCKED")).toBeVisible();
    expect(screen.getByText(/flat unlocking payment is USD 27.00/)).toBeVisible();
    expect(screen.getByText(/Previous missed weeks are waived/)).toBeVisible();
    expect(screen.getByText(/upcoming Monday–Sunday week/)).toBeVisible();
    expect(screen.getByText(/Risk or compliance restrictions still apply/)).toBeVisible();
  });
  it("preserves monetary strings beyond JavaScript's safe integer boundary", async () => {
    vi.mocked(api.billingDashboard).mockResolvedValue({
      ...dashboard,
      subscriptions: [
        {
          ...subscription,
          accountSize: "900719925474099312345.12000000",
          weeklyFee: "900719925474099312345.13000000",
        },
      ],
    });
    visit(<SubscriptionsRoute />);
    expect(await screen.findByText(/USD 900,719,925,474,099,312,345.12/)).toBeVisible();
    expect(screen.getByText("USD 900,719,925,474,099,312,345.13")).toBeVisible();
    expect(document.body).not.toHaveTextContent("900719925474099300000");
  });
  it("disables unlocking outside the backend payment window", async () => {
    vi.mocked(api.billingDashboard).mockResolvedValue({
      ...dashboard,
      paymentWindowOpen: false,
      subscriptions: [{ ...subscription, fundedUnlockEligible: false }],
    });
    visit(<SubscriptionsRoute />);
    expect(await screen.findByRole("button", { name: "Unlock funded account" })).toBeDisabled();
  });
  it("confirmed future coverage is not presented as current trading entitlement", async () => {
    vi.mocked(api.billingDashboard).mockResolvedValue({
      ...dashboard,
      subscriptions: [
        {
          ...subscription,
          billingState: "PAID",
          billingEntitled: false,
          independentRiskStatus: "ACTIVE",
          renewalAnchor: "2026-10-19T00:00:00Z",
        },
      ],
    });
    visit(<SubscriptionsRoute />);
    expect(await screen.findByText("PAID")).toBeVisible();
    expect(screen.getByText("Outside a paid period or billing locked")).toBeVisible();
    expect(
      screen.getByText(/requires independent risk approval and an open instrument session/),
    ).toBeVisible();
  });
  it("preserves the immutable obligation and uncertain retry key across a failed invoice call", async () => {
    vi.mocked(api.createBillingObligation).mockResolvedValue({
      obligationId: "obligation-1",
      amount: "27.00000000",
    });
    vi.mocked(api.createBillingInvoice)
      .mockRejectedValueOnce(new Error("Provider verification pending"))
      .mockResolvedValue({
        paymentId: "payment-1",
        amount: "27.00000000",
        status: "AWAITING_PAYMENT",
        checkoutLink: null,
        expiresAt: null,
      });
    visit(<SubscriptionsRoute />);
    const button = await screen.findByRole("button", { name: "Unlock funded account" });
    fireEvent.click(button);
    expect(await screen.findByText("Provider verification pending")).toBeVisible();
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
    expect(await screen.findByText("Invoice status route")).toBeVisible();
    expect(api.createBillingInvoice).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.createBillingInvoice).mock.calls[0]).toEqual(
      vi.mocked(api.createBillingInvoice).mock.calls[1],
    );
    expect(api.createBillingObligation).toHaveBeenCalledWith(
      "subscription-1",
      "FUNDED_UNLOCK",
      expect.any(String),
    );
  });
  it("checkout displays backend weekly price and rejects weekend-closed actions", async () => {
    vi.mocked(products.getChallengeProduct).mockResolvedValue({
      id: "product-1",
      accountSize: "50000.00000000",
      basePrice: "29.00000000",
      model: "ONE_STEP",
      inventory: { soldOut: false, mode: "UNLIMITED" },
    } as products.ChallengeProduct);
    vi.mocked(api.billingDashboard).mockResolvedValue({ ...dashboard, paymentWindowOpen: false });
    visit(<WeeklyCheckoutRoute />);
    expect(await screen.findByText(/USD 29.00 per week/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Create Payment Invoice" })).toBeDisabled();
    expect(api.purchaseSubscription).not.toHaveBeenCalled();
  });
  it.each([
    "AWAITING_PAYMENT",
    "CONFIRMED",
    "MISMATCH_REVIEW",
    "MANUAL_REVIEW",
    "FAILED",
    "EXPIRED",
  ])("shows payment status %s", async (status) => {
    vi.mocked(api.billingPayment).mockResolvedValue({
      paymentId: "payment-1",
      amount: "9.00000000",
      status,
      checkoutLink: "https://provider.test/pay/1",
      expiresAt: "2026-10-18T22:00:00Z",
    });
    visit(<BillingPaymentRoute />);
    expect(await screen.findByText(status)).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Open secure provider payment instructions" }),
    ).toHaveAttribute("href", "https://provider.test/pay/1");
    if (status === "EXPIRED")
      expect(screen.getByText(/verified delayed settlement may restore/)).toBeVisible();
  });
  it("rejects unsafe provider links", () => {
    expect(api.safeInvoiceLink("javascript:alert(1)")).toBeNull();
    expect(api.safeInvoiceLink("https://secret@provider.test")).toBeNull();
  });
  it("shows recorded affiliate rates and unlock commission basis without inventing payouts", async () => {
    vi.mocked(api.affiliateDashboard).mockResolvedValue({
      codes: [{ code: "TRADER40", status: "ACTIVE" }],
      attribution: { code: "REFERRER", qualifying_purchase_count: "2" },
      commissions: [
        {
          id: "commission-1",
          rate: "10.00000000",
          basis: "9.00000000",
          amount: "0.90000000",
          purpose: "FUNDED_UNLOCK",
          created_at: "2026-10-18T12:00:00Z",
          payment_id: "payment-1",
        },
      ],
      firstPurchaseRate: "40.00000000",
      subsequentRate: "10.00000000",
      unlockBasis: "NORMAL_WEEKLY_FEE",
    });
    visit(<AffiliateRoute />);
    expect(await screen.findByText(/TRADER40/)).toBeVisible();
    expect(screen.getByText(/First-ever qualifying code-based purchase: 40%/)).toBeVisible();
    expect(screen.getByText(/USD 0.90.*10% of USD 9.00/)).toBeVisible();
    expect(screen.getByText(/Funded unlock commission uses the normal weekly fee/)).toBeVisible();
  });
  /** D-49: the purchase button stays disabled until the checkout confirmation is ticked. */
  function acceptCheckoutPolicies() {
    fireEvent.click(screen.getByRole("checkbox", { name: /I agree to the Terms/ }));
  }
  function couponCheckout() {
    vi.mocked(products.getChallengeProduct).mockResolvedValue({
      id: "product-1",
      accountSize: "10000.00000000",
      basePrice: "9.00000000",
      model: "ONE_STEP",
      inventory: { soldOut: false, mode: "UNLIMITED" },
    } as products.ChallengeProduct);
    return visit(<WeeklyCheckoutRoute />);
  }
  const free = {
    couponCode: "FREE100",
    campaignName: "Free evaluation",
    description: "Synthetic UI test",
    couponVersion: "0",
    baseAmount: "9.00000000",
    discountAmount: "9.00000000",
    finalAmount: "0.00000000",
    free: true,
  };

  it("COUPON001 labels partial checkout as Create Payment Invoice", async () => {
    vi.mocked(api.previewWeeklyCoupon).mockResolvedValue({
      ...free,
      discountAmount: "1.80000000",
      finalAmount: "7.20000000",
      free: false,
    });
    couponCheckout();
    await screen.findByLabelText("Coupon code");
    acceptCheckoutPolicies();
    fireEvent.change(screen.getByLabelText("Coupon code"), { target: { value: "SAVE20" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply coupon" }));
    await screen.findByText("USD 7.20");
    expect(screen.getByRole("button", { name: "Create Payment Invoice" })).toBeEnabled();
  });
  it("COUPON001 labels free funded-unlock coverage without offering a new evaluation", async () => {
    vi.mocked(api.billingDashboard).mockResolvedValue({
      ...dashboard,
      subscriptions: [{ ...subscription, productId: "product-1" }],
    });
    vi.mocked(api.previewBillingCoupon).mockResolvedValue({
      ...free,
      baseAmount: "27.00000000",
      discountAmount: "27.00000000",
    });
    visit(<SubscriptionsRoute />);
    fireEvent.change(await screen.findByLabelText("Coupon for funded unlock"), {
      target: { value: "FREE100" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply coupon" }));
    expect(await screen.findByRole("button", { name: "Claim Free Funded Unlock" })).toBeEnabled();
    expect(
      screen.getByText(
        "This coupon gives a discount for this week only. Future weeks require a new coupon.",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Claim Free Evaluation" })).toBeNull();
  });
  it("COUPON001 applies and removes an authoritative coupon preview", async () => {
    vi.mocked(api.previewWeeklyCoupon).mockResolvedValue(free);
    couponCheckout();
    await screen.findByText(/USD 9.00 per week/);
    acceptCheckoutPolicies();
    fireEvent.change(screen.getByLabelText("Coupon code"), { target: { value: "FREE100" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply coupon" }));
    expect(await screen.findByText("100% DISCOUNT APPLIED")).toBeVisible();
    expect(screen.getByRole("button", { name: "Claim Free Evaluation" })).toBeEnabled();
    expect(
      screen.getByText(
        "This coupon gives a discount for this week only. Future weeks require a new coupon.",
      ),
    ).toBeVisible();
    expect(screen.getByLabelText("Affiliate code (optional)")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Remove coupon" }));
    expect(screen.queryByText("100% DISCOUNT APPLIED")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create Payment Invoice" })).toBeEnabled();
  });
  it("COUPON001 confirms the backend grant before success and never creates a payment invoice", async () => {
    vi.mocked(api.previewWeeklyCoupon).mockResolvedValue(free);
    vi.mocked(api.purchaseSubscription).mockResolvedValue({
      obligationId: "o",
      subscriptionId: "s",
      state: "PROMOTED",
      amount: "0.00000000",
      baseAmount: "9.00000000",
      discountAmount: "9.00000000",
      periodStart: "2026-10-19T00:00Z",
      evaluationChallengeId: "evaluation-1",
    });
    couponCheckout();
    await screen.findByText(/USD 9.00 per week/);
    acceptCheckoutPolicies();
    fireEvent.change(screen.getByLabelText("Coupon code"), { target: { value: "FREE100" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply coupon" }));
    fireEvent.click(await screen.findByRole("button", { name: "Claim Free Evaluation" }));
    expect(await screen.findByText("Free evaluation created: evaluation-1")).toBeVisible();
    expect(screen.getByText(/next Monday 00:00 UTC/)).toBeVisible();
    expect(api.createBillingInvoice).not.toHaveBeenCalled();
    expect(api.purchaseSubscription).toHaveBeenCalledWith(
      "product-1",
      "",
      expect.any(String),
      free,
    );
  });
  it("COUPON001 preserves the uncertain grant retry key after network failure", async () => {
    vi.mocked(api.previewWeeklyCoupon).mockResolvedValue(free);
    vi.mocked(api.purchaseSubscription).mockRejectedValue(
      new Error("Network interrupted. Retry safely."),
    );
    couponCheckout();
    await screen.findByText(/USD 9.00 per week/);
    acceptCheckoutPolicies();
    fireEvent.change(screen.getByLabelText("Coupon code"), { target: { value: "FREE100" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply coupon" }));
    fireEvent.click(await screen.findByRole("button", { name: "Claim Free Evaluation" }));
    await screen.findByText("Network interrupted. Retry safely.");
    fireEvent.click(screen.getByRole("button", { name: "Claim Free Evaluation" }));
    await waitFor(() => expect(api.purchaseSubscription).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.purchaseSubscription).mock.calls[0]![2]).toBe(
      vi.mocked(api.purchaseSubscription).mock.calls[1]![2],
    );
    expect(screen.queryByText(/Free evaluation created:/)).not.toBeInTheDocument();
  });
  it("COUPON001 shows eligibility failure inline without enabling free entitlement", async () => {
    vi.mocked(api.previewWeeklyCoupon).mockRejectedValue(new Error("Coupon expired"));
    couponCheckout();
    await screen.findByText(/USD 9.00 per week/);
    fireEvent.change(screen.getByLabelText("Coupon code"), { target: { value: "EXPIRED" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply coupon" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Coupon expired");
    expect(screen.queryByRole("button", { name: "Claim Free Evaluation" })).not.toBeInTheDocument();
  });
  it("COUPON001 does not turn a free claim retry into a payment for an older price", async () => {
    vi.mocked(api.previewWeeklyCoupon).mockResolvedValue(free);
    vi.mocked(api.purchaseSubscription).mockResolvedValue({
      obligationId: "o",
      subscriptionId: "s",
      state: "DUE",
      amount: "6.75000000",
      baseAmount: "9.00000000",
      discountAmount: "2.25000000",
      periodStart: "2026-10-19T00:00Z",
      evaluationChallengeId: null,
    });
    couponCheckout();
    await screen.findByText(/USD 9.00 per week/);
    acceptCheckoutPolicies();
    fireEvent.change(screen.getByLabelText("Coupon code"), { target: { value: "FREE100" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply coupon" }));
    fireEvent.click(await screen.findByRole("button", { name: "Claim Free Evaluation" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This retry belongs to an earlier price",
    );
    expect(api.createBillingInvoice).not.toHaveBeenCalled();
  });
  it("D-49: requires the Terms, Refund Policy and Risk Disclosure confirmation before purchase", async () => {
    couponCheckout();
    await screen.findByText(/USD 9.00 per week/);
    const confirmation = screen.getByRole("checkbox", { name: /I agree to the Terms/ });
    const invoice = screen.getByRole("button", { name: "Create Payment Invoice" });
    expect(confirmation).not.toBeChecked();
    expect(invoice).toBeDisabled();
    expect(screen.getByRole("link", { name: "Terms" })).toHaveAttribute("href", "/legal/terms");
    expect(screen.getByRole("link", { name: "Refund Policy" })).toHaveAttribute(
      "href",
      "/legal/refund",
    );
    expect(screen.getByRole("link", { name: "Risk Disclosure" })).toHaveAttribute(
      "href",
      "/legal/risk-disclosure",
    );
    fireEvent.click(confirmation);
    expect(invoice).toBeEnabled();
    fireEvent.click(confirmation);
    expect(invoice).toBeDisabled();
    fireEvent.click(invoice);
    expect(api.purchaseSubscription).not.toHaveBeenCalled();
  });
});
