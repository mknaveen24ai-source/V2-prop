import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { App } from "../app/app";
import { adminSession, fail, installFetch, ok } from "./fixtures";

const payoutId = "00000000-0000-4000-8000-000000000031";
const userId = "00000000-0000-4000-8000-000000000032";
const otherUserId = "00000000-0000-4000-8000-000000000033";
const holdingFlagId = "00000000-0000-4000-8000-000000000041";
const reviewFlagId = "00000000-0000-4000-8000-000000000042";
const timestamp = "2026-10-20T10:00:00.000Z";
const reason = "Same household; each member verified with separate identity documents";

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

const holdingFlag = {
  id: holdingFlagId,
  flagType: "LINKED_CAPITAL_LIMIT",
  detector: "IDENTITY_LINKAGE",
  subjectUserId: userId,
  relatedUserIds: [otherUserId],
  tradingAccountIds: [],
  payoutId: null,
  score: 100,
  holdsPayouts: true,
  status: "OPEN",
  currentlyHoldingPayouts: true,
  evidence: {
    rule: "D-18/D-38",
    capUsd: "2000000",
    totalFundedCapitalUsd: "2410000.00000000",
    cluster: {
      members: [userId, otherUserId],
      sharedSignals: [{ type: "PAYOUT_WALLET", hash: "962856dcd0cf" }],
    },
  },
  evidenceSha256: "a".repeat(64),
  detectedAt: timestamp,
  reviewedByAdminId: null,
  reviewReason: null,
  reviewedAt: null,
  version: "0",
};
const reviewOnlyFlag = {
  ...holdingFlag,
  id: reviewFlagId,
  flagType: "IDENTITY_LINK",
  score: 90,
  holdsPayouts: false,
  currentlyHoldingPayouts: false,
  evidence: { rule: "D-37/D-38", cluster: { members: [userId, otherUserId] } },
};
const clearedFlag = {
  ...holdingFlag,
  status: "CLEARED",
  currentlyHoldingPayouts: false,
  reviewedByAdminId: "00000000-0000-4000-8000-000000000050",
  reviewReason: reason,
  reviewedAt: timestamp,
  version: "1",
};

function session(url: URL) {
  return url.pathname.endsWith("/auth/sessions") ? ok([adminSession]) : undefined;
}

