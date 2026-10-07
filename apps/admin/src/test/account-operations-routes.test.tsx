import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { AccountDetailRoute } from "../routes/account-detail-route";
import { AccountsRoute } from "../routes/accounts-route";
import { adminAccountDetail } from "../lib/account-operations-api";
import { fail, installFetch, ok } from "./fixtures";

const accountId = "83000000-0000-4000-8000-000000000001";
const ownerId = "83000000-0000-4000-8000-000000000002";
const timestamp = "2026-09-23T08:00:00.000Z";

const account = {
  id: accountId,
  publicAccountId: "PZ-ACCOUNT-8301",
  purpose: "FUNDED",
  status: "ACTIVE",
  currency: "USD",
  startingBalance: "5000.00000000",
  balance: "5125.00000000",
  equitySnapshot: "5110.00000000",
  floatingPnlSnapshot: "-15.00000000",
  realizedPnlSnapshot: "125.00000000",
  usedMarginSnapshot: "20.00000000",
  lockReason: null,
  ruleSnapshotVersion: 4,
  owner: {
    id: ownerId,
    email: "owner@example.test",
    firstName: "Owner",
    lastName: "Example",
    countryCode: "IN",
  },
  createdAt: timestamp,
  updatedAt: timestamp,
  activatedAt: timestamp,
  closedAt: null,
  version: "9",
};

const counts = {
  orders: "1",
  pending_orders: "1",
  positions: "0",
  open_positions: "0",
  executions: "0",
  account_events: "1",
  challenge_attempts: "0",
  funded_instances: "1",
  competition_entries: "0",
  balance_adjustments: "0",
  ledger_entries: "0",
  trading_ideas: "0",
  daily_risk_states: "0",
  drawdown_states: "0",
  news_events: "0",
  risk_breaches: "0",
  risk_warnings: "0",
  payouts: "0",
  kyc_cases: "0",
  governance_requests: "0",
  audit_events: "0",
  outbox_messages: "0",
  idempotency_records: "0",
};

function detail(overrides: Record<string, unknown> = {}) {
  return {
    account,
    counts,
    relations: {
      challenge: null,
      funded: {
        instanceId: "83000000-0000-4000-8000-000000000003",
        instanceNumber: 1,
        instanceStatus: "PENDING_MODE_SELECTION",
        fundedAccountId: "83000000-0000-4000-8000-000000000004",
        publicFundedAccountId: "PZ-FUNDED-8301",
        fundedStatus: "PENDING_MODE_SELECTION",
        mode: null,
      },
      competitions: [],
    },
    risk: { daily: null, drawdown: null, breaches: [], warnings: [] },
    orders: [
      {
        id: "83000000-0000-4000-8000-000000000005",
        type: "LIMIT",
        side: "BUY",
        symbol: "EURUSD",
        requestedVolume: "0.10000000",
        requestedPrice: "1.10000000",
        status: "PENDING",
        createdAt: timestamp,
      },
    ],
    positions: [],
    executions: [],
    events: [
      {
        id: "83000000-0000-4000-8000-000000000006",
        sequence: "1",
        type: "ACCOUNT_ACTIVATED",
        occurredAt: timestamp,
      },
    ],
    audit: [],
    limits: { orders: 50 },
    ...overrides,
  };
}

function renderRoute(path: string, routePath: string, element: React.ReactNode) {
  render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path={routePath} element={element} />
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}

function requestBody(init: RequestInit): Record<string, unknown> {
  if (typeof init.body !== "string") throw new Error("Expected a JSON request body");
  return JSON.parse(init.body) as Record<string, unknown>;
}

