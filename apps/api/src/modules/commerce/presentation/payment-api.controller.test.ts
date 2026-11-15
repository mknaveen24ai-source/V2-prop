import { describe, expect, it, vi } from "vitest";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import type { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import type { TraderAuthService } from "../../auth/trader/index.js";
import type { ComplianceGates } from "../../compliance/infrastructure/index.js";
import type { PolicyService } from "../../policies/application/index.js";
import type { InitiateChallengePaymentUseCase } from "../application/index.js";
import { CommerceApiUseCases } from "../application/commerce-api-use-cases.js";
import type { CreateChallengeOrderUseCase } from "../application/create-challenge-order.js";
import type { CommerceReadPort } from "../application/ports.js";
import { PaymentApiController } from "./payment-api.controller.js";

vi.mock("@propfirm/config/server", () => ({
  loadApiConfig: () => ({
    corsAllowedOrigins: ["http://localhost:3001"],
    cookies: { csrfCookieName: "pf_csrf" },
  }),
}));
vi.mock("../../../platform/security/origin-csrf.js", () => ({ assertCsrf: vi.fn() }));

const CHECKOUT = "0a4f2c1e-8d54-4f35-9a53-0c1d6a7a3b11";
const request = {
  headers: { cookie: `${AUTH_COOKIES.TRADER.access}=token`, "user-agent": "agent" },
  ip: "203.0.113.9",
} as never;

function setup(options: { gateRefuses?: boolean } = {}) {
  const calls: string[] = [];
  const execute = vi.fn(() => {
    calls.push("initiate");
    return Promise.resolve({ ok: true });
  });
  const assertCheckoutAllowed = vi.fn(() => {
    calls.push("gate");
    return options.gateRefuses === true
      ? Promise.reject(new Error("COUNTRY_RESTRICTED"))
      : Promise.resolve();
  });
  const recordCheckoutAcceptances = vi.fn(() => {
    calls.push("record");
    return Promise.resolve();
  });
  const controller = new PaymentApiController(
    { execute } as unknown as InitiateChallengePaymentUseCase,
    { execute: vi.fn() } as never,
    {
      authenticate: () => Promise.resolve({ subjectId: "user-1" }),
      rateLimitRequest: () => Promise.resolve(),
    } as unknown as TraderAuthService,
    { database: {}, connect: () => Promise.resolve() } as unknown as RuntimeClients,
    { assertCheckoutAllowed } as unknown as ComplianceGates,
    { recordCheckoutAcceptances } as unknown as PolicyService,
  );
  return { controller, calls, execute, assertCheckoutAllowed, recordCheckoutAcceptances };
}

describe("legacy challenge-checkout payment route (S-16)", () => {
  it("refuses a payment without the policy acceptance before any gate or provider call", async () => {
    const s = setup();
    await expect(s.controller.start(CHECKOUT, {}, "key-1", request)).rejects.toMatchObject({
      code: "POLICY_CHECKOUT_ACCEPTANCE_REQUIRED",
    });
    expect(s.calls).toEqual([]);
  });

  it("refuses a payment when acceptance is false", async () => {
    const s = setup();
    await expect(
      s.controller.start(CHECKOUT, { acceptCheckoutPolicies: false }, "key-1", request),
    ).rejects.toMatchObject({ code: "POLICY_CHECKOUT_ACCEPTANCE_REQUIRED" });
    expect(s.execute).not.toHaveBeenCalled();
  });

  it("refuses a restricted country before recording acceptance or starting the provider invoice", async () => {
    const s = setup({ gateRefuses: true });
    await expect(
      s.controller.start(CHECKOUT, { acceptCheckoutPolicies: true }, "key-1", request),
    ).rejects.toThrow("COUNTRY_RESTRICTED");
    expect(s.calls).toEqual(["gate"]);
  });

  it("gates, records the acceptance, then starts the payment", async () => {
    const s = setup();
    await s.controller.start(CHECKOUT, { acceptCheckoutPolicies: true }, "key-1", request);
    expect(s.calls).toEqual(["gate", "record", "initiate"]);
    expect(s.assertCheckoutAllowed).toHaveBeenCalledWith(expect.anything(), {
      userId: "user-1",
      ip: "203.0.113.9",
    });
  });
});

describe("legacy order creation is refused before persistence (S-16, P0-7 note)", () => {
  function useCases() {
    const execute = vi.fn();
    const reads = {} as CommerceReadPort;
    const api = new CommerceApiUseCases(
      reads,
      { execute } as unknown as CreateChallengeOrderUseCase,
      {} as never,
    );
    return { api, execute };
  }

  it("refuses a single legacy order and never reaches the order use case", async () => {
    const { api, execute } = useCases();
    await expect(
      api.createChallengeOrder({
        userId: "u" as never,
        idempotencyKey: "k",
        challengeProductId: "p" as never,
        quantity: 1,
      }),
    ).rejects.toThrow("WEEKLY_SUBSCRIPTION_PURCHASE_REQUIRED");
    expect(execute).not.toHaveBeenCalled();
  });

  it("refuses a bundle legacy order and never reaches the order use case", async () => {
    const { api, execute } = useCases();
    await expect(
      api.createChallengeOrder({
        userId: "u" as never,
        idempotencyKey: "k",
        items: [{ challengeProductId: "p" as never, quantity: 2 }],
      }),
    ).rejects.toThrow("WEEKLY_SUBSCRIPTION_PURCHASE_REQUIRED");
    expect(execute).not.toHaveBeenCalled();
  });
});
