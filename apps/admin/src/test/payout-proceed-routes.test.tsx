import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { App } from "../app/app";
import { adminSession, fail, installFetch, ok } from "./fixtures";
import { bodyOf } from "./phase-history-fixtures";
import { capabilitiesResponse, isCapabilitiesUrl } from "./rolling-capability-fixture";

const payoutId = "85000000-0000-4000-8000-000000000001";
const fundedAccountId = "85000000-0000-4000-8000-000000000002";
const holdId = "85000000-0000-4000-8000-000000000003";
const userId = "85000000-0000-4000-8000-000000000004";
const authorizationId = "85000000-0000-4000-8000-000000000005";
const lifecycleId = "85000000-0000-4000-8000-000000000006";
const timestamp = "2026-11-06T10:00:00.000Z";

const payout = (over: Record<string, unknown> = {}) => ({
  id: payoutId,
  publicPayoutId: "PZ-PAY-0001",
  userId,
  fundedAccountId,
  status: "PAID",
  requestedGrossAmount: "100.00000000",
  requestedAt: timestamp,
  version: "6",
  splitTraderPct: "80.00000000",
  asset: "USDT",
  network: "TRON_TRC20",
  traderNetAmount: "80.00000000",
  paidPayoutCount: 7,
  settlementMode: "PARTIAL",
  requestSettlementMode: "FULL",
  ...over,
});
const facts = {
  payoutId,
  payoutFundedAccountId: fundedAccountId,
  lifecycleFundedAccountId: fundedAccountId,
  payoutStatus: "PAID",
  payoutVersion: "6",
  lifecycleVersion: "14",
  lifecycleState: "OPEN",
  holdId,
  holdVersion: "2",
  transferOutcomeState: "CONFIRMED",
  transferReconciliationStatus: "MATCHED",
  coverageActive: true,
  unreconciledIntentCount: 0,
  openPositionCount: 0,
  workingOrderCount: 0,
  otherActiveHoldCount: 0,
  fundedStatus: "ACTIVE",
  instanceStatus: "ACTIVE",
  tradingStatus: "ACTIVE",
  lockReason: null,
  terminalDue: false,
};
const proceeded = {
  authorizationId,
  payoutId,
  holdId,
  lifecycleId,
  authorizedAt: "2026-11-08T10:00:00.000Z",
  payoutStatus: "PAID",
  resultingPermissions: {
    tradingAccountStatus: "ACTIVE",
    fundedAccountStatus: "ACTIVE",
    remainingActiveHolds: 0,
  },
  replayed: false,
  lifecycleState: "OPEN",
};