describe("Admin account operations routes", () => {
  it("renders a real server-backed account page and preserves filters in the request", async () => {
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith("/accounts"))
        return ok({
          items: [
            { ...account, activity: { openPositions: "0", pendingOrders: "1", executions: "0" } },
          ],
          pagination: { limit: 50, offset: 0, hasMore: false },
        });
      return fail(404, "NOT_FOUND", "Not found");
    });
    renderRoute("/accounts?purpose=FUNDED&status=ACTIVE", "/accounts", <AccountsRoute />);

    expect(await screen.findByRole("link", { name: "PZ-ACCOUNT-8301" })).toHaveAttribute(
      "href",
      `/accounts/${accountId}`,
    );
    expect(screen.getByText(/USD 5125\.00000000/)).toBeInTheDocument();
    const request = calls.find(({ url }) => url.pathname.endsWith("/accounts"));
    expect(request?.url.searchParams.get("purpose")).toBe("FUNDED");
    expect(request?.url.searchParams.get("status")).toBe("ACTIVE");
  });

  it("accepts a funded account whose mode is not selected and runs only an audited preview", async () => {
    document.cookie = "pf_csrf=account-preview-proof";
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith(`/accounts/${accountId}/deletion-preview`))
        return ok({
          entity: {
            type: "TRADING_ACCOUNT",
            id: accountId,
            publicAccountId: account.publicAccountId,
            status: "ACTIVE",
            version: "9",
          },
          canHardDelete: false,
          hardDeleteAllowed: false,
          blockingDependencies: [
            { key: "orders", label: "Orders", category: "TRADING_HISTORY", count: "1" },
          ],
          financialHistory: false,
          tradingHistory: true,
          auditHistory: true,
          openTradingState: true,
          alternativeAction: "DENIED",
          recommendedAction: "DENIED",
          executionSupported: false,
          executionRequirements: {
            role: "SUPER_ADMIN",
            reauthentication: true,
            reason: true,
            typedConfirmation: account.publicAccountId,
            audit: true,
          },
          previewOnly: true,
          asOf: timestamp,
        });
      if (url.pathname.endsWith(`/accounts/${accountId}`)) return ok(detail());
      return fail(404, "NOT_FOUND", "Not found");
    });
    renderRoute(`/accounts/${accountId}`, "/accounts/:id", <AccountDetailRoute />);

    expect(
      await screen.findByRole("heading", { name: account.publicAccountId }),
    ).toBeInTheDocument();
    const modeFact = screen.getByText("Funded mode").parentElement;
    expect(modeFact).not.toBeNull();
    expect(within(modeFact!).getByText("Not available")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^delete/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Assess deletion safety" }));
    fireEvent.change(screen.getByLabelText(/Reason/), {
      target: { value: "Review account retention dependencies" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Run safety preview" }));

    expect(await screen.findByText("Deletion safety preview")).toBeInTheDocument();
    expect(screen.getByText("DENIED")).toBeInTheDocument();
    expect(screen.getByText(/does not authorize or execute deletion/i)).toBeInTheDocument();
    const previewCall = calls.find(({ url }) =>
      url.pathname.endsWith(`/accounts/${accountId}/deletion-preview`),
    );
    expect(previewCall?.init.method).toBe("POST");
    expect(requestBody(previewCall!.init)).toEqual({
      reason: "Review account retention dependencies",
    });
    expect((previewCall!.init.headers as Headers).get("x-csrf-token")).toBe(
      "account-preview-proof",
    );
  });

  it("fails the response contract when any required dependency count is absent", async () => {
    const partialCounts = Object.fromEntries(
      Object.entries(counts).filter(([key]) => key !== "risk_breaches"),
    );
    installFetch((url) => {
      if (url.pathname.endsWith(`/accounts/${accountId}`))
        return ok(detail({ counts: partialCounts }));
      return fail(404, "NOT_FOUND", "Not found");
    });
    await expect(adminAccountDetail(accountId)).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });
  it("requires a reason, keeps a command key on error retry and refreshes authoritative status", async () => {
    document.cookie = "pf_csrf=account-lock-proof";
    let attempts = 0;
    let locked = false;
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith("/lock")) {
        attempts++;
        if (attempts === 1) return fail(503, "UNAVAILABLE", "Try again");
        locked = true;
        return ok({ accountId, status: "LOCKED", version: "10" });
      }
      return ok(
        detail({
          account: {
            ...account,
            status: locked ? "LOCKED" : "ACTIVE",
            lockReason: locked ? "ADMIN_LOCK:Review requested" : null,
          },
          purchasedRules: {
            accountSize: "5000.00000000",
            product: "UNIVERSAL",
            productVersion: null,
            ruleVersion: 1,
            profitTarget: null,
            dailyDrawdown: "2.00000000",
            maxDrawdown: "2.00000000",
            consistency: null,
          },
        }),
      );
    });
    renderRoute(`/accounts/${accountId}`, "/accounts/:id", <AccountDetailRoute />);
    fireEvent.click(await screen.findByRole("button", { name: "Lock account" }));
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "no" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm lock" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("3 and 2000");
    expect(attempts).toBe(0);
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "Review requested" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm lock" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again");
    fireEvent.click(screen.getByRole("button", { name: "Confirm lock" }));
    expect(await screen.findByRole("button", { name: "Unlock account" })).toBeInTheDocument();
    const commands = calls.filter(({ url }) => url.pathname.endsWith("/lock"));
    expect(requestBody(commands[0]!.init)).toEqual(requestBody(commands[1]!.init));
    expect(screen.getByText("Purchased rules")).toBeInTheDocument();
  });
});
