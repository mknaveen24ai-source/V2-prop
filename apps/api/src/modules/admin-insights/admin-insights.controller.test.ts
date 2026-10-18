import { describe, expect, it, vi } from "vitest";
import type { AdminAuthService } from "../auth/admin/index.js";
import { AdminInsightsController } from "./admin-insights.controller.js";
import type { AdminAnalyticsService } from "./admin-analytics.service.js";
import type { AdminInsightsService } from "./admin-insights.service.js";

function harness() {
  const insights = {
    overview: vi.fn().mockResolvedValue({ counts: { registeredTraders: 3 } }),
    weeklyTiers: vi.fn().mockResolvedValue({ items: [] }),
  };
  const analytics = {
    read: vi.fn().mockResolvedValue({ metricCount: 1, groups: [] }),
  };
  const auth = {
    authenticate: vi.fn().mockResolvedValue({ surface: "ADMIN", role: "SUPER_ADMIN" }),
    authorize: vi.fn().mockResolvedValue(undefined),
  };
  return {
    controller: new AdminInsightsController(
      insights as unknown as AdminInsightsService,
      analytics as unknown as AdminAnalyticsService,
      auth as unknown as AdminAuthService,
    ),
    insights,
    analytics,
    auth,
  };
}

describe("AdminInsightsController authorization", () => {
  it("rejects a missing admin cookie before querying operational data", async () => {
    const test = harness();
    await expect(test.controller.overview({ headers: {}, requestId: "request-1" })).rejects.toThrow(
      "AUTHENTICATION_REQUIRED",
    );
    expect(test.insights.overview).not.toHaveBeenCalled();
  });

  it("rejects a trader-surface credential before querying weekly tier data", async () => {
    const test = harness();
    test.auth.authenticate.mockResolvedValue({ surface: "TRADER", role: "TRADER" });
    await expect(
      test.controller.weeklyTiers({
        headers: { cookie: "pf_admin_access=token" },
        requestId: "request-1",
      }),
    ).rejects.toThrow("Credential cannot authorize this security surface");
    expect(test.insights.weeklyTiers).not.toHaveBeenCalled();
  });

  it("returns real service data only after admin authentication", async () => {
    const test = harness();
    await expect(
      test.controller.overview({
        headers: { cookie: "pf_admin_access=token" },
        requestId: "request-1",
      }),
    ).resolves.toEqual({
      data: { counts: { registeredTraders: 3 } },
      meta: { requestId: "request-1" },
    });
    expect(test.auth.authenticate).toHaveBeenCalledWith("token");
    expect(test.auth.authorize).toHaveBeenCalledWith(
      { surface: "ADMIN", role: "SUPER_ADMIN" },
      "ANALYTICS_READ",
    );
    expect(test.insights.overview).toHaveBeenCalledOnce();
  });

  it("allows a scoped Admin when the analytics permission is granted", async () => {
    const test = harness();
    const principal = { surface: "ADMIN", role: "ADMIN" };
    test.auth.authenticate.mockResolvedValue(principal);

    await expect(
      test.controller.overview({
        headers: { cookie: "pf_admin_access=token" },
        requestId: "request-scoped",
      }),
    ).resolves.toMatchObject({ data: { counts: { registeredTraders: 3 } } });
    expect(test.auth.authorize).toHaveBeenCalledWith(principal, "ANALYTICS_READ");
  });

  it("enforces analytics permission before reading the catalog", async () => {
    const test = harness();
    test.auth.authorize.mockRejectedValue(new Error("ADMIN_PERMISSION_DENIED"));

    await expect(
      test.controller.readAnalytics(
        { from: "2026-09-01", to: "2026-09-23" },
        { headers: { cookie: "pf_admin_access=token" }, requestId: "request-2" },
      ),
    ).rejects.toThrow("ADMIN_PERMISSION_DENIED");
    expect(test.analytics.read).not.toHaveBeenCalled();
  });

  it("passes validated UTC filters to the analytics service", async () => {
    const test = harness();
    await expect(
      test.controller.readAnalytics(
        { from: "2026-09-01", to: "2026-09-23" },
        { headers: { cookie: "pf_admin_access=token" }, requestId: "request-3" },
      ),
    ).resolves.toEqual({
      data: { metricCount: 1, groups: [] },
      meta: { requestId: "request-3" },
    });
    expect(test.analytics.read).toHaveBeenCalledWith({
      from: "2026-09-01",
      to: "2026-09-23",
    });
  });
});
