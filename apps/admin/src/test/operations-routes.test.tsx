import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { App } from "../app/app";
import { adminSession, fail, installFetch, ok, trader } from "./fixtures";

const caseId = "00000000-0000-4000-8000-000000000021";
const paymentId = "00000000-0000-4000-8000-000000000022";
const payoutId = "00000000-0000-4000-8000-000000000023";
const timestamp = "2026-09-20T10:00:00.000Z";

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
function session(url: URL) {
  return url.pathname.endsWith("/auth/sessions") ? ok([adminSession]) : undefined;
}
function requestBody(init: RequestInit): Record<string, unknown> {
  if (typeof init.body !== "string") throw new Error("Expected a JSON request body");
  return JSON.parse(init.body) as Record<string, unknown>;
}

describe("Prop Venturas admin operations", () => {
  it("removes retired model management and publication from Admin navigation", async () => {
    const { calls } = installFetch((url) => session(url) ?? ok({}));
    open("/bundles");
    expect(await screen.findByRole("navigation", { name: "Admin navigation" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Products" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Publish version/ })).not.toBeInTheDocument();
    expect(calls.some(({ url }) => url.pathname.includes("/products"))).toBe(false);
  });

  it("shows exact bundle items and routes manual allocation to the payment authority", async () => {
    const { calls } = installFetch((url) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith("/bundles"))
        return ok([
          {
            id: "bundle-1",
            publicOrderId: "PZ-ORDER-1",
            userId: trader.id,
            status: "MANUAL_REVIEW",
            checkoutStatus: "MANUAL_REVIEW",
            finalAmount: "25.00000000",
            quantity: 2,
            createdAt: timestamp,
            completedAt: null,
            publicPaymentId: paymentId,
            paymentStatus: "MANUAL_REVIEW",
            reservationId: null,
            reservationExpiresAt: null,
            items: [
              {
                index: 1,
                challengeProductId: "sku-1",
                modelName: "Pulse",
                accountSize: "5000.00000000",
                unitFinalAmount: "10.00000000",
                status: "PENDING",
                challengeId: null,
              },
              {
                index: 2,
                challengeProductId: "sku-2",
                modelName: "Flow",
                accountSize: "10000.00000000",
                unitFinalAmount: "15.00000000",
                status: "PENDING",
                challengeId: null,
              },
            ],
          },
        ]);
      if (url.pathname.endsWith(`/payments/${paymentId}/manual-inventory-fulfill`))
        return ok({ fulfilled: true });
      return fail(404, "NOT_FOUND", "Not found");
    });
    open("/bundles");
    fireEvent.click(await screen.findByRole("button", { name: /PZ-ORDER-1/ }));
    expect(screen.getByText(/#1 Pulse/)).toBeInTheDocument();
    expect(screen.getByText(/#2 Flow/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Allocation reason"), {
      target: { value: "New stock is available" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Allocate and fulfill" }));
    await waitFor(() =>
      expect(
        calls.some(({ url }) =>
          url.pathname.endsWith(`/payments/${paymentId}/manual-inventory-fulfill`),
        ),
      ).toBe(true),
    );
    const call = calls.find(({ url }) =>
      url.pathname.endsWith(`/payments/${paymentId}/manual-inventory-fulfill`),
    );
    expect(requestBody(call!.init)).toEqual({ reason: "New stock is available" });
  });

  it("starts KYC review using the current case version", async () => {
    const { calls } = installFetch((url) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith(`/kyc/${caseId}`))
        return ok({
          caseId,
          userId: trader.id,
          status: "SUBMITTED",
          version: "4",
          submissions: [],
          screeningAttestations: [],
          reviews: [],
        });
      if (url.pathname.endsWith(`/kyc/${caseId}/start-review`))
        return ok({ status: "UNDER_REVIEW" });
      return fail(404, "NOT_FOUND", "Not found");
    });
    open(`/kyc/${caseId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Start review" }));
    await waitFor(() =>
      expect(calls.some(({ url }) => url.pathname.endsWith(`/kyc/${caseId}/start-review`))).toBe(
        true,
      ),
    );
    const call = calls.find(({ url }) => url.pathname.endsWith(`/kyc/${caseId}/start-review`));
    expect(requestBody(call!.init)).toEqual({ expectedVersion: "4" });
  });

  it("binds sensitive payout processing to a fresh scoped reauth proof", async () => {
    const { calls } = installFetch((url) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith("/payouts"))
        return ok([
          {
            id: payoutId,
            publicPayoutId: "PZ-PAY-1",
            userId: trader.id,
            fundedAccountId: "funded-1",
            status: "APPROVED",
            requestedGrossAmount: "50.00000000",
            requestedAt: timestamp,
            version: "2",
            splitTraderPct: "70.00000000",
            asset: "USDT",
            network: "TRON_TRC20",
            traderNetAmount: "35.00000000",
          },
        ]);
      if (url.pathname.endsWith("/auth/reauth"))
        return ok({ reauthenticated: true, scope: "PAYOUT_PROVIDER_SEND", proof: "proof-1" });
      if (url.pathname.endsWith(`/payouts/${payoutId}/transition`))
        return ok({ status: "PROCESSING" });
      return fail(404, "NOT_FOUND", "Not found");
    });
    open("/payouts");
    fireEvent.click(await screen.findByRole("button", { name: /PZ-PAY-1/ }));
    fireEvent.change(screen.getByLabelText("Review reason"), {
      target: { value: "Provider send confirmed" },
    });
    fireEvent.change(screen.getByLabelText("Admin password"), { target: { value: "secret" } });
    fireEvent.change(screen.getByLabelText("Authenticator code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm mark processing" }));
    await waitFor(() =>
      expect(
        calls.some(({ url }) => url.pathname.endsWith(`/payouts/${payoutId}/transition`)),
      ).toBe(true),
    );
    const reauth = calls.find(({ url }) => url.pathname.endsWith("/auth/reauth"));
    const transition = calls.find(({ url }) =>
      url.pathname.endsWith(`/payouts/${payoutId}/transition`),
    );
    expect(requestBody(reauth!.init)).toEqual({
      scope: "PAYOUT_PROVIDER_SEND",
      password: "secret",
      totpCode: "123456",
    });
    expect(requestBody(transition!.init)).toEqual({
      expectedVersion: "2",
      action: "MARK_PROCESSING",
      reason: "Provider send confirmed",
    });
    expect((transition!.init.headers as Headers).get("x-admin-reauth-proof")).toBe("proof-1");
  });
});
