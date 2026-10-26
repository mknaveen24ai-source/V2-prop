import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { App } from "../app/app";
import { adminSession, fail, installFetch, ok } from "./fixtures";

const usdtPayoutId = "00000000-0000-4000-8000-000000000061";
const btcPayoutId = "00000000-0000-4000-8000-000000000062";
const paidPayoutId = "00000000-0000-4000-8000-000000000063";
const userId = "00000000-0000-4000-8000-000000000064";
const timestamp = "2026-10-20T10:00:00.000Z";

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
const payout = (overrides: Record<string, unknown>) => ({
  id: usdtPayoutId,
  publicPayoutId: "PZ-PAY-USDT",
  userId,
  fundedAccountId: "funded-1",
  status: "PROCESSING",
  requestedGrossAmount: "100.00000000",
  requestedAt: timestamp,
  version: "4",
  splitTraderPct: "80.00000000",
  asset: "USDT",
  network: "TRON_TRC20",
  traderNetAmount: "80.00000000",
  ...overrides,
});
const transfer = (overrides: Record<string, unknown>) => ({
  payoutId: paidPayoutId,
  transferId: "00000000-0000-4000-8000-000000000071",
  reconciliationStatus: "MATCHED",
  evidence: { reason: null },
  attempts: 2,
  nextAttemptAt: null,
  reconciledAt: timestamp,
  markedPaidByAdminId: "00000000-0000-4000-8000-000000000072",
  providerReference: "a".repeat(64),
  asset: "USDT",
  network: "TRON_TRC20",
  assetQuantity: "80.00000000",
  btcUsdRate: null,
  markedPaidAt: timestamp,
  ...overrides,
});
const noFlags = { userId, holdsPayout: false, flags: [] };

function handler(
  payouts: unknown[],
  reconciliation: unknown[] | "fail",
  extra?: (url: URL, init: RequestInit) => Response | undefined,
) {
  return (url: URL, init: RequestInit): Response => {
    if (url.pathname.endsWith("/auth/sessions")) return ok([adminSession]);
    const handled = extra?.(url, init);
    if (handled) return handled;
    if (url.pathname.endsWith("/risk-flags")) return ok(noFlags);
    if (url.pathname.endsWith("/payouts/reconciliation"))
      return reconciliation === "fail"
        ? fail(503, "DEPENDENCY_UNAVAILABLE", "Service unavailable")
        : ok(reconciliation);
    if (url.pathname.endsWith("/payouts")) return ok(payouts);
    return fail(404, "NOT_FOUND", "Not found");
  };
}

describe("P-02 payout on-chain reconciliation in Admin", () => {
  it("shows a chain mismatch beside the PAID status, with the reason and the consequence", async () => {
    installFetch(
      handler(
        [payout({ id: paidPayoutId, publicPayoutId: "PZ-PAY-PAID", status: "PAID" })],
        [
          transfer({
            reconciliationStatus: "RECONCILIATION_MISMATCH",
            evidence: { reason: "RECIPIENT_MISMATCH", chain: "TRON" },
            attempts: 3,
          }),
        ],
      ),
    );
    open("/payouts");
    // The first render of the file also loads the whole app; allow for a loaded CI machine.
    const row = await screen.findByRole("button", { name: /PZ-PAY-PAID/ }, { timeout: 10_000 });
    expect(within(row).getByText("PAID")).toBeInTheDocument();
    expect(within(row).getByText("CHAIN MISMATCH")).toBeInTheDocument();
    fireEvent.click(row);
    const panel = await screen.findByRole("region", { name: "On-chain reconciliation" });
    expect(within(panel).getByText("Reconciliation mismatch")).toBeInTheDocument();
    expect(
      within(panel).getByText(/different recipient than the payout destination/),
    ).toBeInTheDocument();
    expect(within(panel).getByText(/payout stays PAID/)).toBeInTheDocument();
    expect(within(panel).getByText("USDT · TRON_TRC20")).toBeInTheDocument();
    expect(within(panel).getByText("80.00000000")).toBeInTheDocument();
  });

  it("shows matched and still-checking transfers without alarm", async () => {
    installFetch(
      handler(
        [
          payout({ id: paidPayoutId, publicPayoutId: "PZ-PAY-PAID", status: "PAID" }),
          payout({ id: btcPayoutId, publicPayoutId: "PZ-PAY-WAIT", status: "PAID" }),
        ],
        [
          transfer({}),
          transfer({
            payoutId: btcPayoutId,
            reconciliationStatus: "PENDING",
            nextAttemptAt: timestamp,
            reconciledAt: null,
            attempts: 1,
          }),
        ],
      ),
    );
    open("/payouts");
    fireEvent.click(await screen.findByRole("button", { name: /PZ-PAY-PAID/ }));
    expect(await screen.findByText("Matched on chain")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /PZ-PAY-WAIT/ }));
    expect(await screen.findByText("Awaiting chain confirmation")).toBeInTheDocument();
    expect(screen.getByText("Next check")).toBeInTheDocument();
  });

  it("says the on-chain status is unavailable instead of implying a match when it cannot load", async () => {
    installFetch(
      handler(
        [payout({ id: paidPayoutId, publicPayoutId: "PZ-PAY-PAID", status: "PAID" })],
        "fail",
      ),
    );
    open("/payouts");
    fireEvent.click(await screen.findByRole("button", { name: /PZ-PAY-PAID/ }));
    expect(await screen.findByText(/On-chain status is unavailable/)).toBeInTheDocument();
    expect(screen.queryByText("Matched on chain")).not.toBeInTheDocument();
    // The queue itself still works.
    expect(screen.getByRole("button", { name: /PZ-PAY-PAID/ })).toBeInTheDocument();
  });
});

