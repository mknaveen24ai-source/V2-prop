import { afterEach, describe, expect, it, vi } from "vitest";
import {
  adminRollingActionLive,
  readAdminBillingCapabilities,
} from "../lib/billing-capabilities-api";
import {
  ROLLING_COUPONS_NOT_LIVE,
  couponAction,
  saveCoupon,
  type Coupon,
  type CouponDraft,
} from "../lib/coupon-api";
import { PROCEED_NOT_LIVE_TEXT, proceedPayout } from "../lib/payout-proceed-api";
import { fail, installFetch, ok } from "./fixtures";
import {
  capabilitiesResponse,
  isCapabilitiesUrl,
  liveCapabilities,
} from "./rolling-capability-fixture";

afterEach(() => vi.unstubAllGlobals());

const draft: CouponDraft = {
  code: "ROLLSPRING",
  campaignName: "Rolling spring",
  description: "",
  discountType: "PERCENTAGE",
  discountValue: "10.00000000",
  active: true,
  draft: false,
  startsAt: "2026-11-09T00:00:00Z",
  expiresAt: "2026-12-09T00:00:00Z",
  globalUsageLimit: null,
  budget: null,
  terms: {
    productIds: [],
    accountSizes: [],
    allActiveProducts: true,
    purposes: ["SUBSCRIPTION_PURCHASE"],
    firstPurchaseOnly: false,
    customerIds: [],
  },
  reason: "Founder approved rolling campaign",
};
const proceedBody = {
  expectedPayoutVersion: "3",
  expectedLifecycleVersion: "5",
  reason: "Hold lifted after review",
};
const UNLIVE = [
  ["PREPARING", { phase: "PREPARING", generation: "0" }],
  ["FROZEN", { phase: "FROZEN", generation: "0" }],
] as const;

function serve(capability: () => Response, rest: (url: URL) => Response = () => ok({})) {
  return installFetch((url) => (isCapabilitiesUrl(url) ? capability() : rest(url)));
}
const sent = (calls: { url: URL; init: RequestInit }[], suffix: string) =>
  calls.filter((call) => call.url.pathname.endsWith(suffix) && call.init.method !== "GET");

describe("Admin capability client", () => {
  it("reads GET /admin/billing/capabilities as an authenticated admin request", async () => {
    const { calls } = serve(() => capabilitiesResponse());
    await expect(readAdminBillingCapabilities()).resolves.toMatchObject({ phase: "LIVE" });
    expect(calls[0]?.url.pathname).toBe("/api/v1/admin/billing/capabilities");
    expect(calls[0]?.init.credentials).toBe("include");
  });

  it.each(UNLIVE)("is not live in %s even though the booleans are true", async (_name, over) => {
    serve(() => capabilitiesResponse(over));
    for (const action of ["rollingSale", "payoutProceed", "affiliateWithdrawals"] as const)
      expect(await adminRollingActionLive(action)).toBe(false);
  });

  it("is live per action only at LIVE with the boolean true", async () => {
    serve(() => capabilitiesResponse({ payoutProceed: false }));
    expect(await adminRollingActionLive("rollingSale")).toBe(true);
    expect(await adminRollingActionLive("payoutProceed")).toBe(false);
  });

  it.each([
    ["a 500", () => fail(500, "INTERNAL", "boom")],
    ["a 403", () => fail(403, "FORBIDDEN", "no")],
    ["an unknown phase", () => capabilitiesResponse({ phase: "ARMED" })],
    ["an extra key", () => capabilitiesResponse({ unexpected: true })],
    ["a response without meta", () => new Response(JSON.stringify({ data: liveCapabilities }))],
  ])("fails closed on %s", async (_name, response) => {
    serve(response);
    expect(await adminRollingActionLive("rollingSale")).toBe(false);
  });
});

describe("Admin rolling coupon write gate", () => {
  it.each(UNLIVE)("refuses to send the rolling coupon in %s", async (_name, over) => {
    const { calls } = serve(() => capabilitiesResponse(over));
    await expect(saveCoupon(draft)).rejects.toMatchObject({
      code: "ROLLING_COUPONS_NOT_LIVE",
      message: ROLLING_COUPONS_NOT_LIVE,
    });
    expect(sent(calls, "/coupons/rolling")).toHaveLength(0);
  });

  it("refuses to send it when the capability read fails", async () => {
    const { calls } = serve(() => fail(503, "UNAVAILABLE", "down"));
    await expect(saveCoupon(draft)).rejects.toMatchObject({ code: "ROLLING_COUPONS_NOT_LIVE" });
    expect(sent(calls, "/coupons/rolling")).toHaveLength(0);
  });

  it("sends the rolling coupon once LIVE", async () => {
    const { calls } = serve(
      () => capabilitiesResponse(),
      (url) => (url.pathname.endsWith("/coupons/rolling") ? ok({ id: "c1" }) : ok({})),
    );
    await expect(saveCoupon(draft)).resolves.toMatchObject({ id: "c1" });
    expect(sent(calls, "/coupons/rolling")).toHaveLength(1);
  });

  it("leaves the history-only calendar deactivation ungated and refuses every other calendar write", async () => {
    const calendar = {
      id: "10000000-0000-4000-8000-000000000001",
      version: "3",
      weekly_period_start: "2026-10-19T00:00:00Z",
    } as Coupon;
    const { calls } = serve(
      () => fail(503, "UNAVAILABLE", "down"),
      (url) => (url.pathname.endsWith("/deactivate") ? ok({ id: "legacy" }) : ok({})),
    );
    await expect(couponAction(calendar, "deactivate", "Pausing")).resolves.toMatchObject({
      id: "legacy",
    });
    await expect(couponAction(calendar, "activate", "Resume")).rejects.toThrow(/history/);
    await expect(couponAction(calendar, "duplicate", "Copy")).rejects.toThrow(/history/);
    expect(calls.some((call) => isCapabilitiesUrl(call.url))).toBe(false);
  });
});

describe("Admin payout Proceed command gate", () => {
  const payoutId = "85000000-0000-4000-8000-000000000001";
  it.each(UNLIVE)("sends no Proceed command in %s", async (_name, over) => {
    const { calls } = serve(() => capabilitiesResponse(over));
    await expect(proceedPayout(payoutId, proceedBody, "proof", "key-1")).rejects.toMatchObject({
      code: "PAYOUT_PROCEED_NOT_LIVE",
      message: PROCEED_NOT_LIVE_TEXT,
    });
    expect(sent(calls, "/proceed")).toHaveLength(0);
  });

  it("sends no Proceed command when payoutProceed is false or the read fails", async () => {
    const first = serve(() => capabilitiesResponse({ payoutProceed: false }));
    await expect(proceedPayout(payoutId, proceedBody, "proof", "key-1")).rejects.toMatchObject({
      code: "PAYOUT_PROCEED_NOT_LIVE",
    });
    expect(sent(first.calls, "/proceed")).toHaveLength(0);
    const second = serve(() => fail(500, "INTERNAL", "boom"));
    await expect(proceedPayout(payoutId, proceedBody, "proof", "key-2")).rejects.toMatchObject({
      code: "PAYOUT_PROCEED_NOT_LIVE",
    });
    expect(sent(second.calls, "/proceed")).toHaveLength(0);
  });
});
