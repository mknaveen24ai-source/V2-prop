import { describe, expect, it, vi } from "vitest";

vi.mock("@propfirm/config/server", () => ({
  loadApiConfig: () => ({
    corsAllowedOrigins: ["http://localhost:3001"],
    cookies: { csrfCookieName: "pf_csrf" },
  }),
}));
import type { AdminAuthService } from "../auth/admin/index.js";
import { governanceRequestSchema } from "./admin-governance.schemas.js";
import { AdminGovernanceController } from "./admin-governance.controller.js";
import type { AdminGovernanceService } from "./admin-governance.service.js";
import { AdminPrivilegedActionPolicy } from "./admin-privileged-action.policy.js";
import type { AdminBreakGlassService } from "./admin-break-glass.service.js";
import type { AdminBalanceService } from "./admin-balance.service.js";

function harness() {
  const governance = {
    listAudit: vi
      .fn()
      .mockResolvedValue({ items: [], pagination: { limit: 50, offset: 0, hasMore: false } }),
    listAdmins: vi
      .fn()
      .mockResolvedValue({ items: [], pagination: { limit: 50, offset: 0, hasMore: false } }),
    createAdmin: vi.fn().mockResolvedValue({ adminId: "new-admin", status: "INVITED" }),
  };
  const auth = {
    authenticate: vi.fn().mockResolvedValue({
      subjectId: "actor-1",
      sessionId: "session-1",
      surface: "ADMIN",
      role: "SUPER_ADMIN",
      tokenVersion: 1n,
    }),
    authorize: vi.fn().mockResolvedValue(undefined),
    authorizeSuperAdmin: vi.fn(),
    consumeReauthProof: vi.fn().mockResolvedValue(undefined),
  };
  return {
    controller: new AdminGovernanceController(
      governance as unknown as AdminGovernanceService,
      auth as unknown as AdminAuthService,
      new AdminPrivilegedActionPolicy(auth as unknown as AdminAuthService),
      { status: vi.fn(), activate: vi.fn(), revoke: vi.fn() } as unknown as AdminBreakGlassService,
      { preview: vi.fn(), execute: vi.fn() } as unknown as AdminBalanceService,
    ),
    governance,
    auth,
  };
}

const filters = { limit: 50, offset: 0 };
const csrf = "a".repeat(32);
const request = {
  headers: {
    cookie: `pf_admin_access=token; pf_csrf=${csrf}`,
    origin: "http://localhost:3001",
    "x-csrf-token": csrf,
  },
  requestId: "request-1",
};

describe("Admin governance controller authorization", () => {
  it("rejects unauthenticated audit search", async () => {
    const test = harness();
    await expect(test.controller.audit(filters, { headers: {} })).rejects.toThrow(
      "AUTHENTICATION_REQUIRED",
    );
    expect(test.governance.listAudit).not.toHaveBeenCalled();
  });

  it("rejects audit search when the authenticated Admin lacks permission", async () => {
    const test = harness();
    test.auth.authorize.mockRejectedValue(
      Object.assign(new Error("Denied"), { code: "ADMIN_PERMISSION_DENIED" }),
    );
    await expect(test.controller.audit(filters, request)).rejects.toMatchObject({
      code: "ADMIN_PERMISSION_DENIED",
    });
    expect(test.governance.listAudit).not.toHaveBeenCalled();
  });

  it("requires SUPER_ADMIN and a one-time reauth proof for Admin creation", async () => {
    const test = harness();
    const input = {
      email: "new@example.test",
      displayName: "New Admin",
      role: "ADMIN" as const,
      permissions: ["TRADER_360_READ" as const],
      reason: "Operational coverage",
    };
    await expect(test.controller.createAdmin(input, undefined, request)).rejects.toThrow(
      "ADMIN_REAUTH_PROOF_REQUIRED",
    );
    await expect(test.controller.createAdmin(input, "proof-1", request)).resolves.toMatchObject({
      data: { status: "INVITED" },
    });
    expect(test.auth.consumeReauthProof).toHaveBeenCalledWith(
      "proof-1",
      expect.objectContaining({ role: "SUPER_ADMIN" }),
      "ADMIN_IDENTITY_MANAGEMENT",
    );
  });

  it.each([
    [
      "missing CSRF",
      { headers: { cookie: "pf_admin_access=token", origin: "http://localhost:3001" } },
    ],
    [
      "invalid CSRF",
      {
        headers: {
          cookie: `pf_admin_access=token; pf_csrf=${"a".repeat(32)}`,
          origin: "http://localhost:3001",
          "x-csrf-token": "b".repeat(32),
        },
      },
    ],
    [
      "cross-origin request",
      {
        headers: {
          cookie: `pf_admin_access=token; pf_csrf=${"a".repeat(32)}`,
          origin: "https://evil.example",
          "x-csrf-token": "a".repeat(32),
        },
      },
    ],
  ])("rejects Admin creation with %s before reauthentication", async (_label, unsafeRequest) => {
    const test = harness();
    await expect(
      test.controller.createAdmin(
        {
          email: "new@example.test",
          displayName: "New Admin",
          role: "ADMIN",
          permissions: [],
          reason: "Coverage",
        },
        "proof-1",
        unsafeRequest,
      ),
    ).rejects.toBeDefined();
    expect(test.auth.consumeReauthProof).not.toHaveBeenCalled();
    expect(test.governance.createAdmin).not.toHaveBeenCalled();
  });

  it("rejects a non-Super-Admin before consuming reauth or creating an Admin", async () => {
    const test = harness();
    test.auth.authorizeSuperAdmin.mockImplementation(() => {
      throw Object.assign(new Error("Denied"), { code: "ADMIN_PERMISSION_DENIED" });
    });
    await expect(
      test.controller.createAdmin(
        {
          email: "new@example.test",
          displayName: "New Admin",
          role: "ADMIN",
          permissions: [],
          reason: "Coverage",
        },
        "proof-1",
        request,
      ),
    ).rejects.toMatchObject({ code: "ADMIN_PERMISSION_DENIED" });
    expect(test.auth.consumeReauthProof).not.toHaveBeenCalled();
    expect(test.governance.createAdmin).not.toHaveBeenCalled();
  });

  it("rejects unknown governance action types at the API boundary", () => {
    expect(
      governanceRequestSchema.safeParse({
        actionType: "EXECUTE_ARBITRARY_JSON",
        targetType: "ADMIN_IDENTITY",
        targetId: "10000000-0000-4000-8000-000000000001",
        reason: "No",
        payload: {},
      }).success,
    ).toBe(false);
  });
});
