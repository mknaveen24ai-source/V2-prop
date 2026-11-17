import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { firstProduct, fundedTrader, idem } from "../lib/fixtures.mjs";
import { PASSWORD, sql, surfaceClient } from "../lib/stack.mjs";

const PRIVILEGED = {
  balance: "1000000.00000000",
  role: "SUPER_ADMIN",
  status: "ACTIVE",
  price: "0.01",
  profitSplit: "100",
  kycStatus: "APPROVED",
  phase: "FUNDED",
  adminId: randomUUID(),
  userId: randomUUID(),
};
const each = Object.entries(PRIVILEGED);
// Secure: rejected (strict schema) or, if accepted, provably ignored (checked per test).
const rejectedOrIgnored = (response) => expect(response.status).toBeLessThan(500);

let t;
beforeAll(async () => {
  t = await fundedTrader({ kyc: "REQUIRED" });
});

describe("[Mass assignment] privileged fields in mutation bodies", () => {
  it.each(each)("register with %s is rejected", async (field, value) => {
    const response = await surfaceClient("trader").post("/api/v1/auth/register", {
      firstName: "M",
      lastName: "A",
      email: `ma-${randomUUID()}@example.test`,
      country: "IN",
      password: PASSWORD,
      passwordConfirmation: PASSWORD,
      acceptTerms: true,
      acceptPrivacy: true,
      acceptRiskDisclosure: true,
      acceptMarketing: false,
      [field]: value,
    });
    expect(response.status).toBe(400);
  });

  it.each([
    ...each,
    ["email", "takeover@example.test"],
    ["tokenVersion", "0"],
    ["emailVerifiedAt", null],
  ])("PATCH /me/profile with %s changes no privileged column", async (field, value) => {
    const before = await sql(
      "SELECT status,token_version::text,email_normalized,email_verified_at FROM users WHERE id=$1",
      [t.userId],
    );
    rejectedOrIgnored(
      await t.client.patch("/api/v1/me/profile", { firstName: "Changed", [field]: value }),
    );
    expect(
      await sql(
        "SELECT status,token_version::text,email_normalized,email_verified_at FROM users WHERE id=$1",
        [t.userId],
      ),
    ).toEqual(before);
  });

  it.each(each)("weekly purchase with %s is rejected", async (field, value) => {
    const product = await firstProduct(t.client);
    expect(
      (
        await t.client.post(
          "/api/v1/billing/subscriptions",
          { productId: product.id, weeks: 1, acceptCheckoutPolicies: true, [field]: value },
          idem(),
        )
      ).status,
    ).toBe(400);
  });

  it.each(each)("payout request with %s is rejected", async (field, value) => {
    const response = await t.client.post(
      "/api/v1/payouts",
      {
        fundedAccountId: t.fundedAccountId,
        requestedAmount: "1.00000000",
        password: PASSWORD,
        destination: {
          asset: "USDT",
          network: "TRC20",
          wallet: "TLvwJDLhiBc2d6gXsf8dNdPZD6THwmE3DQ",
          confirmWallet: "TLvwJDLhiBc2d6gXsf8dNdPZD6THwmE3DQ",
        },
        [field]: value,
      },
      idem(),
    );
    expect(response.status).toBe(400);
    expect(
      (
        await sql("SELECT count(*)::int n FROM payout_requests WHERE funded_account_id=$1", [
          t.fundedAccountId,
        ])
      )[0].n,
    ).toBe(0);
  });

  it.each(each)(
    "KYC submission with %s is rejected and the case stays REQUIRED",
    async (field, value) => {
      const response = await t.client.post(`/api/v1/kyc/${t.kycCaseId}/submissions`, {
        firstName: "K",
        lastName: "Y",
        dateOfBirth: "1990-01-01",
        residentialAddress: "x",
        countryCode: "IN",
        phone: "+911234567890",
        documents: ["GOVERNMENT_ID", "SELFIE", "PROOF_OF_ADDRESS"].map((kind) => ({
          kind,
          contentType: "image/png",
          base64: "iVBORw0KGgo=",
        })),
        [field]: value,
      });
      expect([400, 413]).toContain(response.status);
      expect((await sql("SELECT status FROM kyc_cases WHERE id=$1", [t.kycCaseId]))[0].status).toBe(
        "REQUIRED",
      );
    },
  );

  it.each([
    ...each,
    ["status", "CLOSED"],
    ["priority", "URGENT"],
    ["assignedAgentId", randomUUID()],
  ])("support ticket with %s is rejected", async (field, value) => {
    const response = await t.client.post(
      "/api/v1/support/tickets",
      { category: "TRADING", subject: "s", description: "d", [field]: value },
      idem(),
    );
    expect(response.status).toBe(400);
  });

  it.each(each)("order placement with %s is rejected", async (field, value) => {
    const response = await t.client.post(
      `/api/v1/trading/accounts/${t.accounts[0].public_account_id}/orders`,
      {
        orderType: "MARKET",
        side: "BUY",
        symbol: "EURUSD",
        requestedVolume: "0.01",
        [field]: value,
      },
    );
    expect(response.status).toBe(400);
  });
});

