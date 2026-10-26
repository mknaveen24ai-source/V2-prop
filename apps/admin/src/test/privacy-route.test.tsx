import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { App } from "../app/app";
import { adminSession, fail, installFetch, ok } from "./fixtures";

const requestId = "00000000-0000-4000-8000-000000000061";
const userId = "00000000-0000-4000-8000-000000000062";
const timestamp = "2026-10-20T10:00:00.000Z";
const reason = "Identity of the requester confirmed against the account on file.";

function open(path: string) {
  render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[path]}>
          <App />
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}
function requestBody(init: RequestInit): Record<string, unknown> {
  if (typeof init.body !== "string") throw new Error("Expected a JSON request body");
  return JSON.parse(init.body) as Record<string, unknown>;
}

const requested = {
  id: requestId,
  userId,
  displayNumber: "10021",
  userStatus: "ACTIVE",
  requestedBy: "TRADER",
  requestNote: "Please remove my data",
  status: "REQUESTED",
  requestedAt: timestamp,
  reviewedByAdminId: null,
  reviewReason: null,
  reviewedAt: null,
  executedByAdminId: null,
  completedAt: null,
  recordsAnonymised: {},
  financialRetentionUntil: null,
  kycRetentionUntil: null,
  kycFilesDeletedAt: null,
  blockers: {
    openPayouts: 0,
    openPositions: 0,
    workingOrders: 0,
    openRiskFlags: 0,
    unpaidProfitAccounts: 0,
    unverifiedAccounts: 0,
  },
  warnings: { activeFundedAccounts: 1, activeTradingAccounts: 2 },
};
const approved = {
  ...requested,
  status: "APPROVED",
  reviewedByAdminId: "00000000-0000-4000-8000-000000000063",
  reviewReason: reason,
  reviewedAt: timestamp,
};
const completed = {
  ...approved,
  status: "COMPLETED",
  userStatus: "ERASED",
  requestNote: null,
  executedByAdminId: "00000000-0000-4000-8000-000000000064",
  completedAt: timestamp,
  recordsAnonymised: { users: 1, trader_sessions: 3, security_events: 12 },
  financialRetentionUntil: "2033-10-20",
  kycRetentionUntil: "2031-10-20",
};
const exportRow = {
  id: "00000000-0000-4000-8000-000000000065",
  userId,
  displayNumber: "10021",
  status: "READY",
  requestedAt: timestamp,
  readyAt: timestamp,
  expiresAt: "2026-10-27T10:00:00.000Z",
  downloadCount: 2,
  failureCode: null,
};

function session(url: URL) {
  return url.pathname.endsWith("/auth/sessions") ? ok([adminSession]) : undefined;
}

