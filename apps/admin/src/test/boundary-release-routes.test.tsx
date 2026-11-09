import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { AccountDetailRoute } from "../routes/account-detail-route";
import { bodyOf } from "./phase-history-fixtures";
import { fail, installFetch, ok, type Handler } from "./fixtures";

const accountId = "84000000-0000-4000-8000-000000000001";
const ownerId = "84000000-0000-4000-8000-000000000002";
const challengeId = "84000000-0000-4000-8000-000000000003";
const captureId = "84000000-0000-4000-8000-000000000004";
const fenceId = "84000000-0000-4000-8000-000000000005";
const releaseId = "84000000-0000-4000-8000-000000000006";
const auditId = "84000000-0000-4000-8000-000000000007";
const stateId = "84000000-0000-4000-8000-000000000008";
const timestamp = "2026-11-07T08:00:00.000Z";

const counts = Object.fromEntries(
  [
    "orders",
    "pending_orders",
    "positions",
    "open_positions",
    "executions",
    "account_events",
    "challenge_attempts",
    "funded_instances",
    "competition_entries",
    "balance_adjustments",
    "ledger_entries",
    "trading_ideas",
    "daily_risk_states",
    "drawdown_states",
    "news_events",
    "risk_breaches",
    "risk_warnings",
    "payouts",
    "kyc_cases",
    "governance_requests",
    "audit_events",
    "outbox_messages",
    "idempotency_records",
  ].map((key) => [key, "0"]),
);
const detail = {
  account: {
    id: accountId,
    publicAccountId: "2S-00500",
    purpose: "CHALLENGE",
    status: "LOCKED",
    currency: "USD",
    startingBalance: "10000.00000000",
    balance: "10000.00000000",
    equitySnapshot: "10000.00000000",
    floatingPnlSnapshot: "0.00000000",
    realizedPnlSnapshot: "0.00000000",
    usedMarginSnapshot: "0.00000000",
    lockReason: "RISK_BOUNDARY_BLOCKED",
    ruleSnapshotVersion: 4,
    owner: {
      id: ownerId,
      email: "owner@example.test",
      firstName: null,
      lastName: null,
      countryCode: null,
    },
    createdAt: timestamp,
    updatedAt: timestamp,
    activatedAt: timestamp,
    closedAt: null,
    version: "9",
  },
  counts,
  relations: {
    challenge: {
      challengeId,
      challengeStatus: "ACTIVE",
      phaseNumber: 1,
      attemptNumber: 2,
      attemptStatus: "ACTIVE",
    },
    funded: null,
    competitions: [],
  },
  risk: {
    daily: {
      brokerTradingDay: "2026-11-07",
      referenceBalance: "10000.00000000",
      referenceEquity: "10000.00000000",
      dailyFloor: "9800.00000000",
      dailyReference: "10000.00000000",
      referenceSource: "EOD",
      capturedAt: timestamp,
      ruleSnapshotVersion: 4,
    },
    drawdown: null,
    breaches: [],
    warnings: [],
  },
  orders: [],
  positions: [],
  executions: [],
  events: [],
  audit: [],
  limits: { orders: 50 },
};
const lifecycle = {
  model: "ROLLING",
  lifecycle: {
    accountId,
    lifecycleId: stateId,
    version: "12",
    serverNow: "2026-11-08T10:00:00.000Z",
    activatedAt: timestamp,
    state: "OPEN",
    subscription: {
      id: null,
      paidThrough: null,
      unpaidTerminationAt: null,
      coverage: "ACTIVE",
      weeklyPrice: null,
      currency: "USD",
      purchasableWeeks: [],
      canRenew: false,
      blockedReasons: [],
    },
    inactivity: {
      lastQualifyingActivityAt: null,
      lastQualifyingActivityKind: null,
      deadlineAt: null,
      durationSeconds: 864000,
    },
    holds: [],
    liquidation: { required: false, state: null, reason: null },
    permissions: { canOpenExposure: true, canRequestPayout: false },
    terminal: null,
  },
};
const exposedCaptureId = "84000000-0000-4000-8000-000000000009";
const boundaryDays = {
  accountId,
  asOf: "2026-11-08T10:00:00.000Z",
  days: [
    {
      day: "2026-11-07",
      state: "BLOCKED",
      captureId,
      expectedFenceId: fenceId,
      evidence: "FLAT",
      blockedReason: "RISK_BOUNDARY_BLOCKED",
      capturedOpenPositions: 0,
      closedBalance: "10000.00000000",
      capturedAt: timestamp,
      releasable: true,
      releaseReason: "FLAT_EVIDENCE_VERIFIED",
      release: null,
    },
    {
      day: "2026-11-06",
      state: "BLOCKED",
      captureId: exposedCaptureId,
      expectedFenceId: "84000000-0000-4000-8000-00000000000a",
      evidence: "EXPOSED",
      blockedReason: "RISK_BOUNDARY_BLOCKED",
      capturedOpenPositions: 2,
      closedBalance: "9950.00000000",
      capturedAt: timestamp,
      releasable: false,
      releaseReason: "EXPOSED_PROOF_UNAVAILABLE",
      release: null,
    },
    {
      day: "2026-11-05",
      state: "RELEASED",
      captureId: null,
      expectedFenceId: null,
      evidence: "FLAT",
      blockedReason: null,
      capturedOpenPositions: 0,
      closedBalance: "10000.00000000",
      capturedAt: timestamp,
      releasable: false,
      releaseReason: "ALREADY_RELEASED",
      release: {
        releaseId: "84000000-0000-4000-8000-00000000000b",
        adminId: ownerId,
        auditEventId: "84000000-0000-4000-8000-00000000000c",
        createdAt: timestamp,
      },
    },
  ],
};
const released = {
  releaseId,
  tradingAccountId: accountId,
  brokerTradingDay: "2026-11-07",
  evidenceCaptureId: captureId,
  dailyRiskStateId: stateId,
  auditEventId: auditId,
  evidence: "VERIFIED_FLAT",
  createdAt: "2026-11-08T10:01:00.000Z",
  replayed: false,
};

