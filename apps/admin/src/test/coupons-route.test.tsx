import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { CouponsRoute } from "../routes/coupons-route";
import { installFetch, ok, fail } from "./fixtures";
import { capabilitiesResponse, isCapabilitiesUrl } from "./rolling-capability-fixture";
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
  it("submits ordinary settings with CSRF and a required reason through the rolling route", async () => {
    const { calls } = installFetch((url, init) =>
      url.pathname.endsWith("/coupons/rolling") && init.method === "POST"
        ? ok({ ...rolling, discount_value: "10" })
        : rollingHandler(url),
    );
    render(<CouponsRoute />);
    await screen.findByRole("button", { name: "Rolling launch" });
    fireEvent.click(screen.getByRole("button", { name: "Create rolling coupon" }));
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
      screen.getByText("Applies to one subscription invoice. One redemption per customer."),
    ).toBeVisible();
    expect(screen.queryByLabelText("Consecutive eligible weekly periods")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save campaign" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) => call.url.pathname.endsWith("/coupons/rolling") && call.init.method === "POST",
        ),
      ).toBe(true),
    );
    const call = calls.find(
      (call) => call.url.pathname.endsWith("/coupons/rolling") && call.init.method === "POST",
    )!;
    const sent = JSON.parse(typeof call.init.body === "string" ? call.init.body : "") as {
      terms: Record<string, unknown>;
    };
    expect(sent).toMatchObject({
      code: "SPRING10",
      discountValue: "10",
      draft: true,
      active: false,
      reason: "Founder approved campaign",
      terms: { allActiveProducts: true },
    });
    expect(sent).not.toHaveProperty("weeklyPeriodStart");
    expect(sent.terms).not.toHaveProperty("eligiblePeriods");
    expect(sent.terms).not.toHaveProperty("perCustomerLimit");
    expect(new Headers(call.init.headers).get("x-csrf-token")).toBe("synthetic-csrf");
  });
  it("shows the privileged free indicator and requires credentials before issuing free terms", async () => {
    installFetch((url) => rollingHandlerFor(url, { ...rolling, discount_value: "100.00000000" }));
    render(<CouponsRoute />);
    await screen.findByRole("button", { name: "Rolling launch" });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByText("Privileged promotion approval required")).toBeVisible();
    expect(screen.getByLabelText("Coupon code")).toHaveAttribute("readonly");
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
    fireEvent.click(screen.getByRole("button", { name: "Create rolling coupon" }));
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
    fireEvent.click(screen.getByRole("button", { name: "Create rolling coupon" }));
    fireEvent.click(screen.getByRole("button", { name: "Preview prices" }));
    expect(await screen.findByText(/invalid coupon price preview/)).toBeVisible();
    expect(screen.getByLabelText("Campaign name")).toBeVisible();
  });
});

