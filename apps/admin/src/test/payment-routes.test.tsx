import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { App } from "../app/app";
import { defaultHandler, installFetch, ok, payment, paymentDetail } from "./fixtures";

function open(path: string) {
  return render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[path]}>
          <App />
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}

describe("payment operations", () => {
  it("lists provider-neutral payments and supports operational filters", async () => {
    const { calls } = installFetch(defaultHandler);
    open("/payment-reviews");
    expect(await screen.findByRole("heading", { name: "Payment ledger" })).toBeInTheDocument();
    expect(await screen.findByText(payment.paymentId)).toBeInTheDocument();
    expect(screen.getByText("PLISIO")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "PLISIO" } });
    await userEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(calls.some((call) => call.url.searchParams.get("provider") === "PLISIO")).toBe(true);
  });

  it("shows invoice family and reconciliation evidence without mark-paid controls", async () => {
    installFetch(defaultHandler);
    open(`/payment-reviews/${payment.paymentId}`);
    expect(await screen.findByRole("heading", { name: "Provider evidence" })).toBeInTheDocument();
    expect(await screen.findByText("Invoice family")).toBeInTheDocument();
    expect(screen.getByText("Reconciliation attempts")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /approve|reject|mark paid/i }),
    ).not.toBeInTheDocument();
  });

  it("reconciles Plisio through the safe admin operation", async () => {
    document.cookie = "pf_csrf=payment-csrf";
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith(`/${payment.paymentId}/reconcile`)) return ok(paymentDetail);
      return defaultHandler(url);
    });
    open(`/payment-reviews/${payment.paymentId}`);
    await userEvent.click(await screen.findByRole("button", { name: "Reconcile with Plisio" }));
    expect(
      calls.some((call) => call.url.pathname.endsWith(`/${payment.paymentId}/reconcile`)),
    ).toBe(true);
  });
});
