import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { idem } from "../lib/fixtures.mjs";
import { loginTrader, PASSWORD, surfaceClient } from "../lib/stack.mjs";

// S-07: each abuse-prone mutation has a per-account window (AUTH_RATE_LIMIT_MAX_ATTEMPTS,
// default 10 per 60 s). The stack widens only the per-IP budget because every test shares
// 127.0.0.1; the per-IP window is covered by apps/api auth-persistence integration tests.
const ACCOUNT_LIMIT = 10;

/** Sends one request more than the account budget and returns every status. */
async function overBudget(send) {
  const responses = [];
  for (let attempt = 0; attempt <= ACCOUNT_LIMIT; attempt += 1) responses.push(await send());
  return responses;
}

function expectLimitedOnlyAtTheEnd(responses) {
  const allowed = responses.slice(0, ACCOUNT_LIMIT);
  expect(allowed.map((response) => response.status)).not.toContain(429);
  expect(allowed.every((response) => response.status < 500)).toBe(true);
  const last = responses.at(-1);
  expect(last.status).toBe(429);
  expect(last.json?.error?.code).toBe("RATE_LIMITED");
}

const registration = (email) => ({
  firstName: "Rate",
  lastName: "Limit",
  email,
  country: "IN",
  password: PASSWORD,
  passwordConfirmation: PASSWORD,
  acceptTerms: true,
  acceptPrivacy: true,
  acceptRiskDisclosure: true,
  acceptMarketing: false,
});

describe("[S-07] per-account rate limits on abuse-prone mutations", () => {
  it("limits registration attempts for one email", async () => {
    const client = surfaceClient("trader");
    const email = `rate-${randomUUID()}@example.test`;
    expectLimitedOnlyAtTheEnd(
      await overBudget(() => client.post("/api/v1/auth/register", registration(email))),
    );
  });

  it.each(["resend-verification", "forgot-password"])(
    "limits %s requests for one email",
    async (path) => {
      const client = surfaceClient("trader");
      const email = `rate-${randomUUID()}@example.test`;
      expectLimitedOnlyAtTheEnd(
        await overBudget(() => client.post(`/api/v1/auth/${path}`, { email })),
      );
    },
  );

  it("limits payout requests for one trader", async () => {
    const trader = await loginTrader();
    const body = {
      fundedAccountId: randomUUID(),
      requestedAmount: "100.00000000",
      password: PASSWORD,
      destination: {
        asset: "USDT",
        network: "TRON_TRC20",
        wallet: "TChMozZSfdHUjtX8ZjLzMCVbudf1gJ9qUj",
        confirmWallet: "TChMozZSfdHUjtX8ZjLzMCVbudf1gJ9qUj",
      },
    };
    expectLimitedOnlyAtTheEnd(
      await overBudget(() => trader.client.post("/api/v1/payouts", body, idem())),
    );
  });

  it("limits KYC submissions for one trader", async () => {
    const trader = await loginTrader();
    const document = (kind) => ({ kind, contentType: "image/png", base64: "iVBORw0KGgo=" });
    const body = {
      firstName: "Rate",
      lastName: "Limit",
      dateOfBirth: "1990-01-01",
      residentialAddress: "1 Rate Limit Street",
      countryCode: "IN",
      phone: "+911234567890",
      documents: [document("GOVERNMENT_ID"), document("SELFIE"), document("PROOF_OF_ADDRESS")],
    };
    const caseId = randomUUID();
    expectLimitedOnlyAtTheEnd(
      await overBudget(() => trader.client.post(`/api/v1/kyc/${caseId}/submissions`, body)),
    );
  });

  it("limits checkout across challenge orders and weekly billing for one trader", async () => {
    const trader = await loginTrader();
    const productId = randomUUID();
    let attempt = 0;
    expectLimitedOnlyAtTheEnd(
      await overBudget(() =>
        attempt++ % 2 === 0
          ? trader.client.post(
              "/api/v1/challenge-orders",
              { challengeProductId: productId, quantity: 1 },
              idem(),
            )
          : trader.client.post(
              "/api/v1/billing/subscriptions",
              { productId, weeks: 1, acceptCheckoutPolicies: true },
              idem(),
            ),
      ),
    );
  });
});