function open() {
  render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/accounts/${accountId}`]}>
          <Routes>
            <Route path="/accounts/:id" element={<AccountDetailRoute />} />
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}
function serve(
  extra: Handler,
  lifecycleResponse: () => Response = () => ok(lifecycle),
  boundaryResponse: () => Response = () => ok(boundaryDays),
) {
  return installFetch((url, init) => {
    const handled = extra(url, init);
    if (url.pathname.endsWith("/auth/reauth"))
      return ok({ reauthenticated: true, scope: "RISK_BOUNDARY_DAY_RELEASE", proof: "proof-1" });
    if (handled !== undefined) return handled;
    if (url.pathname.endsWith("/lifecycle")) return lifecycleResponse();
    if (url.pathname.endsWith("/boundary-days")) return boundaryResponse();
    return ok(detail);
  });
}
const none: Handler = () => undefined as unknown as Response;
async function fill() {
  fireEvent.click(await screen.findByRole("radio", { name: "Select 2026-11-07" }));
}
function confirmDialog(reason: string) {
  const dialog = screen.getByRole("alertdialog");
  fireEvent.change(within(dialog).getByLabelText("Reason"), { target: { value: reason } });
  fireEvent.change(within(dialog).getByLabelText("Admin password"), {
    target: { value: "secret-pass" },
  });
  fireEvent.change(within(dialog).getByLabelText("Authenticator code"), {
    target: { value: "123456" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Release day" }));
}

describe("Admin account boundary-day release and evidence cards", () => {
  it("states the flat-only limitation, offers no number or id field and links the reviewed adjustment", async () => {
    serve(none);
    open();
    expect(
      await screen.findByText(/Only a verified flat capture can be released here/),
    ).toBeVisible();
    expect(screen.getByText(/not full boundary-day acceptance/)).toBeVisible();
    // Ids come from the server read: no typed identifier, day or amount field exists.
    await screen.findByRole("radio", { name: "Select 2026-11-07" });
    expect(screen.queryByLabelText("Evidence capture ID")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Expected fence ID")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Broker trading day")).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/equity|floor|balance|reference/i)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Reviewed balance adjustment/ })).toHaveAttribute(
      "href",
      "/operations/break-glass/balance",
    );
    expect(screen.getByRole("link", { name: /Evaluation journey/ })).toHaveAttribute(
      "href",
      `/traders/${ownerId}/evaluations/${challengeId}`,
    );
    expect(screen.getByText("Lifecycle version (fence)")).toBeVisible();
    expect(screen.getByRole("button", { name: "Release blocked day" })).toBeDisabled();
  });
  it("lists the account's boundary days from the server read and shows why a day is not releasable", async () => {
    const { calls } = serve(none);
    open();
    const flat = await screen.findByRole("radio", { name: "Select 2026-11-07" });
    expect(flat).toBeEnabled();
    const exposed = screen.getByRole("radio", { name: "Select 2026-11-06" });
    expect(exposed).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Select 2026-11-05" })).toBeDisabled();
    expect(screen.getByText(/open exposure and no reviewed server calculation/)).toBeVisible();
    expect(screen.getByText(/Already released/)).toBeVisible();
    expect(screen.getByText("9950.00000000 USD")).toBeVisible();
    fireEvent.click(exposed);
    expect(screen.getByRole("button", { name: "Release blocked day" })).toBeDisabled();
    fireEvent.click(flat);
    expect(screen.getByRole("button", { name: "Release blocked day" })).toBeEnabled();
    expect(screen.getByText(captureId)).toBeVisible();
    expect(screen.getByText(fenceId)).toBeVisible();
    expect(
      calls.some(
        (call) => call.url.pathname === `/api/v1/admin/accounts/${accountId}/boundary-days`,
      ),
    ).toBe(true);
    expect(calls.some((call) => call.url.pathname.endsWith("/release"))).toBe(false);
  });
  it("keeps an exposed day unselectable and sends nothing", async () => {
    const { calls } = serve(none);
    open();
    fireEvent.click(await screen.findByRole("radio", { name: "Select 2026-11-06" }));
    fireEvent.click(screen.getByRole("button", { name: "Release blocked day" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(calls.some((call) => call.url.pathname.endsWith("/release"))).toBe(false);
  });
  it("shows a failed boundary-day read as unavailable, never as an empty list", async () => {
    serve(none, undefined, () => fail(403, "ADMIN_PERMISSION_DENIED", "No boundary access"));
    open();
    expect(await screen.findByText("Not permitted")).toBeVisible();
    expect(screen.queryByText("No boundary days")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Release blocked day" })).toBeDisabled();
  });
  it("says so when the account has no boundary-day evidence", async () => {
    serve(none, undefined, () => ok({ ...boundaryDays, days: [] }));
    open();
    expect(await screen.findByText("No boundary days")).toBeVisible();
  });
  it("releases with reauth proof, version fences and a stable idempotency body", async () => {
    document.cookie = "pf_csrf=boundary-proof";
    const { calls } = serve((url) =>
      url.pathname.endsWith("/boundary-days/2026-11-07/release")
        ? ok(released)
        : (undefined as never),
    );
    open();
    await fill();
    fireEvent.click(screen.getByRole("button", { name: "Release blocked day" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent(/lifecycle version 12/);
    confirmDialog("Flat capture verified by evidence");
    expect(await screen.findByText(/Boundary day 2026-11-07 released/)).toBeVisible();
    const post = calls.find((call) => call.url.pathname.endsWith("/release"));
    expect(post?.url.pathname).toBe(
      `/api/v1/admin/accounts/${accountId}/boundary-days/2026-11-07/release`,
    );
    const headers = new Headers(post?.init.headers);
    expect(headers.get("x-admin-reauth-proof")).toBe("proof-1");
    expect(headers.get("x-csrf-token")).toBe("boundary-proof");
    const body = bodyOf(post?.init);
    expect(body).toMatchObject({
      captureId,
      expectedFenceId: fenceId,
      expectedLifecycleVersion: "12",
      reason: "Flat capture verified by evidence",
    });
    expect(typeof body["idempotencyKey"]).toBe("string");
    expect(Object.keys(body).sort()).toEqual(
      [
        "captureId",
        "expectedFenceId",
        "expectedLifecycleVersion",
        "idempotencyKey",
        "reason",
      ].sort(),
    );
  });
  it("retries an unknown outcome with the identical key and shows a refusal as unchanged restriction", async () => {
    let attempt = 0;
    const { calls } = serve((url) => {
      if (!url.pathname.endsWith("/release")) return undefined as never;
      attempt += 1;
      if (attempt === 1) return fail(503, "UNAVAILABLE", "Try again");
      if (attempt === 2) return ok(released);
      return fail(409, "BOUNDARY_RELEASE_STALE_FENCE", "Fence moved");
    });
    open();
    await fill();
    fireEvent.click(screen.getByRole("button", { name: "Release blocked day" }));
    confirmDialog("Same reason");
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again");
    confirmDialog("Same reason");
    await screen.findByText(/Boundary day 2026-11-07 released/);
    const keys = calls
      .filter((call) => call.url.pathname.endsWith("/release"))
      .map((call) => (bodyOf(call.init) as { idempotencyKey: string }).idempotencyKey);
    expect(keys[0]).toBe(keys[1]);
    await fill();
    fireEvent.click(await screen.findByRole("button", { name: "Release blocked day" }));
    confirmDialog("Another reason");
    expect(await screen.findByText("Stale version")).toBeVisible();
    expect(screen.getByText(/the restriction is unchanged/)).toBeVisible();
  });
  it("sends no lifecycle fence for a legacy account and says why", async () => {
    const { calls } = serve(
      (url) => (url.pathname.endsWith("/release") ? ok(released) : (undefined as never)),
      () => ok({ model: "LEGACY", lifecycle: null }),
    );
    open();
    await fill();
    expect(
      await screen.findByText(/Account model LEGACY; no lifecycle fence applies/),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Release blocked day" }));
    confirmDialog("Legacy flat capture");
    await screen.findByText(/Boundary day 2026-11-07 released/);
    const body = bodyOf(calls.find((call) => call.url.pathname.endsWith("/release"))?.init);
    expect(body).not.toHaveProperty("expectedLifecycleVersion");
  });
  it("keeps the page usable when the lifecycle read is forbidden", async () => {
    serve(none, () => fail(403, "ADMIN_PERMISSION_DENIED", "No lifecycle access"));
    open();
    expect(await screen.findByText("Lifecycle unavailable")).toBeVisible();
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: "Select 2026-11-07" })).toBeVisible(),
    );
  });
});