const rolling: Coupon = {
  ...c,
  id: "10000000-0000-4000-8000-000000000009",
  code_display: "ROLL10",
  campaign_name: "Rolling launch",
  discount_value: "10.00000000",
  weekly_period_start: null,
  starts_at: "2026-11-11T09:30:00Z",
  expires_at: "2026-11-18T09:30:00Z",
  state: "ACTIVE",
};
const rollingHandler = (url: URL) => rollingHandlerFor(url, rolling);
function rollingHandlerFor(url: URL, campaign: Coupon) {
  if (isCapabilitiesUrl(url)) return capabilitiesResponse();
  if (url.pathname.endsWith("/coupons"))
    return ok({ items: [campaign], page: 0, total: 1, nextPage: null });
  if (url.pathname.endsWith("/catalog")) return ok(catalog);
  if (url.pathname.endsWith("/estimate")) return ok(prices);
  if (url.pathname.endsWith("/redemptions") || url.pathname.endsWith("/audit")) return ok([]);
  return ok({
    campaign,
    state: "ACTIVE",
    stats: {
      pending: "0",
      released: "0",
      redeemed: "0",
      discounted: "0.00000000",
      cash: "0.00000000",
      free_grants: "0",
    },
  });
}
describe("COUPON002 rolling campaign rows drop calendar fields", () => {
  it("shows no weekly period or Monday wording on the detail of a rolling row", async () => {
    installFetch(rollingHandler);
    render(<CouponsRoute />);
    fireEvent.click(await screen.findByRole("button", { name: "Rolling launch" }));
    expect(
      await screen.findByText(
        /Applies to one subscription invoice\. One redemption per customer\./,
      ),
    ).toBeVisible();
    expect(screen.queryByText(/Weekly period starts/)).toBeNull();
    expect(screen.getByText(/Campaign window:/)).toBeVisible();
  });
  it("edits a rolling row without a Monday period field or a calendar field in the request", async () => {
    const { calls } = installFetch((url, init) =>
      init.method === "PATCH" ? ok(rolling) : rollingHandler(url),
    );
    render(<CouponsRoute />);
    await screen.findByRole("button", { name: "Rolling launch" });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.queryByLabelText("Weekly period starts (Monday UTC)")).toBeNull();
    expect(screen.getByText("Redemption window")).toBeVisible();
    expect(screen.queryByText(/Saturday/)).toBeNull();
    expect(screen.queryByLabelText(/Funded unlock/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Required audit reason"), {
      target: { value: "Founder approved window" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save campaign" }));
    await waitFor(() => expect(calls.some((call) => call.init.method === "PATCH")).toBe(true));
    const patch = calls.find((call) => call.init.method === "PATCH")!;
    const body = JSON.parse(typeof patch.init.body === "string" ? patch.init.body : "") as Record<
      string,
      unknown
    >;
    expect(body).not.toHaveProperty("weeklyPeriodStart");
    expect(body["startsAt"]).toBe("2026-11-11T09:30:00Z");
    // A rolling row is saved through the rolling route, not the legacy `PATCH /coupons/:id`.
    expect(patch.url.pathname).toBe(`/api/v1/admin/coupons/rolling/${rolling.id}`);
  });
});

describe("COUPON003 rolling campaigns use the rolling write routes", () => {
  interface Sent {
    terms: { purposes: string[] };
    startsAt: string;
    expiresAt: string;
    [key: string]: unknown;
  }
  const body = (call: { init: RequestInit }) =>
    JSON.parse(typeof call.init.body === "string" ? call.init.body : "") as Sent;

  it("creates a rolling campaign through POST /coupons/rolling with a window and no Monday period", async () => {
    const { calls } = installFetch((url, init) =>
      init.method === "POST" && url.pathname.endsWith("/coupons/rolling")
        ? ok(rolling)
        : rollingHandler(url),
    );
    render(<CouponsRoute />);
    await screen.findByRole("button", { name: "Rolling launch" });
    fireEvent.click(screen.getByRole("button", { name: "Create rolling coupon" }));
    expect(screen.queryByLabelText("Weekly period starts (Monday UTC)")).toBeNull();
    expect(screen.getByText("Redemption window")).toBeVisible();
    expect(screen.queryByLabelText(/Funded unlock/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Campaign name"), {
      target: { value: "Rolling spring" },
    });
    fireEvent.change(screen.getByLabelText("Coupon code"), { target: { value: "ROLLSPRING" } });
    fireEvent.change(screen.getByLabelText("Required audit reason"), {
      target: { value: "Founder approved rolling campaign" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save campaign" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) => call.init.method === "POST" && call.url.pathname.endsWith("/coupons/rolling"),
        ),
      ).toBe(true),
    );
    const post = calls.find(
      (call) => call.init.method === "POST" && call.url.pathname.endsWith("/coupons/rolling"),
    )!;
    expect(post.url.pathname).toBe("/api/v1/admin/coupons/rolling");
    const sent = body(post);
    expect(sent).toMatchObject({ code: "ROLLSPRING", draft: true, active: false });
    expect(sent).not.toHaveProperty("weeklyPeriodStart");
    expect(sent.terms.purposes).toEqual(["SUBSCRIPTION_PURCHASE", "SUBSCRIPTION_RENEWAL"]);
    expect(new Date(sent.startsAt).getTime()).toBeLessThan(new Date(sent.expiresAt).getTime());
    expect(
      calls.some((call) => call.init.method === "POST" && /\/coupons$/.test(call.url.pathname)),
    ).toBe(false);
  });

  it("says rolling campaigns are available after rolling billing goes live when the route answers 404", async () => {
    installFetch((url, init) =>
      init.method === "POST" && url.pathname.endsWith("/coupons/rolling")
        ? fail(404, "NOT_FOUND", "Cannot POST /api/v1/admin/coupons/rolling")
        : rollingHandler(url),
    );
    render(<CouponsRoute />);
    await screen.findByRole("button", { name: "Rolling launch" });
    fireEvent.click(screen.getByRole("button", { name: "Create rolling coupon" }));
    fireEvent.change(screen.getByLabelText("Campaign name"), {
      target: { value: "Rolling spring" },
    });
    fireEvent.change(screen.getByLabelText("Coupon code"), { target: { value: "ROLLSPRING" } });
    fireEvent.change(screen.getByLabelText("Required audit reason"), {
      target: { value: "Founder approved rolling campaign" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save campaign" }));
    expect(
      await screen.findByText(/available after rolling billing goes live\. Nothing was saved/),
    ).toBeVisible();
    // The form stays open so nothing typed is lost.
    expect(screen.getByLabelText("Campaign name")).toHaveValue("Rolling spring");
  });

  it.each(["PREPARING", "FROZEN"] as const)(
    "shows the not-live notice and sends nothing while the capability read says %s",
    async (phase) => {
      const { calls } = installFetch((url) =>
        isCapabilitiesUrl(url)
          ? capabilitiesResponse({ phase, generation: "0" })
          : rollingHandler(url),
      );
      render(<CouponsRoute />);
      await screen.findByRole("button", { name: "Rolling launch" });
      fireEvent.click(screen.getByRole("button", { name: "Create rolling coupon" }));
      fireEvent.change(screen.getByLabelText("Campaign name"), {
        target: { value: "Rolling spring" },
      });
      fireEvent.change(screen.getByLabelText("Coupon code"), { target: { value: "ROLLSPRING" } });
      fireEvent.change(screen.getByLabelText("Required audit reason"), {
        target: { value: "Founder approved rolling campaign" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save campaign" }));
      expect(
        await screen.findByText(/available after rolling billing goes live\. Nothing was saved/),
      ).toBeVisible();
      expect(
        calls.filter(
          (call) => call.init.method === "POST" && call.url.pathname.endsWith("/coupons/rolling"),
        ),
      ).toHaveLength(0);
    },
  );

  it("keeps a coupon domain 404 as an ordinary failure, not the not-live notice", async () => {
    installFetch((url, init) =>
      init.method === "PATCH"
        ? fail(404, "COUPON_NOT_FOUND", "Coupon was not found")
        : rollingHandler(url),
    );
    render(<CouponsRoute />);
    await screen.findByRole("button", { name: "Rolling launch" });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Required audit reason"), {
      target: { value: "Founder approved window" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save campaign" }));
    expect(await screen.findByText("Coupon was not found")).toBeVisible();
    expect(screen.queryByText(/rolling billing goes live/)).toBeNull();
  });

  it("deactivates a rolling row with a full rolling write, never the legacy action route", async () => {
    vi.spyOn(window, "prompt").mockReturnValue("Pausing for review");
    const { calls } = installFetch((url, init) =>
      init.method === "PATCH" ? ok({ ...rolling, active: false }) : rollingHandler(url),
    );
    render(<CouponsRoute />);
    await screen.findByRole("button", { name: "Rolling launch" });
    fireEvent.click(screen.getByRole("button", { name: "Deactivate" }));
    await waitFor(() => expect(calls.some((call) => call.init.method === "PATCH")).toBe(true));
    const patch = calls.find((call) => call.init.method === "PATCH")!;
    expect(patch.url.pathname).toBe(`/api/v1/admin/coupons/rolling/${rolling.id}`);
    expect(body(patch)).toMatchObject({
      code: "ROLL10",
      active: false,
      draft: false,
      reason: "Pausing for review",
      version: "0",
    });
    expect(body(patch)).not.toHaveProperty("weeklyPeriodStart");
    expect(calls.some((call) => call.url.pathname.endsWith("/deactivate"))).toBe(false);
  });

  it("keeps a calendar row as read-only history: deactivation only, on the history route", async () => {
    vi.spyOn(window, "prompt").mockReturnValue("Pausing for review");
    const legacy: Coupon = {
      ...c,
      campaign_name: "Legacy ten",
      discount_value: "10.00000000",
      state: "ACTIVE",
    };
    const { calls } = installFetch((url, init) => {
      if (init.method === "POST" && url.pathname.endsWith("/deactivate"))
        return ok({ ...legacy, active: false });
      if (url.pathname.endsWith("/coupons"))
        return ok({ items: [legacy], page: 0, total: 1, nextPage: null });
      return handler(url);
    });
    render(<CouponsRoute />);
    await screen.findByRole("button", { name: "Legacy ten" });
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Duplicate" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Activate" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Deactivate" }));
    await waitFor(() =>
      expect(calls.some((call) => call.url.pathname.endsWith("/deactivate"))).toBe(true),
    );
    const post = calls.find((call) => call.url.pathname.endsWith("/deactivate"))!;
    expect(post.url.pathname).toBe(`/api/v1/admin/coupons/${legacy.id}/deactivate`);
    expect(calls.some((call) => call.url.pathname.includes("/rolling"))).toBe(false);
  });
});