describe("F-01 / F-02 Admin risk flags page", () => {
  it("lists open flags newest first, marks payout-holding ones, and filters on the server", async () => {
    const { calls } = installFetch((url) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith("/risk-flags"))
        return ok({ items: [holdingFlag, reviewOnlyFlag], nextCursor: null });
      return fail(404, "NOT_FOUND", "Not found");
    });
    open("/risk-flags");
    // The first render of the file also loads the whole app; allow for a loaded CI machine.
    const holding = await screen.findByRole(
      "button",
      { name: /Linked funded capital over the limit/ },
      { timeout: 10_000 },
    );
    expect(within(holding).getByText("HOLDS PAYOUTS")).toBeInTheDocument();
    const reviewOnly = screen.getByRole("button", { name: /Linked identities/ });
    expect(within(reviewOnly).getByText("REVIEW ONLY")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Risk flags" })).toBeInTheDocument();

    const first = calls.find(({ url }) => url.pathname.endsWith("/risk-flags"))!;
    expect(Object.fromEntries(first.url.searchParams)).toEqual({ status: "OPEN", limit: "25" });

    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "CROSS_ACCOUNT_COPY" } });
    fireEvent.click(screen.getByLabelText("Payout-holding flags only"));
    await waitFor(() =>
      expect(
        calls.some(
          ({ url }) =>
            url.searchParams.get("flagType") === "CROSS_ACCOUNT_COPY" &&
            url.searchParams.get("holdsPayouts") === "true",
        ),
      ).toBe(true),
    );
  });

  it("pages with the server cursor", async () => {
    const { calls } = installFetch((url) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith("/risk-flags"))
        return url.searchParams.get("cursor") === "next-page"
          ? ok({ items: [reviewOnlyFlag], nextCursor: null })
          : ok({ items: [holdingFlag], nextCursor: "next-page" });
      return fail(404, "NOT_FOUND", "Not found");
    });
    open("/risk-flags");
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    expect(await screen.findByRole("button", { name: /Linked identities/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Linked funded capital/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
    expect(calls.filter(({ url }) => url.searchParams.get("cursor") === "next-page")).toHaveLength(
      1,
    );
  });

  it("shows the evidence and records a CLEAR review bound to the flag version, then refreshes", async () => {
    let reviewed = false;
    const { calls } = installFetch((url, init) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith(`/risk-flags/${holdingFlagId}/review`) && init.method === "POST") {
        reviewed = true;
        return ok({ flagId: holdingFlagId, status: "CLEARED", holdReleased: true, version: "1" });
      }
      if (url.pathname.endsWith(`/risk-flags/${holdingFlagId}`))
        return ok(reviewed ? clearedFlag : holdingFlag);
      if (url.pathname.endsWith("/risk-flags"))
        return ok({ items: reviewed ? [] : [holdingFlag], nextCursor: null });
      return fail(404, "NOT_FOUND", "Not found");
    });
    open("/risk-flags");
    fireEvent.click(await screen.findByRole("button", { name: /Linked funded capital/ }));
    const evidence = await screen.findByLabelText("Flag evidence");
    expect(evidence.textContent).toContain("2410000.00000000");
    expect(evidence.textContent).toContain("962856dcd0cf");

    fireEvent.change(screen.getByLabelText("Review reason"), { target: { value: reason } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm clear" }));
    await waitFor(() =>
      expect(calls.some(({ url }) => url.pathname.endsWith("/review"))).toBe(true),
    );
    const review = calls.find(({ url }) => url.pathname.endsWith("/review"))!;
    expect(requestBody(review.init)).toEqual({
      decision: "CLEAR",
      reason,
      expectedVersion: "0",
    });
    expect(
      await screen.findByText(/Flag cleared\. The payout hold for this flag is released\./),
    ).toBeInTheDocument();
    // The reviewed flag is final: reason and reviewer are shown, the form is gone.
    expect(await screen.findByText(/Cleared by admin/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Review reason")).not.toBeInTheDocument();
    expect(screen.getByText(/Same household; each member verified/)).toBeInTheDocument();
  });

  it("records CONFIRM as a violation that keeps the hold", async () => {
    const { calls } = installFetch((url, init) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith("/review") && init.method === "POST")
        return ok({
          flagId: holdingFlagId,
          status: "CONFIRMED",
          holdReleased: false,
          version: "1",
        });
      if (url.pathname.endsWith(`/risk-flags/${holdingFlagId}`)) return ok(holdingFlag);
      if (url.pathname.endsWith("/risk-flags"))
        return ok({ items: [holdingFlag], nextCursor: null });
      return fail(404, "NOT_FOUND", "Not found");
    });
    open("/risk-flags");
    fireEvent.click(await screen.findByRole("button", { name: /Linked funded capital/ }));
    await screen.findByLabelText("Flag evidence");
    fireEvent.change(screen.getByLabelText("Decision"), { target: { value: "CONFIRM" } });
    fireEvent.change(screen.getByLabelText("Review reason"), {
      target: { value: "Both accounts are operated by one person" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm violation" }));
    expect(
      await screen.findByText(/Violation confirmed\. The payout hold stays in place\./),
    ).toBeInTheDocument();
    const review = calls.find(({ url }) => url.pathname.endsWith("/review"))!;
    expect(requestBody(review.init)).toMatchObject({ decision: "CONFIRM", expectedVersion: "0" });
  });

  it("says plainly when the review was not recorded (final or stale), without claiming success", async () => {
    installFetch((url, init) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith("/review") && init.method === "POST")
        return fail(409, "RISK_FLAG_ALREADY_REVIEWED", "The risk flag already has a final review");
      if (url.pathname.endsWith(`/risk-flags/${holdingFlagId}`)) return ok(holdingFlag);
      if (url.pathname.endsWith("/risk-flags"))
        return ok({ items: [holdingFlag], nextCursor: null });
      return fail(404, "NOT_FOUND", "Not found");
    });
    open("/risk-flags");
    fireEvent.click(await screen.findByRole("button", { name: /Linked funded capital/ }));
    await screen.findByLabelText("Flag evidence");
    fireEvent.change(screen.getByLabelText("Review reason"), { target: { value: reason } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm clear" }));
    expect(
      await screen.findByText(
        /The review was not recorded: The risk flag already has a final review/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Flag cleared/)).not.toBeInTheDocument();
  });

  it("opens straight to a flag from the payout screen link", async () => {
    installFetch((url) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith(`/risk-flags/${holdingFlagId}`)) return ok(holdingFlag);
      if (url.pathname.endsWith("/risk-flags"))
        return ok({ items: [holdingFlag], nextCursor: null });
      return fail(404, "NOT_FOUND", "Not found");
    });
    open(`/risk-flags?flag=${holdingFlagId}&status=OPEN`);
    expect(await screen.findByLabelText("Flag evidence")).toBeInTheDocument();
    expect(screen.getByText("Traders involved")).toBeInTheDocument();
  });
});