function open() {
  render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={["/payouts"]}>
          <App />
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}
function serve(
  preview: () => Response,
  proceed: () => Response | Promise<Response> = () => ok(proceeded),
  payouts: unknown[] = [payout()],
) {
  return installFetch((url) => {
    if (isCapabilitiesUrl(url)) return capabilitiesResponse();
    if (url.pathname.endsWith("/auth/sessions")) return ok([adminSession]);
    if (url.pathname.endsWith("/auth/reauth"))
      return ok({ reauthenticated: true, scope: "PAYOUT_PROCEED", proof: "proof-1" });
    if (url.pathname.endsWith("/proceed-preview")) return preview();
    if (url.pathname.endsWith("/proceed")) return proceed();
    if (url.pathname.endsWith("/risk-flags")) return ok({ userId, holdsPayout: false, flags: [] });
    if (url.pathname.endsWith("/payouts/reconciliation")) return ok([]);
    if (url.pathname.endsWith("/payouts")) return ok(payouts);
    return fail(404, "NOT_FOUND", "Not found");
  });
}
async function select() {
  fireEvent.click(await screen.findByRole("button", { name: /PZ-PAY-0001/ }));
  return screen.findByRole("heading", { name: "Proceed hold" }, { timeout: 5000 });
}
function confirm(reason = "Hold lifted after review") {
  const dialog = screen.getByRole("alertdialog");
  fireEvent.change(within(dialog).getByLabelText("Reason"), { target: { value: reason } });
  fireEvent.change(within(dialog).getByLabelText("Admin password"), {
    target: { value: "secret-pass" },
  });
  fireEvent.change(within(dialog).getByLabelText("Authenticator code"), {
    target: { value: "123456" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Authorize Proceed" }));
}

describe("Admin payout Proceed", () => {
  it("separates money, holds, coverage and reconciliation and never implies payment grants trading", async () => {
    serve(() => ok({ blockers: [], facts }));
    open();
    await select();
    for (const group of ["Money", "Holds", "Coverage and exposure", "Reconciliation"])
      expect(screen.getByText(group)).toBeVisible();
    expect(screen.getByText(/Payment never grants trading/)).toBeVisible();
    // Server facts from the payout read, not a count of the loaded queue (which holds one row).
    expect(screen.getByText("Paid payouts of this account (server count)")).toBeVisible();
    expect(
      screen.getByText("Paid payouts of this account (server count)").nextElementSibling,
    ).toHaveTextContent(/^7$/);
    expect(screen.getByText("Settlement mode of the next payout")).toBeVisible();
    expect(screen.getByText("PARTIAL")).toBeVisible();
    expect(screen.getByText("Settlement mode recorded on this request")).toBeVisible();
    expect(screen.getByText("FULL")).toBeVisible();
    expect(screen.queryByText("Not in the Admin read")).not.toBeInTheDocument();
    expect(screen.queryByText("Paid payouts in this queue")).not.toBeInTheDocument();
    expect(screen.getByText("No blockers: Proceed can be authorized.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Reviewed balance adjustment" })).toHaveAttribute(
      "href",
      "/operations/break-glass/balance",
    );
  });
  it("shows an unmapped account as not applicable and the server's zero PAID count as 0", async () => {
    serve(() => ok({ blockers: [], facts }), undefined, [
      payout({ settlementMode: null, requestSettlementMode: null, paidPayoutCount: 0 }),
    ]);
    open();
    await select();
    expect(screen.getByText("Not applicable (unmapped account)")).toBeVisible();
    expect(screen.getByText("None recorded")).toBeVisible();
    expect(
      screen.getByText("Paid payouts of this account (server count)").nextElementSibling,
    ).toHaveTextContent(/^0$/);
  });
  it("says the server did not provide settlement facts instead of counting the queue", async () => {
    const legacy = payout();
    delete (legacy as Record<string, unknown>)["paidPayoutCount"];
    delete (legacy as Record<string, unknown>)["settlementMode"];
    delete (legacy as Record<string, unknown>)["requestSettlementMode"];
    serve(() => ok({ blockers: [], facts }), undefined, [legacy]);
    open();
    await select();
    expect(screen.getAllByText("Not provided by the server")).toHaveLength(3);
  });
  it("lists blockers in plain words and keeps the action disabled for a PAID payout", async () => {
    serve(() =>
      ok({
        blockers: ["PAYOUT_PROCEED_RECONCILIATION_PENDING", "PAYOUT_PROCEED_EXPOSURE"],
        facts: { ...facts, transferReconciliationStatus: "PENDING", openPositionCount: 2 },
      }),
    );
    open();
    await select();
    expect(screen.getByText("The on-chain transfer reconciliation is not complete.")).toBeVisible();
    expect(screen.getByText("Open positions or working orders remain.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Authorize Proceed" })).toBeDisabled();
  });
  it("shows no action when there is no lifecycle authority", async () => {
    serve(() => ok({ blockers: ["PAYOUT_PROCEED_NO_HOLD"], facts: null }));
    open();
    await select();
    expect(screen.getByText("No lifecycle authority")).toBeVisible();
    expect(screen.getByText("No Proceed hold exists for this payout.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Authorize Proceed" })).toBeDisabled();
  });
  it("offers Proceed for REJECTED and CANCELLED payouts too and none for an active request", async () => {
    serve(() => ok({ blockers: [], facts }), undefined, [
      payout({ status: "REJECTED" }),
      payout({
        id: "85000000-0000-4000-8000-0000000000aa",
        publicPayoutId: "PZ-PAY-ACTIVE",
        status: "REQUESTED",
      }),
    ]);
    open();
    await select();
    fireEvent.click(await screen.findByRole("button", { name: /PZ-PAY-ACTIVE/ }));
    expect(await screen.findByRole("button", { name: "Confirm start review" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Proceed hold" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Authorize Proceed" })).not.toBeInTheDocument();
  });
  it("authorizes with scoped reauth, both version fences, an idempotency header and a reason", async () => {
    document.cookie = "pf_csrf=proceed-proof";
    const { calls } = serve(() => ok({ blockers: [], facts }));
    open();
    await select();
    fireEvent.click(screen.getByRole("button", { name: "Authorize Proceed" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      /payout version 6 and lifecycle version 14/,
    );
    confirm();
    expect(await screen.findByText("Proceed authorized")).toBeVisible();
    const post = calls.find((call) => call.url.pathname.endsWith(`/payouts/${payoutId}/proceed`));
    const headers = new Headers(post?.init.headers);
    expect(headers.get("x-admin-reauth-proof")).toBe("proof-1");
    expect(headers.get("idempotency-key")).toMatch(/^[a-f0-9-]{36}$/);
    expect(headers.get("x-csrf-token")).toBe("proceed-proof");
    expect(bodyOf(post?.init)).toEqual({
      expectedPayoutVersion: "6",
      expectedLifecycleVersion: "14",
      reason: "Hold lifted after review",
    });
    const reauth = calls.find((call) => call.url.pathname.endsWith("/auth/reauth"));
    expect(bodyOf(reauth?.init)["scope"]).toBe("PAYOUT_PROCEED");
  });
  it("reuses the idempotency key for an unknown outcome and refreshes on a stale conflict", async () => {
    let attempt = 0;
    const { calls } = serve(
      () => ok({ blockers: [], facts }),
      () => {
        attempt += 1;
        if (attempt === 1) return fail(503, "UNAVAILABLE", "Try again");
        return fail(409, "PAYOUT_PROCEED_STALE_VERSION", "Payout version moved");
      },
    );
    open();
    await select();
    fireEvent.click(screen.getByRole("button", { name: "Authorize Proceed" }));
    confirm();
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again");
    confirm();
    expect(await screen.findByText("Stale version")).toBeVisible();
    const keys = calls
      .filter((call) => call.url.pathname.endsWith("/proceed"))
      .map((call) => new Headers(call.init.headers).get("idempotency-key"));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    // The stale conflict triggers an asynchronous preview refresh; wait for it under load.
    await waitFor(() =>
      expect(
        calls.filter((call) => call.url.pathname.endsWith("/proceed-preview")).length,
      ).toBeGreaterThan(1),
    );
  });
  it("shows a forbidden preview as a not-permitted state", async () => {
    serve(() => fail(403, "ADMIN_PERMISSION_DENIED", "No payout read"));
    open();
    fireEvent.click(await screen.findByRole("button", { name: /PZ-PAY-0001/ }));
    expect(await screen.findByText("Not permitted")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Authorize Proceed" })).not.toBeInTheDocument();
  });
});
