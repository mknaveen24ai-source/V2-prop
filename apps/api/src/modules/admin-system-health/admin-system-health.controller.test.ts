import { describe, expect, it, vi } from "vitest";
import type { AdminAuthService } from "../auth/admin/index.js";
import { AdminSystemHealthController } from "./admin-system-health.controller.js";
import type { AdminSystemHealthService } from "./admin-system-health.service.js";

function harness() {
  const health = {
    read: vi.fn().mockResolvedValue({
      schemaVersion: 1,
      generatedAt: "2026-09-23T10:00:00.000Z",
      overall: { status: "UNKNOWN", basis: "One named dependency is not observable" },
      dependencies: [],
      outbox: { status: "OBSERVED" },
    }),
  };
  const principal = {
    subjectId: "admin-1",
    sessionId: "session-1",
    surface: "ADMIN" as const,
    role: "ADMIN" as const,
    tokenVersion: 1n,
  };
  const auth = {
    authenticate: vi.fn().mockResolvedValue(principal),
    authorize: vi.fn().mockResolvedValue(undefined),
  };
  return {
    controller: new AdminSystemHealthController(
      health as unknown as AdminSystemHealthService,
      auth as unknown as AdminAuthService,
    ),
    health,
    auth,
    principal,
  };
}

describe("AdminSystemHealthController", () => {
  it("rejects a missing Admin credential before probing dependencies", async () => {
    const test = harness();

    await expect(test.controller.read({ headers: {}, requestId: "request-1" })).rejects.toThrow(
      "AUTHENTICATION_REQUIRED",
    );
    expect(test.health.read).not.toHaveBeenCalled();
  });

  it("enforces the module-specific read permission before probing", async () => {
    const test = harness();
    test.auth.authorize.mockRejectedValue(
      Object.assign(new Error("Denied"), { code: "ADMIN_PERMISSION_DENIED" }),
    );

    await expect(
      test.controller.read({
        headers: { cookie: "pf_admin_access=token" },
        requestId: "request-2",
      }),
    ).rejects.toMatchObject({ code: "ADMIN_PERMISSION_DENIED" });
    expect(test.auth.authorize).toHaveBeenCalledWith(test.principal, "SYSTEM_HEALTH_READ");
    expect(test.health.read).not.toHaveBeenCalled();
  });

  it("returns the real service snapshot after authentication and authorization", async () => {
    const test = harness();

    await expect(
      test.controller.read({
        headers: { cookie: "pf_admin_access=token" },
        requestId: "request-3",
      }),
    ).resolves.toMatchObject({
      data: { schemaVersion: 1, overall: { status: "UNKNOWN" } },
      meta: { requestId: "request-3" },
    });
    expect(test.auth.authenticate).toHaveBeenCalledWith("token");
    expect(test.auth.authorize).toHaveBeenCalledWith(test.principal, "SYSTEM_HEALTH_READ");
    expect(test.health.read).toHaveBeenCalledOnce();
  });
});