describe("P-02 mark-paid form (D-05, D-48)", () => {
  async function submitPaid(
    payouts: unknown[],
    fill: () => void,
  ): Promise<{ calls: { url: URL; init: RequestInit }[] }> {
    const { calls } = installFetch(
      handler(payouts, [], (url) => {
        if (url.pathname.endsWith("/auth/reauth"))
          return ok({ reauthenticated: true, scope: "PAYOUT_MARK_PAID", proof: "proof-paid" });
        if (url.pathname.endsWith("/paid")) return ok({ status: "PAID" });
        return undefined;
      }),
    );
    open("/payouts");
    fireEvent.click(await screen.findByRole("button", { name: /PZ-PAY-/ }));
    await screen.findByLabelText("Provider");
    fill();
    fireEvent.change(screen.getByLabelText("Provider reference"), {
      target: { value: "b".repeat(64) },
    });
    fireEvent.change(screen.getByLabelText("Provider idempotency key"), {
      target: { value: "idem-1" },
    });
    fireEvent.change(screen.getByLabelText("Admin password"), { target: { value: "secret" } });
    fireEvent.change(screen.getByLabelText("Authenticator code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm paid" }));
    await waitFor(() => expect(calls.some(({ url }) => url.pathname.endsWith("/paid"))).toBe(true));
    return { calls };
  }

  it("USDT: provider is the firm wallet rail, the quantity is prefilled with the trader net, no rate is sent", async () => {
    const payouts = [payout({})];
    const { calls } = await submitPaid(payouts, () => {
      expect(screen.getByLabelText("Provider")).toHaveValue("MANUAL_FIRM_WALLET");
      expect(screen.getByLabelText("Provider")).toHaveAttribute("readonly");
      expect(screen.getByLabelText("Exact asset quantity")).toHaveValue("80.00000000");
      expect(screen.queryByLabelText("BTC/USD rate used")).not.toBeInTheDocument();
      expect(
        screen.getByText(/Send exactly the trader net \(80\.00000000 USDT\)/),
      ).toBeInTheDocument();
    });
    const paid = calls.find(({ url }) => url.pathname.endsWith("/paid"))!;
    expect(requestBody(paid.init)).toEqual({
      expectedVersion: "4",
      provider: "MANUAL_FIRM_WALLET",
      providerReference: "b".repeat(64),
      providerIdempotencyKey: "idem-1",
      assetQuantity: "80.00000000",
    });
    expect((paid.init.headers as Headers).get("x-admin-reauth-proof")).toBe("proof-paid");
  });

  it("D-53: prefills a net with more than 6 decimals rounded up for a 6-decimal chain, and says so", async () => {
    const payouts = [payout({ traderNetAmount: "80.12345601" })];
    const { calls } = await submitPaid(payouts, () => {
      expect(screen.getByLabelText("Exact asset quantity")).toHaveValue("80.12345700");
      expect(
        screen.getByText(/rounded up to the token's decimals \(80\.12345700 USDT\)/),
      ).toBeInTheDocument();
    });
    const paid = calls.find(({ url }) => url.pathname.endsWith("/paid"))!;
    expect(requestBody(paid.init)).toMatchObject({ assetQuantity: "80.12345700" });
  });

  it("D-53: BEP20 keeps the exact net", async () => {
    const payouts = [payout({ traderNetAmount: "80.12345601", network: "BSC_BEP20" })];
    await submitPaid(payouts, () => {
      expect(screen.getByLabelText("Exact asset quantity")).toHaveValue("80.12345601");
      expect(screen.queryByText(/rounded up/)).not.toBeInTheDocument();
    });
  });

  it("BTC: asks for the quantity and the BTC/USD rate used, and sends both", async () => {
    const payouts = [
      payout({
        id: btcPayoutId,
        publicPayoutId: "PZ-PAY-BTC",
        asset: "BTC",
        network: "BITCOIN_MAINNET",
      }),
    ];
    const { calls } = await submitPaid(payouts, () => {
      expect(screen.getByLabelText("Exact asset quantity")).toHaveValue("");
      fireEvent.change(screen.getByLabelText("Exact asset quantity"), {
        target: { value: "0.00123456" },
      });
      fireEvent.change(screen.getByLabelText("BTC/USD rate used"), {
        target: { value: "64800.12000000" },
      });
      expect(
        screen.getByText(/exact BTC quantity sent and the BTC\/USD rate you used/),
      ).toBeInTheDocument();
    });
    const paid = calls.find(({ url }) => url.pathname.endsWith("/paid"))!;
    expect(requestBody(paid.init)).toEqual({
      expectedVersion: "4",
      provider: "MANUAL_FIRM_WALLET",
      providerReference: "b".repeat(64),
      providerIdempotencyKey: "idem-1",
      assetQuantity: "0.00123456",
      btcUsdRate: "64800.12000000",
    });
  });
});
