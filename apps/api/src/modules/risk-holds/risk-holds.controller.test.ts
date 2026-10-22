import { describe, expect, it, vi } from "vitest";

vi.mock("@propfirm/config/server", () => ({
  loadApiConfig: () => ({
    corsAllowedOrigins: ["http://localhost:3001"],
    cookies: { csrfCookieName: "pf_csrf" },
  }),
}));

import type { AdminAuthService } from "../auth/admin/index.js";
import { ADMIN_PERMISSIONS, ADMIN_REAUTH_SCOPES } from "../auth/admin/index.js";
import { RiskHoldsController } from "./risk-holds.controller.js";
import { riskHoldResolutionSchema } from "./risk-holds.schemas.js";
import type { RiskHoldsService } from "./risk-holds.service.js";

const holdId = "84000000-0000-4000-8000-000000000001";
const csrf = "a".repeat(32);
const request = {
  headers: {
    cookie: `pf_admin_access=token; pf_csrf=${csrf}`,
    origin: "http://localhost:3001",
    "x-csrf-token": csrf,
  },
  requestId: "request-1",
};
const noClaimInput = {
  decision: "NO_CLAIM",
  category: "NO_THRESHOLD_CROSSING_PROVEN",
  reason: "Provider historical quotes show equity above every floor",
  evidence: {
    summary: "Minimum equity 99210.00 against floor 98000.00",
    references: ["provider-export://2026-10-14/EURUSD"],
  },
  expectedVersion: "0",
  idempotencyKey: "84000000-0000-4000-8000-000000000009",
} as const;
const noClaim = riskHoldResolutionSchema.parse(noClaimInput);
const existing = riskHoldResolutionSchema.parse({
  decision: "EXISTING_BREACH",
  riskBreachId: "84000000-0000-4000-8000-000000000008",
  reason: "The account already carries the Engine's terminal breach",
  expectedVersion: "0",
  idempotencyKey: "84000000-0000-4000-8000-00000000000a",
});

function harness(role: "ADMIN" | "SUPER_ADMIN" = "SUPER_ADMIN") {
  const holds = {
    list: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    detail: vi.fn().mockResolvedValue({ id: holdId }),
    resolve: vi.fn().mockResolvedValue({ holdId, status: "RESOLVED_NO_CLAIM" }),
  };
  const auth = {
    authenticate: vi.fn().mockResolvedValue({
      subjectId: "84000000-0000-4000-8000-000000000002",
      sessionId: "84000000-0000-4000-8000-000000000003",
      surface: "ADMIN",
      role,
      tokenVersion: 1n,
    }),
    authorize: vi.fn().mockResolvedValue(undefined),
    consumeReauthProof: vi.fn().mockResolvedValue(undefined),
  };
  return {
    controller: new RiskHoldsController(
      holds as unknown as RiskHoldsService,
      auth as unknown as AdminAuthService,
    ),
    holds,
    auth,
  };
}

describe("Admin risk hold review boundary", () => {
  it("publishes dedicated read/resolve permissions and a scoped re-authentication", () => {
    expect(ADMIN_PERMISSIONS).toEqual(
      expect.arrayContaining(["RISK_HOLDS_READ", "RISK_HOLDS_RESOLVE"]),
    );
    expect(ADMIN_REAUTH_SCOPES).toContain("RISK_HOLD_RESOLUTION");
  });

  it("requires authentication and the read permission for discovery and evidence", async () => {
    const anonymous = harness();
    await expect(
      anonymous.controller.list({ status: "PENDING_RECONCILIATION", limit: 50 }, { headers: {} }),
    ).rejects.toThrow("AUTHENTICATION_REQUIRED");
    const denied = harness();
    denied.auth.authorize.mockRejectedValue(
      Object.assign(new Error("Denied"), { code: "ADMIN_PERMISSION_DENIED" }),
    );
    await expect(denied.controller.detail(holdId, request)).rejects.toMatchObject({
      code: "ADMIN_PERMISSION_DENIED",
    });
    expect(denied.holds.detail).not.toHaveBeenCalled();
    expect(denied.auth.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ surface: "ADMIN" }),
      "RISK_HOLDS_READ",
    );
  });

  it("requires CSRF, the resolve permission and a single-use re-authentication proof", async () => {
    const noCsrf = harness();
    await expect(
      noCsrf.controller.resolve(holdId, existing, "proof", {
        headers: { cookie: "pf_admin_access=token", origin: "http://localhost:3001" },
      }),
    ).rejects.toBeDefined();
    expect(noCsrf.holds.resolve).not.toHaveBeenCalled();

    const noProof = harness();
    await expect(noProof.controller.resolve(holdId, existing, undefined, request)).rejects.toThrow(
      "ADMIN_REAUTH_PROOF_REQUIRED",
    );
    expect(noProof.holds.resolve).not.toHaveBeenCalled();
    expect(noProof.auth.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ surface: "ADMIN" }),
      "RISK_HOLDS_RESOLVE",
    );

    const ok = harness("ADMIN");
    await ok.controller.resolve(holdId, existing, "proof", request);
    expect(ok.auth.consumeReauthProof).toHaveBeenCalledWith(
      "proof",
      expect.objectContaining({ subjectId: "84000000-0000-4000-8000-000000000002" }),
      "RISK_HOLD_RESOLUTION",
    );
    expect(ok.holds.resolve).toHaveBeenCalledWith(
      holdId,
      existing,
      expect.objectContaining({
        actorId: "84000000-0000-4000-8000-000000000002",
        actorRole: "ADMIN",
      }),
    );
  });

  it("allows only a Super Admin to dismiss a hold with documented proof", async () => {
    const admin = harness("ADMIN");
    await expect(admin.controller.resolve(holdId, noClaim, "proof", request)).rejects.toMatchObject(
      {
        code: "ADMIN_PERMISSION_DENIED",
      },
    );
    expect(admin.auth.consumeReauthProof).not.toHaveBeenCalled();
    expect(admin.holds.resolve).not.toHaveBeenCalled();
    const superAdmin = harness("SUPER_ADMIN");
    await superAdmin.controller.resolve(holdId, noClaim, "proof", request);
    expect(superAdmin.holds.resolve).toHaveBeenCalledTimes(1);
  });

  it("rejects arbitrary waivers and unbounded evidence at the schema boundary", () => {
    expect(() =>
      riskHoldResolutionSchema.parse({ ...noClaimInput, category: "DISCRETIONARY_FORGIVENESS" }),
    ).toThrow();
    expect(() =>
      riskHoldResolutionSchema.parse({
        ...noClaimInput,
        evidence: { ...noClaimInput.evidence, references: [] },
      }),
    ).toThrow();
    expect(() =>
      riskHoldResolutionSchema.parse({ ...noClaimInput, reason: "too short" }),
    ).toThrow();
  });
});
