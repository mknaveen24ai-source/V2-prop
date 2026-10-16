import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { CouponsRoute } from "../routes/coupons-route";
import { installFetch, ok, fail } from "./fixtures";
import type { Coupon } from "../lib/coupon-api";
const id = "10000000-0000-4000-8000-000000000001";
const c: Coupon = {
  id,
  code_display: "FREE100",
  campaign_name: "Synthetic launch",
  description: "Test campaign",
  discount_type: "PERCENTAGE",
  discount_value: "100.00000000",
  active: true,
  draft: false,
  weekly_period_start: "2026-10-19T00:00:00Z",
  starts_at: "2026-10-17T00:00:00Z",
  expires_at: "2026-10-19T00:00:00Z",
  global_usage_limit: "1",
  usage_count: "1",
  budget: null,
  terms: {
    productIds: [],
    accountSizes: [],
    allActiveProducts: true,
    purposes: ["SUBSCRIPTION_PURCHASE"],
    firstPurchaseOnly: false,
    customerIds: [],
  },
  version: "0",
  state: "EXHAUSTED",
  created_by_admin_id: "admin",
  updated_by_admin_id: "admin",
  updated_at: "2026-10-16T12:00Z",
  capacity_used: "1",
  discounted: "9.00000000",
};
const catalog = [
  { id, account_size: "10000.00000000", base_price: "9.00000000", model_name: "One-Step" },
];
const prices = [
  {
    productId: id,
    accountSize: "10000.00000000",
    baseAmount: "9.00000000",
    discountAmount: "0.90000000",
    finalAmount: "8.10000000",
    free: false,
  },
];
function handler(url: URL) {
  if (url.pathname.endsWith("/catalog")) return ok(catalog);
  if (url.pathname.endsWith("/estimate")) return ok(prices);
  if (url.pathname.endsWith("/coupons"))
    return ok({ items: [c], page: 0, total: 1, nextPage: null });
  if (url.pathname.endsWith("/redemptions") || url.pathname.endsWith("/audit")) return ok([]);
  return ok({
    campaign: c,
    state: "EXHAUSTED",
    stats: {
      pending: "0",
      released: "0",
      redeemed: "1",
      discounted: "9.00000000",
      cash: "0.00000000",
      free_grants: "1",
    },
  });
}
beforeEach(() => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  document.cookie = "pf_csrf=synthetic-csrf";
});
describe("COUPON001 Admin campaign UI", () => {
  it("lists authoritative usage and opens real grant/cash evidence separately", async () => {
    installFetch(handler);
    render(<CouponsRoute />);
    fireEvent.click(await screen.findByRole("button", { name: "Synthetic launch" }));
    expect(await screen.findByText("free grants")).toBeVisible();
    expect(screen.getByText("cash")).toBeVisible();
    expect(screen.getByText("0 remaining")).toBeVisible();
  });
  it("submits ordinary settings with CSRF and a required reason", async () => {
    const { calls } = installFetch((url, init) => {
      if (url.pathname.endsWith("/coupons") && init.method === "POST")
        return ok({ ...c, discount_value: "10" });
      return handler(url);
    });
    render(<CouponsRoute />);
    await screen.findByRole("button", { name: "Synthetic launch" });
    fireEvent.click(screen.getByRole("button", { name: "Create coupon" }));
    fireEvent.change(screen.getByLabelText("Campaign name"), { target: { value: "Spring" } });
    fireEvent.change(screen.getByLabelText("Coupon code"), { target: { value: "SPRING10" } });
    fireEvent.change(screen.getByLabelText("Required audit reason"), {
      target: { value: "Founder approved campaign" },
    });
    const allowlist = screen.getByLabelText(
      "Authorized customer UUIDs (optional, comma separated)",
    );
    fireEvent.change(allowlist, { target: { value: id + "," } });
    expect(allowlist).toHaveValue(id + ",");
    fireEvent.change(allowlist, {
      target: { value: id + ", 10000000-0000-4000-8000-000000000002" },
    });
    expect(
      screen.getByText("Applies to one weekly payment only. One redemption per customer."),
    ).toBeVisible();
    expect(screen.queryByLabelText("Consecutive eligible weekly periods")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save campaign" }));
    await waitFor(() =>
      expect(
        calls.some((call) => call.url.pathname.endsWith("/coupons") && call.init.method === "POST"),
      ).toBe(true),
    );
    const call = calls.find(
      (call) => call.url.pathname.endsWith("/coupons") && call.init.method === "POST",
    )!;
    expect(JSON.parse(typeof call.init.body === "string" ? call.init.body : "")).toMatchObject({
      code: "SPRING10",
      discountValue: "10",
      draft: true,
      active: false,
      reason: "Founder approved campaign",
      terms: { allActiveProducts: true },
    });
    const body = JSON.parse(typeof call.init.body === "string" ? call.init.body : "") as {
      terms: Record<string, unknown>;
      weeklyPeriodStart: string;
    };
    expect(new Date(body.weeklyPeriodStart).getUTCDay()).toBe(1);
    expect(body.terms).not.toHaveProperty("eligiblePeriods");
    expect(body.terms).not.toHaveProperty("perCustomerLimit");
    expect(new Headers(call.init.headers).get("x-csrf-token")).toBe("synthetic-csrf");
  });
  it("shows the privileged free indicator and requires credentials before issuing free terms", async () => {
    installFetch(handler);
    render(<CouponsRoute />);
    await screen.findByRole("button", { name: "Synthetic launch" });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByText("Privileged promotion approval required")).toBeVisible();
    expect(screen.getByLabelText("Coupon code")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Weekly period starts (Monday UTC)")).toBeDisabled();
    expect(screen.getByLabelText("Super Admin password")).toHaveAttribute("required");
    expect(screen.getByLabelText("Authenticator code")).toHaveAttribute("required");
  });
  it("renders authorization failures as accessible errors", async () => {
    installFetch(() => fail(403, "ADMIN_PERMISSION_DENIED", "Coupon access denied"));
    render(<CouponsRoute />);
    expect(await screen.findByText("Coupon access denied")).toBeVisible();
    expect(screen.getByRole("alert")).toBeVisible();
  });
  it("generates a secure random code without a backend mutation", async () => {
    const { calls } = installFetch(handler);
    render(<CouponsRoute />);
    await screen.findByRole("button", { name: "Synthetic launch" });
    fireEvent.click(screen.getByRole("button", { name: "Create coupon" }));
    fireEvent.click(screen.getByRole("button", { name: "Generate secure code" }));
    expect(screen.getByLabelText<HTMLInputElement>("Coupon code").value).toMatch(/^[A-F0-9]{24}$/);
    expect(
      calls.filter((call) => call.init.method === "POST" && call.url.pathname.endsWith("/coupons")),
    ).toHaveLength(0);
  });
  it("contains malformed preview data without crashing or issuing a campaign", async () => {
    installFetch((url) =>
      url.pathname.endsWith("/estimate") ? ok({ invalid: true }) : handler(url),
    );
    render(<CouponsRoute />);
    await screen.findByRole("button", { name: "Synthetic launch" });
    fireEvent.click(screen.getByRole("button", { name: "Create coupon" }));
    fireEvent.click(screen.getByRole("button", { name: "Preview prices" }));
    expect(await screen.findByText(/invalid coupon price preview/)).toBeVisible();
    expect(screen.getByLabelText("Campaign name")).toBeVisible();
  });
});
