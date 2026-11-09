import { render, screen } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BillingPaymentRoute } from "../routes/billing-payment-route";
import * as api from "../lib/billing-api";
vi.mock("../components/commerce-shell", () => ({
  CommerceShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("../lib/billing-api", async () => ({
  ...(await vi.importActual<typeof api>("../lib/billing-api")),
  billingPayment: vi.fn(),
}));
function visit(node: React.ReactNode, path = "/") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="*" element={node} />
      </Routes>
    </MemoryRouter>,
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
});
describe("billing payment interface", () => {
  it.each([
    "AWAITING_PAYMENT",
    "CONFIRMED",
    "MISMATCH_REVIEW",
    "MANUAL_REVIEW",
    "FAILED",
    "EXPIRED",
  ])("shows payment status %s", async (status) => {
    vi.mocked(api.billingPayment).mockResolvedValue({
      paymentId: "payment-1",
      amount: "9.00000000",
      status,
      checkoutLink: "https://provider.test/pay/1",
      expiresAt: "2026-10-18T22:00:00Z",
    });
    visit(<BillingPaymentRoute />);
    expect(await screen.findByText(status)).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Open secure provider payment instructions" }),
    ).toHaveAttribute("href", "https://provider.test/pay/1");
    if (status === "EXPIRED")
      expect(screen.getByText(/verified delayed settlement may restore/)).toBeVisible();
  });
  it("rejects unsafe provider links", () => {
    expect(api.safeInvoiceLink("javascript:alert(1)")).toBeNull();
    expect(api.safeInvoiceLink("https://secret@provider.test")).toBeNull();
  });
});
