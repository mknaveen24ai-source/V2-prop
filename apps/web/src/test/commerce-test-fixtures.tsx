import { render, type RenderResult } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { vi } from "vitest";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { ThemeProvider } from "@propfirm/ui/theme";
import { ChallengeCatalogRoute } from "../routes/challenge-catalog-route";
import { WeeklyCheckoutRoute as ChallengeCheckoutRoute } from "../routes/weekly-checkout-route";
import { PaymentStatusRoute } from "../routes/payment-status-route";
import { FundedRoute } from "../routes/funded-route";
import { PayoutsRoute } from "../routes/payouts-route";

export const PRODUCT_ID = "77d335d7-2502-43e7-9df9-cba98779e63b";
export const CHECKOUT_ID = "36000000-0000-4000-8000-00000000000a";
export const INTERNAL_CHECKOUT_ID = "36000000-0000-4000-8000-00000000000c";
export const ORDER_ID = "46000000-0000-4000-8000-000000000001";
export const PUBLIC_ORDER_ID = "ORDER-1042";
export const PAYMENT_ID = "payment-public-1042";

export const trader = Object.freeze({
  displayNumber: "1042",
  email: "avery@example.test",
  status: "ACTIVE",
  profile: {
    firstName: "Avery",
    lastName: "Stone",
    countryCode: "IN",
  },
  accountSummary: {
    tradingAccounts: 2,
    activeChallenges: 1,
    fundedAccounts: 0,
    openSupportTickets: 1,
  },
});

export const product = Object.freeze({
  id: PRODUCT_ID,
  model: "PROP_VENTURAS_ONE_STEP",
  modelId: "PROP_VENTURAS_ONE_STEP",
  modelName: "Prop Venturas One-Step",
  structuralType: "ONE_STEP",
  billingFrequency: "WEEKLY",
  productVersion: 3,
  accountSize: "10000.00000000",
  basePrice: "9.00000000",
  currency: "USD",
  dailyLossPercent: "2.00000000",
  maxDrawdownPercent: "4.00000000",
  consistencyPercent: "35.00000000",
  phaseDurationDays: null,
  phases: [{ phase: 1, profitTargetPercent: "12.00000000" }],
  active: true,
});

export const order = Object.freeze({
  id: ORDER_ID,
  publicOrderId: PUBLIC_ORDER_ID,
  checkoutId: INTERNAL_CHECKOUT_ID,
  publicCheckoutId: CHECKOUT_ID,
  challengeProductId: PRODUCT_ID,
  status: "AWAITING_PAYMENT",
  baseAmount: "20.00000000",
  discountAmount: "0.00000000",
  finalAmount: "20.00000000",
  currency: "USD",
  quantity: 1,
  createdAt: "2026-09-15T12:00:00.000Z",
  completedAt: null,
});

export const orderCreation = Object.freeze({
  checkoutId: INTERNAL_CHECKOUT_ID,
  publicCheckoutId: CHECKOUT_ID,
  status: "AWAITING_PAYMENT",
  quantity: 1,
  unitBaseAmount: "20.00000000",
  unitDiscountAmount: "0.00000000",
  unitFinalAmount: "20.00000000",
  totalBaseAmount: "20.00000000",
  totalDiscountAmount: "0.00000000",
  totalFinalAmount: "20.00000000",
  currency: "USD",
  promotionType: "NONE",
  orders: [{ orderId: ORDER_ID, publicOrderId: PUBLIC_ORDER_ID }],
  orderId: ORDER_ID,
  publicOrderId: PUBLIC_ORDER_ID,
  baseAmount: "20.00000000",
  discountAmount: "0.00000000",
  finalAmount: "20.00000000",
});

export function payment(status = "AWAITING_PAYMENT") {
  return {
    paymentId: PAYMENT_ID,
    checkoutId: CHECKOUT_ID,
    status,
    provider: "NOWPAYMENTS",
    asset: "CRYPTO",
    network: "NOWPAYMENTS_HOSTED",
    providerStatus: status === "CONFIRMED" ? "completed" : "new",
    checkoutLink: "https://nowpayments.io/payment/?iid=4000000001",
    expiresAt: "2026-09-15T13:00:00.000Z",
  };
}

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(body), { ...init, headers });
}

export function success(data: unknown): Response {
  return jsonResponse({ data, meta: { requestId: "commerce-test" } });
}

export function failure(status: number, code: string, message = "Request failed"): Response {
  return jsonResponse(
    { error: { code, message }, meta: { requestId: "commerce-error" } },
    { status },
  );
}

type MockRoute = Response | ((input: RequestInfo | URL, init?: RequestInit) => Promise<Response>);

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function cloneRoute(route: Response): Response {
  return route.clone();
}

export function installCommerceFetch(overrides: Readonly<Record<string, MockRoute>> = {}) {
  const routes: Record<string, MockRoute> = {
    "GET /api/v1/me": success(trader),
    "GET /api/v1/billing/dashboard": success({
      asOf: "2026-10-17T12:00:00Z",
      paymentWindowOpen: true,
      nextPaymentWindow: { start: "2026-10-17T00:00:00Z", end: "2026-10-19T00:00:00Z" },
      nextEligibleWeek: "2026-10-19T00:00:00Z",
      subscriptions: [],
      payments: [],
    }),
    "GET /api/v1/challenge-products": success([product]),
    ["GET /api/v1/challenge-products/" + PRODUCT_ID]: success(product),
    ["GET /api/v1/challenge-orders/" + PUBLIC_ORDER_ID]: success(order),
    "GET /api/v1/challenge-orders": success([order]),
    ["GET /api/v1/challenge-checkouts/" + CHECKOUT_ID + "/payment"]: failure(
      404,
      "PAYMENT_NOT_FOUND",
    ),
    "POST /api/v1/challenge-orders": success(orderCreation),
    ...overrides,
  };

  const fetchSpy = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
    const url = new URL(requestUrl(input), "https://web.example.test");
    const method = init?.method ?? "GET";
    const route = routes[method + " " + url.pathname];
    if (route === undefined) throw new Error("Unmocked request: " + method + " " + url.pathname);
    return route instanceof Response ? cloneRoute(route) : route(input, init);
  });
  vi.stubGlobal("fetch", fetchSpy);
  return fetchSpy;
}

function CommerceRoutes(): ReactElement {
  return (
    <Routes>
      <Route path="/app" element={<h1>Trader dashboard destination</h1>} />
      <Route path="/app/challenges" element={<ChallengeCatalogRoute />} />
      <Route path="/app/challenges/:productId/checkout" element={<ChallengeCheckoutRoute />} />
      <Route path="/app/checkouts/:checkoutId" element={<PaymentStatusRoute />} />
      <Route path="/app/funded" element={<FundedRoute />} />
      <Route path="/app/payouts" element={<PayoutsRoute />} />
      <Route path="/login" element={<h1>Login destination</h1>} />
      <Route path="/" element={<h1 id="support">Support destination</h1>} />
    </Routes>
  );
}

export function renderCommerceRoute(initialEntry: string): RenderResult {
  return render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[initialEntry]}>
          <CommerceRoutes />
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}