const payout = {
  id: payoutId,
  publicPayoutId: "PZ-PAY-9",
  userId,
  fundedAccountId: "funded-9",
  status: "UNDER_REVIEW",
  requestedGrossAmount: "100.00000000",
  requestedAt: timestamp,
  version: "3",
  splitTraderPct: "80.00000000",
  asset: "USDT",
  network: "TRON_TRC20",
  traderNetAmount: "80.00000000",
};

describe("F-01 / F-02 flags on the payout approval screen", () => {
  it("shows the hold before the operator tries to approve, with a link to the evidence", async () => {
    installFetch((url) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith(`/payouts/${payoutId}/risk-flags`))
        return ok({ userId, holdsPayout: true, flags: [holdingFlag, reviewOnlyFlag] });
      if (url.pathname.endsWith("/payouts/reconciliation")) return ok([]);
      if (url.pathname.endsWith("/payouts")) return ok([payout]);
      return fail(404, "NOT_FOUND", "Not found");
    });
    open("/payouts");
    fireEvent.click(await screen.findByRole("button", { name: /PZ-PAY-9/ }));
    expect(await screen.findByText("Payout is on hold")).toBeInTheDocument();
    const panel = screen.getByRole("region", { name: "Risk flags" });
    expect(within(panel).getByText("Linked funded capital over the limit")).toBeInTheDocument();
    expect(within(panel).getByText("Linked identities")).toBeInTheDocument();
    const links = within(panel).getAllByRole("link", { name: "Open evidence and review" });
    expect(links[0]).toHaveAttribute("href", `/risk-flags?flag=${holdingFlagId}&status=OPEN`);
  });

  it("states review-only flags do not hold, and a clean trader has none", async () => {
    installFetch((url) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith(`/payouts/${payoutId}/risk-flags`))
        return ok({ userId, holdsPayout: false, flags: [reviewOnlyFlag] });
      if (url.pathname.endsWith("/payouts/reconciliation")) return ok([]);
      if (url.pathname.endsWith("/payouts")) return ok([payout]);
      return fail(404, "NOT_FOUND", "Not found");
    });
    open("/payouts");
    fireEvent.click(await screen.findByRole("button", { name: /PZ-PAY-9/ }));
    expect(
      await screen.findByText(/Open flags are for review only; none holds this payout\./),
    ).toBeInTheDocument();
    expect(screen.queryByText("Payout is on hold")).not.toBeInTheDocument();
  });

  it("does not imply the payout is clean when the flags could not be loaded", async () => {
    installFetch((url) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith(`/payouts/${payoutId}/risk-flags`))
        return fail(503, "DEPENDENCY_UNAVAILABLE", "Service unavailable");
      if (url.pathname.endsWith("/payouts/reconciliation")) return ok([]);
      if (url.pathname.endsWith("/payouts")) return ok([payout]);
      return fail(404, "NOT_FOUND", "Not found");
    });
    open("/payouts");
    fireEvent.click(await screen.findByRole("button", { name: /PZ-PAY-9/ }));
    expect(await screen.findByText("Risk flags could not be loaded")).toBeInTheDocument();
    expect(screen.getByText(/Do not approve until they load\./)).toBeInTheDocument();
    expect(screen.queryByText(/No open risk flags/)).not.toBeInTheDocument();
  });
});
