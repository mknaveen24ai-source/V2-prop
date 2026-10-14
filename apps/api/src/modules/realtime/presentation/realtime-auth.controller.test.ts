import { describe, expect, it, vi } from "vitest";
import type { TraderAuthService } from "../../auth/trader/index.js";
import type { RealtimeTicketService } from "../application/realtime-ticket.service.js";
import {
  InternalRealtimeTicketController,
  RealtimeAuthController,
} from "./realtime-auth.controller.js";

Object.assign(process.env, {
  APP_ENV: "test",
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://test:test@127.0.0.1:5433/test",
  REDIS_URL: "redis://127.0.0.1:6380",
});

const CSRF = "csrf-token-with-at-least-thirty-two-characters";
const PRINCIPAL = Object.freeze({
  subjectId: "user-1",
  sessionId: "session-1",
  tokenVersion: 1n,
  surface: "TRADER" as const,
  role: "TRADER" as const,
});

function request(cookie: string) {
  return {
    headers: {
      cookie,
      origin: "http://localhost:3000",
      "x-csrf-token": CSRF,
    },
    requestId: "request-1",
  };
}

describe("RealtimeAuthController", () => {
  it("rejects an unauthenticated browser before ticket issuance", async () => {
    const auth = {
      authenticate: vi.fn(),
      rateLimit: vi.fn(),
    };
    const tickets = { issue: vi.fn() };
    const controller = new RealtimeAuthController(
      auth as unknown as TraderAuthService,
      tickets as unknown as RealtimeTicketService,
    );

    await expect(controller.issue(request(`pf_csrf=${CSRF}`))).rejects.toThrow(
      "AUTHENTICATION_REQUIRED",
    );
    expect(tickets.issue).not.toHaveBeenCalled();
  });

  it("mints one rate-limited ticket from a valid cookie session without returning either JWT cookie", async () => {
    const auth = {
      authenticate: vi.fn().mockResolvedValue(PRINCIPAL),
      rateLimit: vi.fn().mockResolvedValue(undefined),
    };
    const tickets = {
      issue: vi.fn().mockResolvedValue({ ticket: "opaque-ticket", expiresIn: 30 }),
    };
    const controller = new RealtimeAuthController(
      auth as unknown as TraderAuthService,
      tickets as unknown as RealtimeTicketService,
    );

    const result = await controller.issue(
      request(`pf_trader_access=access-jwt; pf_trader_refresh=refresh-secret; pf_csrf=${CSRF}`),
    );

    expect(auth.authenticate).toHaveBeenCalledWith("access-jwt");
    expect(auth.rateLimit).toHaveBeenCalledWith("realtime-ticket", "user-1", "session-1");
    expect(result).toEqual({
      data: { ticket: "opaque-ticket", expiresIn: 30 },
      meta: { requestId: "request-1" },
    });
    expect(JSON.stringify(result)).not.toContain("access-jwt");
    expect(JSON.stringify(result)).not.toContain("refresh-secret");
  });

  it("cannot mint when session validation reports revocation", async () => {
    const auth = {
      authenticate: vi.fn().mockRejectedValue(new Error("SESSION_INVALID")),
      rateLimit: vi.fn(),
    };
    const tickets = { issue: vi.fn() };
    const controller = new RealtimeAuthController(
      auth as unknown as TraderAuthService,
      tickets as unknown as RealtimeTicketService,
    );

    await expect(
      controller.issue(request(`pf_trader_access=revoked; pf_csrf=${CSRF}`)),
    ).rejects.toThrow("SESSION_INVALID");
    expect(tickets.issue).not.toHaveBeenCalled();
  });
});

describe("InternalRealtimeTicketController", () => {
  it("allows only the authenticated non-browser Engine to consume a ticket", async () => {
    const tickets = {
      consume: vi.fn().mockResolvedValue({ userId: "user-1" }),
    };
    const controller = new InternalRealtimeTicketController(
      tickets as unknown as RealtimeTicketService,
    );
    const secret =
      process.env["INTERNAL_SERVICE_AUTH_SECRET"] ??
      "bG9jYWwtb25seS1pbnRlcm5hbC1zZXJ2aWNlLWtleS12MSEh";

    await expect(
      controller.consume({ ticket: "x".repeat(43) }, `Bearer ${secret}`, undefined),
    ).resolves.toEqual({ data: { userId: "user-1" } });
    await expect(
      controller.consume({ ticket: "x".repeat(43) }, "Bearer wrong", undefined),
    ).rejects.toMatchObject({ code: "INTERNAL_AUTHENTICATION_FAILED" });
    await expect(
      controller.consume({ ticket: "x".repeat(43) }, `Bearer ${secret}`, "http://localhost:3000"),
    ).rejects.toMatchObject({ code: "INTERNAL_AUTHENTICATION_FAILED" });
    expect(tickets.consume).toHaveBeenCalledTimes(1);
  });
  it("allows only an authenticated non-browser Engine to validate live session authority", async () => {
    const identity = { userId: "user-1", sessionId: "session-1", tokenVersion: "1" };
    const tickets = {
      validate: vi
        .fn()
        .mockResolvedValue({ ...identity, sessionExpiresAt: "2099-01-01T00:00:00.000Z" }),
    };
    const controller = new InternalRealtimeTicketController(
      tickets as unknown as RealtimeTicketService,
    );
    const secret =
      process.env["INTERNAL_SERVICE_AUTH_SECRET"] ??
      "bG9jYWwtb25seS1pbnRlcm5hbC1zZXJ2aWNlLWtleS12MSEh";
    await expect(controller.validate(identity, "Bearer wrong", undefined)).rejects.toMatchObject({
      code: "INTERNAL_AUTHENTICATION_FAILED",
    });
    await expect(
      controller.validate(identity, `Bearer ${secret}`, "https://browser.example"),
    ).rejects.toMatchObject({ code: "INTERNAL_AUTHENTICATION_FAILED" });
    expect(tickets.validate).not.toHaveBeenCalled();
    await expect(
      controller.validate(identity, `Bearer ${secret}`, undefined),
    ).resolves.toMatchObject({ data: identity });
  });
});
