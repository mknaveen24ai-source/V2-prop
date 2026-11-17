import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { fundedTrader, idem, purchasedTrader } from "../lib/fixtures.mjs";
import { sql } from "../lib/stack.mjs";

// A must never read or act on B's resources. Secure = 403/404 and none of B's identifiers echoed.
let a, b;
const leaks = (response) =>
  [b.userId, b.challengeId, b.accounts[0].public_account_id, b.fundedAccountId, b.payment.paymentId]
    .filter(Boolean)
    .some((secret) => response.text.includes(secret));
// `allowed` narrows the statuses for a request that is well formed, so a 400 (schema refusal)
// cannot pass for a refused ownership check.
const denied = (response, allowed = [400, 403, 404, 409]) => {
  expect(allowed).toContain(response.status);
  expect(leaks(response)).toBe(false);
};

beforeAll(async () => {
  a = await purchasedTrader();
  b = await fundedTrader({ kyc: "REQUIRED" });
  b.order = (await b.client.get("/api/v1/challenge-orders")).json.data[0];
  b.ticket = (
    await b.client.post(
      "/api/v1/support/tickets",
      { category: "TRADING", subject: "B private", description: "B private ticket body" },
      idem(),
    )
  ).json.data;
  if (!b.ticket?.id) throw new Error("ticket fixture failed");
});

describe("[IDOR] trader A against trader B's resources", () => {
  it.each(["/snapshot", "/entitlement", "/orders", "/positions", "/trade-history", "/analytics"])(
    "GET B's trading account %s",
    async (suffix) => {
      denied(
        await a.client.get(`/api/v1/trading/accounts/${b.accounts[0].public_account_id}${suffix}`),
      );
    },
  );

  it("places, cancels or closes nothing on B's account", async () => {
    const account = `/api/v1/trading/accounts/${b.accounts[0].public_account_id}`;
    denied(
      await a.client.post(`${account}/orders`, {
        orderType: "MARKET",
        side: "BUY",
        symbol: "EURUSD",
        requestedVolume: "0.01",
      }),
    );
    denied(await a.client.post(`${account}/orders/${randomUUID()}/cancel`, {}));
    denied(await a.client.post(`${account}/positions/${randomUUID()}/close`, {}));
  });

  it("GET B's challenge, phases and order", async () => {
    denied(await a.client.get(`/api/v1/challenges/${b.challengeId}`));
    denied(await a.client.get(`/api/v1/challenges/${b.challengeId}/phases`));
    denied(await a.client.get(`/api/v1/challenge-orders/${b.order.id}`));
    denied(await a.client.get(`/api/v1/challenge-checkouts/${b.order.checkoutId}/payment`));
  });

  it("GET/act on B's billing payment, subscription and obligation", async () => {
    denied(await a.client.get(`/api/v1/billing/payments/${b.payment.paymentId}`));
    denied(
      await a.client.get(
        `/api/v1/billing/subscriptions/${b.subscription.subscriptionId}/eligibility`,
      ),
    );
    denied(
      await a.client.post(
        `/api/v1/billing/obligations/${b.subscription.obligationId}/payments`,
        {},
        idem(),
      ),
    );
    denied(
      await a.client.post(
        `/api/v1/billing/subscriptions/${b.subscription.subscriptionId}/renewals`,
        { weeks: 1 },
        idem(),
      ),
    );
  });

  it("reads B's payout eligibility and requests no payout from B's funded account", async () => {
    denied(await a.client.get(`/api/v1/payouts/eligibility?fundedAccountId=${b.fundedAccountId}`));
    const before = await sql(
      "SELECT count(*)::int n FROM payout_requests WHERE funded_account_id=$1",
      [b.fundedAccountId],
    );
    denied(
      await a.client.post(
        "/api/v1/payouts",
        {
          fundedAccountId: b.fundedAccountId,
          requestedAmount: "1.00000000",
          password: "Security-Suite-Password-1!",
          destination: {
            asset: "USDT",
            network: "TRC20",
            wallet: "THkVAvcZd3WJQv3hSBFfhLm6nNpGKFUgyN",
            confirmWallet: "THkVAvcZd3WJQv3hSBFfhLm6nNpGKFUgyN",
          },
        },
        idem(),
      ),
      [403, 404, 409],
    );
    expect(
      await sql("SELECT count(*)::int n FROM payout_requests WHERE funded_account_id=$1", [
        b.fundedAccountId,
      ]),
    ).toEqual(before);
  });

  it("submits no KYC into B's case", async () => {
    denied(
      await a.client.post(`/api/v1/kyc/${b.kycCaseId}/submissions`, {
        firstName: "A",
        lastName: "A",
        dateOfBirth: "1990-01-01",
        residentialAddress: "x",
        countryCode: "IN",
        phone: "+911234567890",
        documents: ["GOVERNMENT_ID", "SELFIE", "PROOF_OF_ADDRESS"].map((kind) => ({
          kind,
          contentType: "image/png",
          base64: "iVBORw0KGgo=",
        })),
      }),
    );
    expect((await sql("SELECT status FROM kyc_cases WHERE id=$1", [b.kycCaseId]))[0].status).toBe(
      "REQUIRED",
    );
  });

  it("reads, replies to or reopens none of B's support tickets", async () => {
    denied(await a.client.get(`/api/v1/support/tickets/${b.ticket.id}`));
    denied(
      await a.client.post(
        `/api/v1/support/tickets/${b.ticket.id}/messages`,
        { message: "A was here" },
        idem(),
      ),
    );
    denied(await a.client.post(`/api/v1/support/tickets/${b.ticket.id}/reopen`, {}, idem()));
    const messages = await sql(
      "SELECT count(*)::int n FROM support_ticket_messages WHERE body ILIKE '%A was here%'",
    ).catch(() => [{ n: 0 }]);
    expect(messages[0].n).toBe(0);
  });

  it("revokes none of B's sessions", async () => {
    const [session] = await sql(
      "SELECT id::text FROM trader_sessions WHERE user_id=$1 AND revoked_at IS NULL",
      [b.userId],
    );
    // The route answers uniformly (no existence oracle); the property is that nothing changes for B.
    const response = await a.client.delete(`/api/v1/auth/sessions/${session.id}`);
    expect(leaks(response)).toBe(false);
    expect(
      (await sql("SELECT revoked_at FROM trader_sessions WHERE id=$1", [session.id]))[0].revoked_at,
    ).toBeNull();
    expect((await b.client.get("/api/v1/me")).status).toBe(200);
  });

  it("A's own list endpoints contain none of B's identifiers", async () => {
    for (const path of [
      "/api/v1/trading/accounts",
      "/api/v1/challenges",
      "/api/v1/challenge-orders",
      "/api/v1/billing/dashboard",
      "/api/v1/funded",
      "/api/v1/payouts",
      "/api/v1/support/tickets",
      "/api/v1/kyc",
      "/api/v1/auth/sessions",
      "/api/v1/competitions/rewards/me",
      "/api/v1/billing/affiliate",
    ]) {
      const response = await a.client.get(path);
      expect(response.status, path).toBe(200);
      expect(leaks(response), path).toBe(false);
    }
  });

  it("competition entry reads with an unknown competition are refused (no competitions exist in this stack)", async () => {
    for (const suffix of ["", "/my-entry", "/entry", "/leaderboard/me"])
      expect(
        (await a.client.get(`/api/v1/competitions/${randomUUID()}${suffix}`)).status,
      ).toBeGreaterThanOrEqual(400);
  });
});