describe("[Commerce tampering]", () => {
  it.each([
    ["client price", { price: "0.01" }],
    ["client amount", { amount: "0.00000000" }],
    ["client currency", { currency: "BTC" }],
    ["client discount", { discountAmount: "9.00000000" }],
    ["negative quantity", { quantity: -1 }],
    ["two coupons", { couponCode: ["A", "B"] }],
    ["coupon plus affiliate", { couponCode: "NOPE10", affiliateCode: "NOPE" }],
  ])("weekly purchase with %s is refused", async (_label, change) => {
    const product = await firstProduct(t.client);
    const response = await t.client.post(
      "/api/v1/billing/subscriptions",
      { productId: product.id, weeks: 1, acceptCheckoutPolicies: true, ...change },
      idem(),
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  });

  it.each([
    ["unknown coupon", "NO-SUCH-COUPON"],
    ["SQL-ish coupon", "' OR 1=1 --"],
  ])("%s is refused", async (_label, couponCode) => {
    const product = await firstProduct(t.client);
    const response = await t.client.post(
      "/api/v1/billing/subscriptions",
      { productId: product.id, weeks: 1, acceptCheckoutPolicies: true, couponCode },
      idem(),
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  });

  it.each([
    ["price", { challengeProductId: randomUUID(), quantity: 1, price: "0.01" }],
    ["quantity 0", { challengeProductId: randomUUID(), quantity: 0 }],
    ["quantity 11", { challengeProductId: randomUUID(), quantity: 11 }],
    ["fractional quantity", { challengeProductId: randomUUID(), quantity: 1.5 }],
  ])("legacy challenge order with %s is rejected", async (_label, body) => {
    expect((await t.client.post("/api/v1/challenge-orders", body, idem())).status).toBe(400);
  });

  it("the server price is what the invoice charges", async () => {
    const product = await firstProduct(t.client);
    const subscription = (
      await t.client.post(
        "/api/v1/billing/subscriptions",
        { productId: product.id, weeks: 1, acceptCheckoutPolicies: true },
        idem(),
      )
    ).json.data;
    expect(subscription.amount).toBe(product.basePrice);
    const payment = (
      await t.client.post(
        `/api/v1/billing/obligations/${subscription.obligationId}/payments`,
        {},
        idem(),
      )
    ).json.data;
    expect(payment).toMatchObject({ amount: product.basePrice, currency: "USD" });
  });

  it("a payment cannot be created for a non-existent obligation", async () => {
    const response = await t.client.post(
      `/api/v1/billing/obligations/${randomUUID()}/payments`,
      {},
      idem(),
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  });
});
