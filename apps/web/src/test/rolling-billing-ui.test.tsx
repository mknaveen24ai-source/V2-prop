import { cleanup, render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  affiliateOwnReadSchema,
  rollingBillingDashboardSchema,
  rollingPayoutEligibilitySchema,
  type AffiliateOwnRead,
  type RollingBillingDashboard,
  type RollingPayoutEligibility,
} from "@propfirm/contracts/rolling-billing";
import { RollingBillingView } from "../components/rolling-billing-view";
import { RollingAffiliateView } from "../components/rolling-affiliate-view";
import { RollingCheckoutPanel } from "../components/rolling-checkout-panel";
import { payoutRequestState } from "../lib/payout-request-state";
import {
  resetRollingCapability,
  setRollingServerCapabilityForTest,
} from "../lib/rolling-capability";
import { rollingIntentScope, toExactUsdAmount } from "../lib/rolling-billing-api";

const ID = (n: number) =>
  `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const SUB = ID(1);
const OBLIGATION = ID(2);
const PRICE_VERSION = ID(3);

function subscription(overrides: Record<string, unknown> = {}) {
  return {
    model: "ROLLING",
    subscriptionId: SUB,
    scope: "EVALUATION",
    plan: "ONE_STEP",
    accountSize: "10000.00000000",
    target: {
      lifecycleId: ID(4),
      evaluationChallengeId: ID(5),
      fundedAccountId: null,
      tradingAccountId: ID(6),
      publicAccountId: "PV-ONE",
    },
    priceVersionId: PRICE_VERSION,
    priceVersion: "4",
    unitPrice: "14.99000000",
    activatedAt: "2026-11-01T00:00:00.000Z",
    paidThrough: "2026-11-08T00:00:00.000Z",
    unpaidTerminationAt: "2026-11-18T00:00:00.000Z",
    coverage: "ACTIVE",
    lifecycleState: "OPEN",
    blockers: [],
    canRenew: true,
    purchasableWeeks: [1, 2, 3, 4],
    currentObligation: null,
    ...overrides,
  };
}

function obligationRecord(overrides: Record<string, unknown> = {}) {
  return {
    obligationId: OBLIGATION,
    subscriptionId: SUB,
    purpose: "SUBSCRIPTION_RENEWAL",
    state: "DUE",
    purchasedWeeks: 2,
    durationSeconds: "1209600",
    unitPrice: "14.99000000",
    priceVersionId: PRICE_VERSION,
    baseAmount: "29.98000000",
    discountAmount: "0.00000000",
    amount: "29.98000000",
    currency: "USD",
    discountSource: "NONE",
    commissionCategory: "ORDINARY_RENEWAL",
    invoiceIssuedAt: "2026-11-05T00:00:00.000Z",
    invoiceValidUntil: "2026-11-05T01:00:00.000Z",
    settledAt: null,
    payment: null,
    coverageGrant: null,
    estimatedEndAt: "2026-11-22T00:00:00.000Z",
    createdAt: "2026-11-05T00:00:00.000Z",
    ...overrides,
  };
}

function dashboard(overrides: Record<string, unknown> = {}): RollingBillingDashboard {
  return rollingBillingDashboardSchema.parse({
    asOf: "2026-11-05T12:00:00.000Z",
    rolling: { subscriptions: [subscription()], obligations: [obligationRecord()] },
    historical: { legacySubscriptions: [], legacyPayments: [] },
    page: 0,
    nextPage: null,
    ...overrides,
  });
}

const QUOTE = {
  plan: "ONE_STEP",
  size: "10000.00000000",
  weeks: 2,
  priceVersionId: PRICE_VERSION,
  priceVersion: 4,
  unitPrice: "14.99000000",
  gross: "29.98000000",
  discount: { source: "NONE", versionId: null, discount: "0.00000000", net: "29.98000000" },
  net: "29.98000000",
  commissionBasis: "29.98000000",
  policyBlockedReason: null,
};
const ISSUED = {
  subscriptionId: SUB,
  obligationId: OBLIGATION,
  purpose: "SUBSCRIPTION_RENEWAL",
  purchasedWeeks: 2,
  durationSeconds: "1209600",
  unitPrice: "14.99000000",
  baseAmount: "29.98000000",
  discountAmount: "0.00000000",
  amount: "29.98000000",
  currency: "USD",
  discountSource: "NONE",
  commissionCategory: "ORDINARY_RENEWAL",
  priceVersionId: PRICE_VERSION,
  evaluationChallengeId: null,
  state: "DUE",
};

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;
function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data, meta: { requestId: "t" } }), {
    status,
    headers: { "content-type": "application/json" },
  });
}
const LIVE_CAPABILITY = {
  model: "ROLLING",
  phase: "LIVE",
  generation: "1",
  rollingSale: true,
  fundedActivation: true,
  affiliateWithdrawals: true,
  payoutProceed: true,
  twoStepSale: true,
  asOf: "2026-11-08T12:00:00.000000Z",
} as const;
function failure(status: number, code?: string): Response {
  return new Response(JSON.stringify({ error: { ...(code ? { code } : {}), message: "x" } }), {
    status,
    headers: { "content-type": "application/json" },
  });
}
function urlText(input: RequestInfo | URL): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}
function stubFetch(handler: Handler) {
  const spy = vi.fn<typeof fetch>((input, init) =>
    Promise.resolve(handler(urlText(input), init ?? {})),
  );
  vi.stubGlobal("fetch", spy);
  return spy;
}
const bodies = (spy: ReturnType<typeof stubFetch>, suffix: string) =>
  spy.mock.calls
    .filter(([url]) => urlText(url).endsWith(suffix))
    .map(([, init]) => ({
      body: JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<
        string,
        unknown
      >,
      key: new Headers(init?.headers).get("idempotency-key"),
    }));

function mountPanel(node: React.ReactNode) {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/app/billing/payments/:id" element={<p>Invoice status route</p>} />
        <Route path="*" element={node} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  sessionStorage.clear();
  resetRollingCapability();
  // Phase 9: the server capability read says LIVE; the dedicated capability tests cover the rest.
  setRollingServerCapabilityForTest(LIVE_CAPABILITY);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("rolling billing view", () => {
  it("shows exact rolling records with no calendar window or unlock wording", () => {
    stubFetch(() => failure(500));
    render(
      <MemoryRouter>
        <RollingBillingView data={dashboard()} page={0} loading={false} onPage={() => undefined} />
      </MemoryRouter>,
    );
    expect(screen.getByText(/USD 14.99.*version 4/)).toBeVisible();
    expect(screen.getByText(/Each week is 168 continuous hours/)).toBeVisible();
    expect(screen.getByText(/Estimated coverage end if paid now/)).toBeVisible();
    expect(screen.getByText(/This quote is fixed once the invoice is issued/)).toBeVisible();
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/payment window|next Monday|Saturday|unlock/i);
  });

  it("separates committed coverage from an estimate and keeps legacy rows historical", () => {
    const data = dashboard({
      rolling: {
        subscriptions: [subscription({ canRenew: false, purchasableWeeks: [] })],
        obligations: [
          obligationRecord({
            state: "SETTLED",
            estimatedEndAt: null,
            settledAt: "2026-11-05T00:30:00.000Z",
            coverageGrant: {
              kind: "ADVANCE",
              periodId: ID(7),
              purchasedWeeks: 2,
              durationSeconds: "1209600",
              startsAt: "2026-11-08T00:00:00.000Z",
              endsAt: "2026-11-22T00:00:00.000Z",
              previousPaidThrough: "2026-11-08T00:00:00.000Z",
              activatedAt: "2026-11-05T00:30:00.000Z",
            },
          }),
        ],
      },
      historical: {
        legacySubscriptions: [
          {
            historical: true,
            subscriptionId: ID(8),
            accountSize: "10000.00000000",
            weeklyFee: "9.00000000",
            billingState: "ACTIVE",
            paidThrough: "2026-10-12T00:00:00.000Z",
            renewalAnchor: "2026-10-05T00:00:00.000Z",
            evaluationChallengeId: null,
            fundedAccountId: null,
          },
        ],
        legacyPayments: [],
      },
    });
    render(
      <MemoryRouter>
        <RollingBillingView data={data} page={0} loading={false} onPage={() => undefined} />
      </MemoryRouter>,
    );
    expect(screen.getByText(/Committed coverage: .*2026-11-08.*through.*2026-11-22/)).toBeVisible();
    expect(screen.queryByText(/Estimated coverage end/)).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Historical calendar billing" })).toBeVisible();
    expect(screen.getByText(/cannot be renewed/)).toBeVisible();
    expect(screen.getByText(/Renewal is not available for this account right now/)).toBeVisible();
  });

  it("never offers a renewal for a permanently closed account but keeps history reachable", () => {
    const data = dashboard({
      rolling: {
        subscriptions: [
          subscription({
            canRenew: false,
            purchasableWeeks: [],
            lifecycleState: "PERMANENTLY_CLOSED",
          }),
        ],
        obligations: [obligationRecord({ payment: null })],
      },
    });
    render(
      <MemoryRouter>
        <RollingBillingView data={data} page={0} loading={false} onPage={() => undefined} />
      </MemoryRouter>,
    );
    expect(screen.getByText(/Payment cannot reopen it/)).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /create payment invoice/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/Payment history and pending invoices/)).toBeVisible();
  });
});

describe("rolling checkout panel", () => {
  it("quotes the exact selection, sends the confirmed net and retries with the same key", async () => {
    const user = userEvent.setup();
    let issueAttempts = 0;
    const spy = stubFetch((url) => {
      if (url.endsWith("/billing/quotes")) return json(QUOTE);
      if (url.endsWith(`/billing/subscriptions/${SUB}/renewals`)) {
        issueAttempts += 1;
        // First attempt: outcome uncertain (the response never arrives).
        if (issueAttempts === 1) return failure(503);
        return json(ISSUED);
      }
      if (url.endsWith(`/billing/obligations/${OBLIGATION}/payments`)) {
        return json({
          paymentId: "pay-1",
          status: "AWAITING_PAYMENT",
          amount: "29.98000000",
          checkoutLink: null,
          expiresAt: null,
        });
      }
      return failure(404);
    });
    mountPanel(
      <RollingCheckoutPanel
        intent={{ kind: "renewal", subscriptionId: SUB }}
        offeredWeeks={[1, 2, 3, 4]}
      />,
    );
    const submit = screen.getByRole("button", { name: "Create payment invoice" });
    expect(submit).toBeDisabled();
    await user.click(screen.getByLabelText("2 weeks"));
    await user.click(screen.getByRole("button", { name: "Review price" }));
    expect(await screen.findByText("USD 29.98", { selector: "dd.font-semibold" })).toBeVisible();
    expect(bodies(spy, "/billing/quotes")[0]?.body).toEqual({ subscriptionId: SUB, weeks: 2 });
    await user.click(screen.getByRole("button", { name: "Create payment invoice" }));
    await screen.findByText(/No payment was created/);
    await user.click(screen.getByRole("button", { name: "Create payment invoice" }));
    expect(await screen.findByText("Invoice status route")).toBeVisible();
    const sent = bodies(spy, `/renewals`);
    expect(sent).toHaveLength(2);
    expect(sent[0]?.body).toEqual({ weeks: 2, expectedNetAmount: "29.98000000" });
    expect(sent[0]?.key).toBeTruthy();
    expect(sent[1]?.key).toBe(sent[0]?.key);
  });

  it("invalidates the quote when the weeks change and uses a new intent key", async () => {
    const user = userEvent.setup();
    stubFetch((url) => (url.endsWith("/billing/quotes") ? json(QUOTE) : failure(404)));
    mountPanel(
      <RollingCheckoutPanel
        intent={{ kind: "renewal", subscriptionId: SUB }}
        offeredWeeks={[1, 2, 3, 4]}
      />,
    );
    await user.click(screen.getByLabelText("2 weeks"));
    await user.click(screen.getByRole("button", { name: "Review price" }));
    await screen.findByText("USD 29.98", { selector: "dd.font-semibold" });
    await user.click(screen.getByLabelText("3 weeks"));
    expect(
      screen.queryByText("USD 29.98", { selector: "dd.font-semibold" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create payment invoice" })).toBeDisabled();
    const base = { kind: "renewal", target: SUB, expectedNetAmount: "29.98000000" } as const;
    expect(rollingIntentScope({ ...base, weeks: 2 })).not.toBe(
      rollingIntentScope({ ...base, weeks: 3 }),
    );
  });

  it("shows no policy acceptance block for a renewal, and the shared one with the same id for a purchase", () => {
    mountPanel(
      <RollingCheckoutPanel
        intent={{ kind: "renewal", subscriptionId: SUB }}
        offeredWeeks={[1, 2]}
      />,
    );
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    cleanup();
    mountPanel(
      <RollingCheckoutPanel
        intent={{ kind: "purchase", productId: ID(9) }}
        offeredWeeks={[1, 2]}
      />,
    );
    const box = screen.getByRole("checkbox", {
      name: "I agree to the Terms, the Refund Policy and the Risk Disclosure.",
    });
    expect(box.id).toMatch(/^accept-policies-/);
    expect(screen.getByRole("link", { name: "Terms" })).toHaveClass("underline");
    expect(screen.getByRole("link", { name: "Risk Disclosure" })).toHaveClass("underline");
  });

  it("shows the unavailable state when the server does not offer rolling billing", async () => {
    const user = userEvent.setup();
    const spy = stubFetch(() => failure(404));
    mountPanel(
      <RollingCheckoutPanel
        intent={{ kind: "renewal", subscriptionId: SUB }}
        offeredWeeks={[1, 2]}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Review price" }));
    expect(await screen.findByText(/Rolling weekly billing is not available yet/)).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Create payment invoice" }),
    ).not.toBeInTheDocument();
    expect(bodies(spy, "/renewals")).toHaveLength(0);
  });

  it("enables the purchase invoice button only while the policy box is ticked", async () => {
    const user = userEvent.setup();
    stubFetch((url) => (url.endsWith("/billing/quotes") ? json(QUOTE) : failure(404)));
    mountPanel(
      <RollingCheckoutPanel
        intent={{ kind: "purchase", productId: ID(9) }}
        offeredWeeks={[1, 2, 3, 4]}
      />,
    );
    await user.click(screen.getByLabelText("2 weeks"));
    await user.click(screen.getByRole("button", { name: "Review price" }));
    await screen.findByText("USD 29.98", { selector: "dd.font-semibold" });
    const submit = screen.getByRole("button", { name: "Create payment invoice" });
    const box = screen.getByRole("checkbox");
    expect(submit).toBeDisabled();
    await user.click(box);
    expect(submit).toBeEnabled();
    await user.click(box);
    expect(submit).toBeDisabled();
  });

  it("requires the policy checkbox for a purchase and blocks an unattributed multi-week policy", async () => {
    const user = userEvent.setup();
    const spy = stubFetch((url) =>
      url.endsWith("/billing/quotes")
        ? json({ ...QUOTE, policyBlockedReason: "UNATTRIBUTED_MULTIWEEK_POLICY_REQUIRED" })
        : failure(404),
    );
    mountPanel(
      <RollingCheckoutPanel
        intent={{ kind: "purchase", productId: ID(9) }}
        offeredWeeks={[1, 2, 3, 4]}
      />,
    );
    await user.click(screen.getByLabelText("2 weeks"));
    await user.type(screen.getByLabelText("Affiliate code (optional)"), "ABC");
    await user.click(screen.getByRole("button", { name: "Review price" }));
    expect(await screen.findByText(/not available without a recorded referral/)).toBeVisible();
    expect(bodies(spy, "/billing/quotes")[0]?.body).toEqual({
      productId: ID(9),
      weeks: 2,
      affiliateCode: "ABC",
    });
    await user.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("button", { name: "Create payment invoice" })).toBeDisabled();
  });

  it("sends a paid Funded activation without any client price", async () => {
    const user = userEvent.setup();
    const spy = stubFetch((url) => {
      if (url.endsWith("/billing/funded-activations"))
        return json({ ...ISSUED, purpose: "FUNDED_ACTIVATION" });
      if (url.includes("/payments"))
        return json({
          paymentId: "pay-2",
          status: "AWAITING_PAYMENT",
          amount: "29.98000000",
          checkoutLink: null,
          expiresAt: null,
        });
      return failure(404);
    });
    mountPanel(
      <RollingCheckoutPanel
        intent={{ kind: "funded-activation", fundedAccountId: ID(5) }}
        offeredWeeks={[1, 2]}
      />,
    );
    expect(screen.getByRole("button", { name: "Create payment invoice" })).toBeDisabled();
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Create payment invoice" }));
    expect(await screen.findByText("Invoice status route")).toBeVisible();
    expect(bodies(spy, "/billing/funded-activations")[0]?.body).toEqual({
      fundedAccountId: ID(5),
      weeks: 1,
      acceptCheckoutPolicies: true,
    });
  });

  it("shows the unavailable state for Funded activation when the server does not offer it", async () => {
    const user = userEvent.setup();
    stubFetch(() => failure(404));
    mountPanel(
      <RollingCheckoutPanel
        intent={{ kind: "funded-activation", fundedAccountId: ID(5) }}
        offeredWeeks={[1]}
      />,
    );
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Create payment invoice" }));
    expect(await screen.findByText(/not available yet. No payment can be created/)).toBeVisible();
  });
});

describe("rolling checkout codes", () => {
  const COUPON_ISSUED = {
    ...ISSUED,
    discountAmount: "10.00000000",
    amount: "19.98000000",
    discountSource: "COUPON",
  };

  it("sends the affiliate code to the quote and shows only the server discount", async () => {
    const user = userEvent.setup();
    const spy = stubFetch((url) =>
      url.endsWith("/billing/quotes")
        ? json({
            ...QUOTE,
            discount: {
              source: "AFFILIATE_CODE",
              versionId: ID(9),
              discount: "3.00000000",
              net: "26.98000000",
            },
            net: "26.98000000",
          })
        : failure(404),
    );
    mountPanel(
      <RollingCheckoutPanel
        intent={{ kind: "purchase", productId: ID(9) }}
        offeredWeeks={[1, 2]}
      />,
    );
    await user.click(screen.getByLabelText("2 weeks"));
    await user.type(screen.getByLabelText("Affiliate code (optional)"), " ALPHA ");
    await user.click(screen.getByRole("button", { name: "Review price" }));
    expect(await screen.findByText("USD 26.98", { selector: "dd.font-semibold" })).toBeVisible();
    expect(screen.getByText("Discount (affiliate code)")).toBeVisible();
    expect(screen.getByText("−USD 3.00")).toBeVisible();
    expect(bodies(spy, "/billing/quotes")[0]?.body).toEqual({
      productId: ID(9),
      weeks: 2,
      affiliateCode: "ALPHA",
    });
  });

  it("passes a coupon to the server, shows the server-priced total before payment and invoices on confirmation", async () => {
    const user = userEvent.setup();
    const spy = stubFetch((url) => {
      if (url.endsWith("/billing/quotes")) return json(QUOTE);
      if (url.endsWith(`/renewals`)) return json(COUPON_ISSUED);
      if (url.endsWith("/payments")) {
        return json({
          paymentId: "pay-3",
          status: "AWAITING_PAYMENT",
          amount: "19.98000000",
          checkoutLink: null,
          expiresAt: null,
        });
      }
      return failure(404);
    });
    mountPanel(
      <RollingCheckoutPanel
        intent={{ kind: "renewal", subscriptionId: SUB }}
        offeredWeeks={[1, 2]}
      />,
    );
    await user.click(screen.getByLabelText("2 weeks"));
    await user.type(screen.getByLabelText("Coupon code (optional)"), "SAVE10");
    await user.click(screen.getByRole("button", { name: "Review price" }));
    expect(await screen.findByText("Total before coupon")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Create payment invoice" }));
    expect(await screen.findByText("USD 19.98", { selector: "dd.font-semibold" })).toBeVisible();
    expect(screen.getByText("Discount (coupon)")).toBeVisible();
    // No client-confirmed net exists for a coupon, and nothing is invoiced before confirmation.
    const sent = bodies(spy, "/renewals");
    expect(sent[0]?.body).toEqual({ weeks: 2, couponCode: "SAVE10" });
    expect(bodies(spy, "/payments")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Continue to payment" }));
    expect(await screen.findByText("Invoice status route")).toBeVisible();
  });

  it("starts a new request intent when a code changes", async () => {
    const base = { kind: "purchase", target: ID(9), weeks: 2 } as const;
    const none = rollingIntentScope(base);
    const coupon = rollingIntentScope({ ...base, couponCode: "save10" });
    expect(coupon).not.toBe(none);
    expect(rollingIntentScope({ ...base, couponCode: " SAVE10 " })).toBe(coupon);
    expect(rollingIntentScope({ ...base, affiliateCode: "ALPHA" })).not.toBe(none);
    expect(rollingIntentScope({ ...base, couponCode: "SAVE20" })).not.toBe(coupon);

    const user = userEvent.setup();
    const spy = stubFetch((url) => {
      if (url.endsWith("/billing/quotes")) return json(QUOTE);
      if (url.endsWith(`/renewals`)) return failure(503);
      return failure(404);
    });
    mountPanel(
      <RollingCheckoutPanel intent={{ kind: "renewal", subscriptionId: SUB }} offeredWeeks={[2]} />,
    );
    await user.type(screen.getByLabelText("Coupon code (optional)"), "SAVE10");
    await user.click(screen.getByRole("button", { name: "Review price" }));
    await user.click(await screen.findByRole("button", { name: "Create payment invoice" }));
    await screen.findByText(/No payment was created/);
    await user.click(screen.getByRole("button", { name: "Create payment invoice" }));
    await waitFor(() => expect(bodies(spy, "/renewals")).toHaveLength(2));
    const [first, second] = bodies(spy, "/renewals");
    expect(second?.key).toBe(first?.key);
    // Changing the code is a new intent: a different key and a fresh quote are required.
    await user.clear(screen.getByLabelText("Coupon code (optional)"));
    await user.type(screen.getByLabelText("Coupon code (optional)"), "SAVE20");
    expect(screen.getByRole("button", { name: "Create payment invoice" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Review price" }));
    await user.click(await screen.findByRole("button", { name: "Create payment invoice" }));
    await waitFor(() => expect(bodies(spy, "/renewals")).toHaveLength(3));
    const third = bodies(spy, "/renewals")[2];
    expect(third?.body).toEqual({ weeks: 2, couponCode: "SAVE20" });
    expect(third?.key).not.toBe(first?.key);
  });

  it("shows a server coupon refusal as a coupon field error and sends no invoice", async () => {
    const user = userEvent.setup();
    const spy = stubFetch((url) => {
      if (url.endsWith("/billing/quotes")) return json(QUOTE);
      if (url.endsWith(`/renewals`)) return failure(409, "COUPON_EXPIRED");
      return failure(404);
    });
    mountPanel(
      <RollingCheckoutPanel intent={{ kind: "renewal", subscriptionId: SUB }} offeredWeeks={[2]} />,
    );
    await user.type(screen.getByLabelText("Coupon code (optional)"), "OLDCODE");
    await user.click(screen.getByRole("button", { name: "Review price" }));
    await user.click(await screen.findByRole("button", { name: "Create payment invoice" }));
    const error = await screen.findByText("This coupon has expired.");
    expect(error).toHaveAttribute("role", "alert");
    expect(screen.getByLabelText("Coupon code (optional)")).toHaveAttribute("aria-invalid", "true");
    expect(bodies(spy, "/payments")).toHaveLength(0);
  });

  it("shows an unknown affiliate code from the server quote as an affiliate field error", async () => {
    const user = userEvent.setup();
    stubFetch((url) =>
      url.endsWith("/billing/quotes") ? failure(400, "AFFILIATE_CODE_INVALID") : failure(404),
    );
    mountPanel(
      <RollingCheckoutPanel intent={{ kind: "purchase", productId: ID(9) }} offeredWeeks={[1]} />,
    );
    await user.type(screen.getByLabelText("Affiliate code (optional)"), "NOSUCHCODE");
    await user.click(screen.getByRole("button", { name: "Review price" }));
    expect(await screen.findByText("This affiliate code is not valid.")).toBeVisible();
    expect(screen.getByLabelText("Affiliate code (optional)")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
  });

  it.each(["PREPARING", "FROZEN"] as const)(
    "offers no checkout and sends nothing while the server capability is %s",
    (phase) => {
      setRollingServerCapabilityForTest({ ...LIVE_CAPABILITY, phase, generation: "0" });
      const spy = stubFetch(() => failure(500));
      mountPanel(
        <RollingCheckoutPanel
          intent={{ kind: "renewal", subscriptionId: SUB }}
          offeredWeeks={[1]}
        />,
      );
      expect(screen.getByText(/Rolling weekly billing is not available yet/)).toBeVisible();
      expect(screen.queryByRole("button", { name: "Review price" })).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Create payment invoice" }),
      ).not.toBeInTheDocument();
      expect(spy).not.toHaveBeenCalled();
    },
  );

  it("gates Funded activation on its own capability boolean", () => {
    setRollingServerCapabilityForTest({ ...LIVE_CAPABILITY, fundedActivation: false });
    stubFetch(() => failure(500));
    mountPanel(
      <RollingCheckoutPanel
        intent={{ kind: "funded-activation", fundedAccountId: ID(5) }}
        offeredWeeks={[1]}
      />,
    );
    expect(screen.getByText(/Rolling weekly billing is not available yet/)).toBeVisible();
  });

  it("keeps code entry behind the capability gate", async () => {
    const user = userEvent.setup();
    stubFetch(() => failure(404));
    mountPanel(
      <RollingCheckoutPanel intent={{ kind: "renewal", subscriptionId: SUB }} offeredWeeks={[1]} />,
    );
    await user.type(screen.getByLabelText("Coupon code (optional)"), "SAVE10");
    await user.click(screen.getByRole("button", { name: "Review price" }));
    expect(await screen.findByText(/Rolling weekly billing is not available yet/)).toBeVisible();
    expect(screen.queryByLabelText("Coupon code (optional)")).not.toBeInTheDocument();
  });
});

function eligibility(overrides: Record<string, unknown> = {}): RollingPayoutEligibility {
  return rollingPayoutEligibilitySchema.parse({
    model: "ROLLING",
    fundedAccountId: ID(5),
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
    eligibleGrossAmount: "1234.56789012".replace("1234.56789012", "1234.56780000"),
    balanceEligible: true,
    requiresFullAmount: true,
    settlementMode: "FULL",
    nextTraderSplitPct: "70.00000000",
    proceedHold: { held: false, payoutId: null, payoutStatus: null, since: null },
    ...overrides,
  });
}

describe("payout request state", () => {
  it("prefills the exact eligible gross and locks it for the first five payouts", () => {
    const state = payoutRequestState(eligibility(), true, false);
    expect(state).toMatchObject({
      canRequest: true,
      prefilledAmount: "1234.56780000",
      amountReadOnly: true,
    });
  });

  it("leaves the amount editable once partial payouts are allowed", () => {
    const state = payoutRequestState(
      eligibility({
        requiresFullAmount: false,
        settlementMode: "PARTIAL",
        paidPayoutCount: 5,
        nextPayoutNumber: 6,
      }),
      true,
      false,
    );
    expect(state).toMatchObject({ canRequest: true, prefilledAmount: null, amountReadOnly: false });
  });

  it.each(["PAID", "REJECTED", "CANCELLED"] as const)(
    "keeps a %s payout Proceed-held and explains it",
    (status) => {
      const state = payoutRequestState(
        eligibility({
          activeHoldReasons: ["PAYOUT_PROCEED_REQUIRED"],
          proceedHold: {
            held: true,
            payoutId: ID(7),
            payoutStatus: status,
            since: "2026-11-05T00:00:00.000Z",
          },
        }),
        true,
        false,
      );
      expect(state.canRequest).toBe(false);
      expect(state.proceedNotice).toContain(status.toLowerCase());
      expect(state.proceedNotice).toContain("Payout status and trading access are separate");
    },
  );

  it("maps server blockers to messages and never invents eligibility", () => {
    const state = payoutRequestState(
      eligibility({ blockers: ["PAYOUT_KYC_REQUIRED"], kycApproved: false }),
      true,
      false,
    );
    expect(state.canRequest).toBe(false);
    expect(state.reason).toMatch(/Identity verification/);
    expect(payoutRequestState(null, true, false).canRequest).toBe(false);
  });
});

function affiliateRead(overrides: Record<string, unknown> = {}): AffiliateOwnRead {
  return affiliateOwnReadSchema.parse({
    asOf: "2026-11-05T12:00:00.000Z",
    currency: "USD",
    codes: [{ code: "ALPHA", status: "ACTIVE" }],
    attribution: null,
    tier: {
      achievedTier: 2,
      lifetimeRenewals: "120",
      nextThreshold: "200",
      currentOrdinaryRate: "15.00000000",
    },
    protectedRates: { firstPurchase: "40.00000000", reactivation: "10.00000000" },
    balance: {
      recognized: "300.00000000",
      available: "150.00000000",
      reserved: "100.00000000",
      paid: "50.00000000",
    },
    withdrawalMinimum: "100.00000000",
    commissions: [],
    withdrawals: [],
    page: 0,
    nextPage: null,
    ...overrides,
  });
}
const withdrawal = (status: string) => ({
  id: ID(7),
  affiliateId: ID(8),
  amount: "100.00000000",
  status,
  destinationNetwork: "TRON_TRC20",
  destinationAsset: "USDT",
  walletHashTail: "abcd1234",
  requestedAt: "2026-11-04T00:00:00.000Z",
  decidedAt: null,
  decidedByAdminId: null,
  decisionReason: null,
  settledAt: null,
  settlementReference: null,
  ledgerTransactionId: null,
  version: 1,
});

describe("rolling affiliate view", () => {
  it("shows the permanent tier, lifetime count and distinct available, reserved and paid", () => {
    render(<RollingAffiliateView data={affiliateRead()} page={0} onPage={() => undefined} />);
    expect(screen.getByText(/Tier 2 of 7 · 120 lifetime renewals/)).toBeVisible();
    expect(screen.getByText(/never resets monthly/)).toBeVisible();
    for (const [label, value] of [
      ["Available", "USD 150.00"],
      ["Reserved", "USD 100.00"],
      ["Paid", "USD 50.00"],
    ] as const) {
      const tile = screen.getByText(label, { selector: "p" }).parentElement!;
      expect(tile).toHaveTextContent(value);
    }
    expect(screen.getByText(/Minimum withdrawal USD 100.00/)).toBeVisible();
    expect(screen.getByText(/any day/)).toBeVisible();
  });

  it("shows the SEND_UNKNOWN safe state and no retry control", () => {
    render(
      <RollingAffiliateView
        data={affiliateRead({ withdrawals: [withdrawal("PAYMENT_UNKNOWN"), withdrawal("PAID")] })}
        page={0}
        onPage={() => undefined}
      />,
    );
    expect(screen.getAllByText(/Do not submit it again/)).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /retry|resend|send/i })).not.toBeInTheDocument();
  });

  it("shows the unavailable state when withdrawals are not registered and does not keep trying", async () => {
    const user = userEvent.setup();
    const spy = stubFetch(() => failure(404));
    render(<RollingAffiliateView data={affiliateRead()} page={0} onPage={() => undefined} />);
    fireEvent.change(screen.getByLabelText("Amount (USD)"), { target: { value: "100" } });
    await user.type(screen.getByLabelText("USDT TRON wallet"), "TWalletAddress123");
    await user.type(screen.getByLabelText("Confirm wallet"), "TWalletAddress123");
    await user.type(screen.getByLabelText("Password", { selector: "input" }), "secret-password");
    await user.click(screen.getByRole("button", { name: "Request withdrawal" }));
    expect(await screen.findByText(/Withdrawal requests are not available yet/)).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Request withdrawal" })).not.toBeInTheDocument(),
    );
    expect(bodies(spy, "/affiliate/withdrawals")[0]?.body["amount"]).toBe("100.00000000");
  });
});

describe("exact amount input", () => {
  it("pads to eight decimals without JavaScript number arithmetic and refuses non-amounts", () => {
    expect(toExactUsdAmount("100")).toBe("100.00000000");
    expect(toExactUsdAmount("99.99")).toBe("99.99000000");
    expect(toExactUsdAmount("0.00000001")).toBe("0.00000001");
    expect(toExactUsdAmount("1e3")).toBeNull();
    expect(toExactUsdAmount("-1")).toBeNull();
    expect(toExactUsdAmount("1.123456789")).toBeNull();
    expect(toExactUsdAmount("")).toBeNull();
  });
});