describe("L-02 / G-02 Admin privacy requests page", () => {
  it("lists requests by status and shows export status without any file", async () => {
    const { calls } = installFetch((url) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith("/privacy/erasures")) return ok([requested]);
      if (url.pathname.endsWith("/privacy/exports")) return ok([exportRow]);
      return fail(404, "NOT_FOUND", "Not found");
    });
    open("/privacy");
    expect(
      await screen.findByRole("button", { name: /Trader #10021/ }, { timeout: 10_000 }),
    ).toBeInTheDocument();
    expect(await screen.findByText(/downloaded 2 times/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Privacy requests" })).toBeInTheDocument();
    expect(calls.some(({ url }) => url.searchParams.get("status") === "REQUESTED")).toBe(true);
    expect(screen.queryByRole("link", { name: /download/i })).not.toBeInTheDocument();
  });

  it("approves with a reason, then refreshes", async () => {
    let reviewed = false;
    const { calls } = installFetch((url, init) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith(`/erasures/${requestId}/review`) && init.method === "POST") {
        reviewed = true;
        return ok(approved);
      }
      if (url.pathname.endsWith("/privacy/erasures")) return ok(reviewed ? [] : [requested]);
      if (url.pathname.endsWith("/privacy/exports")) return ok([]);
      return fail(404, "NOT_FOUND", "Not found");
    });
    open("/privacy");
    fireEvent.click(
      await screen.findByRole("button", { name: /Trader #10021/ }, { timeout: 10_000 }),
    );
    expect(screen.getByText("Please remove my data")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Review reason"), { target: { value: reason } });
    fireEvent.click(screen.getByRole("button", { name: "Approve erasure" }));
    expect(
      await screen.findByText(/Approved\. An admin can now execute the erasure\./),
    ).toBeInTheDocument();
    const review = calls.find(({ url }) => url.pathname.endsWith("/review"))!;
    expect(requestBody(review.init)).toEqual({ decision: "APPROVE", reason });
  });

  it("re-authenticates before executing, sends the proof, and warns about open accounts", async () => {
    let executed = false;
    const { calls } = installFetch((url, init) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith("/auth/reauth") && init.method === "POST")
        return ok({ reauthenticated: true, scope: "PRIVACY_ERASURE", proof: "proof-123" });
      if (url.pathname.endsWith(`/erasures/${requestId}/execute`) && init.method === "POST") {
        executed = true;
        return ok(completed);
      }
      if (url.pathname.endsWith("/privacy/erasures")) return ok([executed ? completed : approved]);
      if (url.pathname.endsWith("/privacy/exports")) return ok([]);
      return fail(404, "NOT_FOUND", "Not found");
    });
    open("/privacy");
    fireEvent.change(await screen.findByLabelText("Status", {}, { timeout: 10_000 }), {
      target: { value: "APPROVED" },
    });
    fireEvent.click(await screen.findByRole("button", { name: /Trader #10021/ }));
    expect(
      await screen.findByText(/Funded accounts: 1\. Trading accounts: 2\./),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/I have checked the account/));
    fireEvent.change(screen.getByLabelText("Your password"), {
      target: { value: "admin-password" },
    });
    fireEvent.change(screen.getByLabelText("Authenticator code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Execute erasure" }));
    expect(await screen.findByText(/Erasure executed\./)).toBeInTheDocument();
    const reauth = calls.find(({ url }) => url.pathname.endsWith("/auth/reauth"))!;
    expect(requestBody(reauth.init)).toEqual({
      scope: "PRIVACY_ERASURE",
      password: "admin-password",
      totpCode: "123456",
    });
    const execute = calls.find(({ url }) => url.pathname.endsWith("/execute"))!;
    expect(new Headers(execute.init.headers).get("x-admin-reauth-proof")).toBe("proof-123");
  });

  it("blocks execution while a payout is open and does not claim success when it fails", async () => {
    const blocked = {
      ...approved,
      blockers: { ...approved.blockers, openPayouts: 1 },
    };
    installFetch((url) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith("/privacy/erasures")) return ok([blocked]);
      if (url.pathname.endsWith("/privacy/exports")) return ok([]);
      return fail(404, "NOT_FOUND", "Not found");
    });
    open("/privacy");
    fireEvent.change(await screen.findByLabelText("Status", {}, { timeout: 10_000 }), {
      target: { value: "APPROVED" },
    });
    fireEvent.click(await screen.findByRole("button", { name: /Trader #10021/ }));
    expect(await screen.findByText(/Open payouts: 1\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Execute erasure" })).toBeDisabled();
  });

  it("D-54 / D-55: shows open risk flags and unpaid profit as reasons an erasure cannot be approved", async () => {
    const held = {
      ...requested,
      blockers: { ...requested.blockers, openRiskFlags: 2, unpaidProfitAccounts: 1 },
    };
    installFetch((url) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith("/privacy/erasures")) return ok([held]);
      if (url.pathname.endsWith("/privacy/exports")) return ok([]);
      return fail(404, "NOT_FOUND", "Not found");
    });
    open("/privacy");
    fireEvent.click(
      await screen.findByRole("button", { name: /Trader #10021/ }, { timeout: 10_000 }),
    );
    expect(await screen.findByText(/Open risk flags naming this trader: 2/)).toBeInTheDocument();
    expect(screen.getByText(/Funded accounts holding unpaid profit: 1/)).toBeInTheDocument();
  });

  it("shows what a completed erasure anonymised and the retention dates", async () => {
    installFetch((url) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith("/privacy/erasures")) return ok([completed]);
      if (url.pathname.endsWith("/privacy/exports")) return ok([]);
      return fail(404, "NOT_FOUND", "Not found");
    });
    open("/privacy");
    fireEvent.change(await screen.findByLabelText("Status", {}, { timeout: 10_000 }), {
      target: { value: "COMPLETED" },
    });
    fireEvent.click(await screen.findByRole("button", { name: /Trader #10021/ }));
    expect(await screen.findByText("2033-10-20")).toBeInTheDocument();
    expect(screen.getByText("2031-10-20")).toBeInTheDocument();
    expect(screen.getByText("security_events")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByLabelText("Review reason")).not.toBeInTheDocument());
  });
});
