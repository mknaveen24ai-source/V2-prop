/**
 * Own-account affiliate routes: trust boundaries with the services mocked (the service itself is
 * covered by `affiliate-withdrawal.integration.test.ts`). Nothing here sends funds.
 */
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { loadApiConfig } from "@propfirm/config/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErrorFilter } from "../../platform/http/api-error.filter.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { TraderAuthService } from "../auth/trader/index.js";
import { jurisdictionRestricted } from "../compliance/domain/index.js";
import { COMPLIANCE_GATES } from "../compliance/infrastructure/index.js";
import { AffiliateWithdrawalController } from "./affiliate-withdrawal.controller.js";
import {
  AffiliateWithdrawalError,
  AffiliateWithdrawalService,
} from "./affiliate-withdrawal-service.js";

const user = randomUUID();
const WALLET = "TJEh7TX8sNj5uq4hXKyYdTrnGmeeG48top";
const view = {
  id: randomUUID(),
  amount: "100.00000000",
  status: "REQUESTED",
  destinationNetwork: "TRC20",
  destinationAsset: "USDT",
  walletHashTail: "ab12",
  version: 0,
};

const service = {
  balanceForUser: vi.fn(() => Promise.resolve({ available: "125.00000000" })),
  listForUser: vi.fn(() => Promise.resolve([view])),
  request: vi.fn<(...args: unknown[]) => Promise<unknown>>(() =>
    Promise.resolve({ withdrawal: view, replayed: false }),
  ),
};
const auth = {
  authenticate: vi.fn((token: string) =>
    token === "trader-valid"
      ? Promise.resolve({ subjectId: user, sessionId: randomUUID() })
      : Promise.reject(new Error("AUTHENTICATION_REQUIRED")),
  ),
  rateLimitRequest: vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve()),
  verifyPasswordReentry: vi.fn<(...args: unknown[]) => Promise<boolean>>(() =>
    Promise.resolve(true),
  ),
};
const gates = {
  assertCheckoutAllowed: vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve()),
};
const clients = { database: { marker: "database" } };

@Module({
  controllers: [AffiliateWithdrawalController],
  providers: [
    { provide: RuntimeClients, useValue: clients },
    { provide: COMPLIANCE_GATES, useValue: gates },
    { provide: AffiliateWithdrawalService, useValue: service },
    { provide: TraderAuthService, useValue: auth },
  ],
})
class WithdrawalHost {}

