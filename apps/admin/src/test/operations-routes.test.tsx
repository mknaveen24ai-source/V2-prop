import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { App } from "../app/app";
import { adminSession, fail, installFetch, ok, trader } from "./fixtures";

const modelId = "00000000-0000-4000-8000-000000000020";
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

describe("PIPZORA admin operations", () => {
  it("publishes a version-bound model rule with a reason and no local authority", async () => {
    document.cookie = "pf_csrf=operations-proof";
    const { calls } = installFetch((url, init) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith("/products") && init.method !== "POST")
        return ok({
          models: [
            {
              id: modelId,
              code: "PIPZORA_01",
              number: 1,
              name: "Pulse",
              challengeType: "ONE_STEP",
              status: "ACTIVE",
              activeRule: {
                ruleVersion: 1,
                effectiveAt: timestamp,
                dailyLossPercent: "3.00000000",
                overallLossPercent: "6.00000000",
                consistencyPercent: null,
                durationDays: null,
                journeyMinimumTradingDays: 0,
                maximumOpenPositions: null,
                newsWindowMinutes: 3,
                newsStrikeLimit: 2,
                eaBotsAllowed: false,
                scalpingAllowed: true,
                swingAllowed: true,
                overnightAllowed: true,
                weekendAllowed: true,
                copyTradingAllowed: false,
                phases: [
                  {
                    phaseNumber: 1,
                    profitTargetPercent: "8.00000000",
                    minimumTradingDays: 0,
                    requiredProfitableDays: 0,
                    requiredGreenDays: 0,
                    qualifyingDayPercent: null,
                    requiredProfitableWeeks: 0,
                    qualifyingWeekPercent: null,
                  },
                ],
              },
              products: [
                {
                  id: "sku-1",
                  accountSize: "5000.00000000",
                  basePrice: "10.00000000",
                  status: "ACTIVE",
                },
              ],
            },
          ],
          auditHistory: [],
        });
      if (url.pathname.endsWith(`/products/${modelId}/rules`))
        return ok({ activeRule: { ruleVersion: 2 } });
      return fail(404, "NOT_FOUND", "Not found");
    });
    open("/products");
    expect(await screen.findByRole("heading", { name: "Pulse" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Daily loss %"), { target: { value: "2.00000000" } });
    fireEvent.change(screen.getByLabelText("Mutation reason"), {
      target: { value: "Risk policy adjustment" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Publish version 2" }));
    await waitFor(() =>
      expect(calls.some(({ url }) => url.pathname.endsWith(`/products/${modelId}/rules`))).toBe(
        true,
      ),
    );
    const call = calls.find(({ url }) => url.pathname.endsWith(`/products/${modelId}/rules`));
    expect(requestBody(call!.init)).toEqual({
      expectedRuleVersion: 1,
      reason: "Risk policy adjustment",
      patch: { dailyLossPercent: "2.00000000" },
    });
    expect((call!.init.headers as Headers).get("x-csrf-token")).toBe("operations-proof");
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
