import { describe, expect, it, vi } from "vitest";
vi.mock("@propfirm/config/server", () => ({
  loadApiConfig: () => ({
    corsAllowedOrigins: ["http://localhost:3001"],
    cookies: { csrfCookieName: "pf_csrf" },
  }),
}));
import { AdminCompetitionsController } from "./admin-competitions.controller.js";
import type { CompetitionService } from "./competition.service.js";
import type { AdminAuthService } from "../auth/admin/admin-auth.service.js";
import type { AdminPrivilegedActionPolicy } from "../admin-governance/admin-privileged-action.policy.js";
const token = "c".repeat(32);
const request = {
  headers: {
    cookie: `pf_admin_access=access; pf_csrf=${token}`,
    origin: "http://localhost:3001",
    "x-csrf-token": token,
  },
  requestId: "competition-governance",
};
const input = {
  reason: "Reviewed competition evidence",
  confirmation: "RECONCILE COMPETITION",
  idempotencyKey: "governance-key",
};
function harness() {
  const competitions = {
    enqueueAction: vi.fn().mockResolvedValue({ operationId: "op" }),
    participants: vi.fn().mockResolvedValue([]),
    disqualify: vi.fn(),
    correct: vi.fn(),
  };
  const auth = {
    authenticate: vi
      .fn()
      .mockResolvedValue({ subjectId: "admin-1", role: "ADMIN", sessionId: "session-1" }),
    authorize: vi.fn().mockResolvedValue(undefined),
    consumeReauthProof: vi.fn().mockResolvedValue(undefined),
  };
  const policy = { authorize: vi.fn().mockResolvedValue(undefined) };
  return {
    controller: new AdminCompetitionsController(
      competitions as unknown as CompetitionService,
      auth as unknown as AdminAuthService,
      policy as unknown as AdminPrivilegedActionPolicy,
    ),
    competitions,
    auth,
    policy,
  };
}
describe("Competition Admin governance boundaries", () => {
  it("requires read permission for participants and management plus scoped reauth for reconciliation", async () => {
    const test = harness();
    await test.controller.participants("competition-1", request);
    expect(test.auth.authorize).toHaveBeenCalledWith(expect.anything(), "COMPETITIONS_READ");
    await expect(
      test.controller.action("competition-1", "RECONCILE", input, undefined, request),
    ).rejects.toThrow("ADMIN_REAUTH_PROOF_REQUIRED");
    expect(test.competitions.enqueueAction).not.toHaveBeenCalled();
    await test.controller.action("competition-1", "RECONCILE", input, "proof", request);
    expect(test.auth.consumeReauthProof).toHaveBeenCalledWith(
      "proof",
      expect.objectContaining({ subjectId: "admin-1" }),
      "COMPETITION_GOVERNANCE",
    );
    expect(test.competitions.enqueueAction).toHaveBeenCalledWith(
      "competition-1",
      "RECONCILE",
      input,
      expect.objectContaining({ adminId: "admin-1", requestId: "competition-governance" }),
    );
  });
  it.each(["START", "END", "FINALIZE", "FULFILL_REWARDS"] as const)(
    "enforces privileged authorization before %s",
    async (action) => {
      const test = harness();
      test.policy.authorize.mockRejectedValue(new Error("ADMIN_REAUTH_PROOF_INVALID"));
      await expect(
        test.controller.action("competition-1", action, input, "wrong-proof", request),
      ).rejects.toThrow("ADMIN_REAUTH_PROOF_INVALID");
      expect(test.competitions.enqueueAction).not.toHaveBeenCalled();
      expect(test.policy.authorize).toHaveBeenCalledWith(
        expect.objectContaining({ scope: "COMPETITION_GOVERNANCE", reason: input.reason }),
      );
    },
  );
  it("rejects CSRF and RBAC failures before queuing financial governance", async () => {
    const csrf = harness();
    await expect(
      csrf.controller.action("competition-1", "RECONCILE", input, "proof", {
        headers: { cookie: "pf_admin_access=access" },
      }),
    ).rejects.toBeDefined();
    expect(csrf.competitions.enqueueAction).not.toHaveBeenCalled();
    const denied = harness();
    denied.auth.authorize.mockRejectedValue(new Error("ADMIN_PERMISSION_DENIED"));
    await expect(
      denied.controller.action("competition-1", "FINALIZE", input, "proof", request),
    ).rejects.toThrow("ADMIN_PERMISSION_DENIED");
    expect(denied.policy.authorize).not.toHaveBeenCalled();
    expect(denied.competitions.enqueueAction).not.toHaveBeenCalled();
  });
});