describe("own-account affiliate routes", () => {
  let app: INestApplication;
  let url: string;
  const config = loadApiConfig();
  const csrf = "c".repeat(32);
  const cookie = `${AUTH_COOKIES.TRADER.access}=trader-valid; ${config.cookies.csrfCookieName}=${csrf}`;
  const headers = {
    "content-type": "application/json",
    cookie,
    origin: config.corsAllowedOrigins[0]!,
    "x-csrf-token": csrf,
    "idempotency-key": "withdrawal-controller-key",
  };
  const body = {
    amount: "100.00000000",
    password: "a correct password",
    destination: { asset: "USDT", network: "TRC20", wallet: WALLET, confirmWallet: WALLET },
  };

  beforeAll(async () => {
    app = await NestFactory.create(WithdrawalHost, { logger: false, abortOnError: false });
    app.setGlobalPrefix("api/v1");
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, "127.0.0.1");
    url = await app.getUrl();
  });
  afterAll(async () => {
    if (app) await app.close();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    auth.verifyPasswordReentry.mockResolvedValue(true);
    service.request.mockResolvedValue({ withdrawal: view, replayed: false });
  });

  const codeOf = async (response: Response): Promise<string> =>
    ((await response.json()) as { error: { code: string } }).error.code;

  const post = (payload: unknown, extra: Record<string, string> = {}) =>
    fetch(`${url}/api/v1/affiliate/withdrawals`, {
      method: "POST",
      headers: { ...headers, ...extra },
      body: JSON.stringify(payload),
    });

  it("requires the trader session for balance and history", async () => {
    expect((await fetch(`${url}/api/v1/affiliate/balance`)).status).toBe(401);
    const balance = await fetch(`${url}/api/v1/affiliate/balance`, { headers: { cookie } });
    expect(balance.status).toBe(200);
    expect(service.balanceForUser).toHaveBeenCalledWith(user);
    const history = await fetch(`${url}/api/v1/affiliate/withdrawals`, { headers: { cookie } });
    expect(((await history.json()) as { data: unknown }).data).toEqual([view]);
    expect(service.listForUser).toHaveBeenCalledWith(user);
  });

  it("refuses without CSRF, without a session or without an idempotency key before any money step", async () => {
    expect((await post(body, { "x-csrf-token": "wrong" })).status).toBe(403);
    expect((await post(body, { cookie: `${config.cookies.csrfCookieName}=${csrf}` })).status).toBe(
      401,
    );
    const noKey = await post(body, { "idempotency-key": "" });
    expect(noKey.status).toBe(400);
    expect(await codeOf(noKey)).toBe("IDEMPOTENCY_KEY_REQUIRED");
    expect(auth.verifyPasswordReentry).not.toHaveBeenCalled();
    expect(service.request).not.toHaveBeenCalled();
  });

  it("rejects unknown fields and a malformed amount at validation", async () => {
    expect((await post({ ...body, userId: randomUUID() })).status).toBe(400);
    expect((await post({ ...body, amount: "100" })).status).toBe(400);
    expect((await post({ ...body, amount: "-100.00000000" })).status).toBe(400);
    expect(service.request).not.toHaveBeenCalled();
  });

  it("requires password re-entry and the jurisdiction gate, in that order, before the service", async () => {
    auth.verifyPasswordReentry.mockResolvedValue(false);
    const wrong = await post(body);
    expect(await codeOf(wrong)).toBe("PAYOUT_PASSWORD_REENTRY_REQUIRED");
    expect(gates.assertCheckoutAllowed).not.toHaveBeenCalled();
    auth.verifyPasswordReentry.mockResolvedValue(true);
    gates.assertCheckoutAllowed.mockRejectedValueOnce(jurisdictionRestricted(["DECLARED"]));
    const blocked = await post(body);
    expect(blocked.status).toBe(403);
    expect(service.request).not.toHaveBeenCalled();
  });

  it("passes the server-side owner and key, and never echoes the wallet", async () => {
    const response = await post(body);
    expect(response.status).toBe(201);
    const text = await response.text();
    expect(text).not.toContain(WALLET);
    expect((JSON.parse(text) as { data: { withdrawal: unknown } }).data.withdrawal).toEqual(view);
    expect(auth.rateLimitRequest).toHaveBeenCalledWith("payout-request", expect.any(String), user);
    expect(service.request).toHaveBeenCalledWith(user, {
      amount: "100.00000000",
      destination: body.destination,
      idempotencyKey: "withdrawal-controller-key",
    });
  });

  it("answers service refusals with public, status-correct codes", async () => {
    service.request.mockRejectedValueOnce(new AffiliateWithdrawalError("WITHDRAWAL_BELOW_MINIMUM"));
    const below = await post(body);
    expect(below.status).toBe(400);
    expect(await codeOf(below)).toBe("AFFILIATE_WITHDRAWAL_BELOW_MINIMUM");
    service.request.mockRejectedValueOnce(
      new AffiliateWithdrawalError("WITHDRAWAL_INSUFFICIENT_AVAILABLE"),
    );
    const poor = await post(body);
    expect(poor.status).toBe(409);
    expect(await codeOf(poor)).toBe("AFFILIATE_WITHDRAWAL_INSUFFICIENT_AVAILABLE");
    service.request.mockRejectedValueOnce(new AffiliateWithdrawalError("IDEMPOTENCY_CONFLICT"));
    const conflict = await post(body);
    expect(conflict.status).toBe(409);
    expect(await codeOf(conflict)).toBe("IDEMPOTENCY_CONFLICT");
  });
});
