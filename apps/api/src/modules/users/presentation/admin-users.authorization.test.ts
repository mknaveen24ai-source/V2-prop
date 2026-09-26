import { describe, expect, it, vi } from "vitest";

vi.mock("@propfirm/config/server", () => ({
  loadApiConfig: () => ({
    corsAllowedOrigins: ["http://localhost:3001"],
    cookies: { csrfCookieName: "pf_csrf" },
  }),
}));
import type { AdminAuthService } from "../../auth/admin/index.js";
import type { UserApiService } from "../application/user-api.service.js";
import type { AdminTraderJourneyService } from "../application/admin-trader-journey.service.js";
import { AdminUsersController } from "./admin-users.controller.js";

function harness() {
  const users = { adminUser: vi.fn().mockResolvedValue({ id: "trader-1" }) };
  const journey = { read: vi.fn().mockResolvedValue({ challenges: [], kyc: [] }) };
  const auth = {
    authenticate: vi.fn().mockResolvedValue({
      subjectId: "admin-1",
      sessionId: "session-1",
      surface: "ADMIN",
      role: "ADMIN",
      tokenVersion: 1n,
    }),
    authorize: vi.fn().mockResolvedValue(undefined),
    authorizeSuperAdmin: vi.fn(),
  };
  return {
    controller: new AdminUsersController(
      users as unknown as UserApiService,
      auth as unknown as AdminAuthService,
      journey as unknown as AdminTraderJourneyService,
    ),
    users,
    journey,
    auth,
  };
}

const request = { headers: { cookie: "pf_admin_access=token" }, requestId: "request-1" };

describe("Trader 360 server authorization", () => {
  it("rejects unauthenticated access", async () => {
    const test = harness();
    await expect(
      test.controller.journeyDetail("10000000-0000-4000-8000-000000000001", { headers: {} }),
    ).rejects.toThrow("AUTHENTICATION_REQUIRED");
    expect(test.journey.read).not.toHaveBeenCalled();
  });

  it("rejects an authenticated Admin without the explicit permission", async () => {
    const test = harness();
    test.auth.authorize.mockRejectedValue(
      Object.assign(new Error("Denied"), { code: "ADMIN_PERMISSION_DENIED" }),
    );
    await expect(
      test.controller.journeyDetail("10000000-0000-4000-8000-000000000001", request),
    ).rejects.toMatchObject({ code: "ADMIN_PERMISSION_DENIED" });
    expect(test.journey.read).not.toHaveBeenCalled();
  });

  it.each(["ADMIN", "SUPER_ADMIN"] as const)("allows an authorized %s principal", async (role) => {
    const test = harness();
    test.auth.authenticate.mockResolvedValue({
      subjectId: "admin-1",
      sessionId: "session-1",
      surface: "ADMIN",
      role,
      tokenVersion: 1n,
    });
    await expect(
      test.controller.journeyDetail("10000000-0000-4000-8000-000000000001", request),
    ).resolves.toMatchObject({ data: { challenges: [], kyc: [] } });
    expect(test.auth.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ role }),
      "TRADER_360_READ",
    );
  });
});
