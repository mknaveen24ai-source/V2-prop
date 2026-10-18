import { describe, expect, it, vi } from "vitest";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { ADMIN_ANALYTICS_CATALOG } from "./admin-analytics.catalog.js";
import { AdminAnalyticsService, resolveAnalyticsWindow } from "./admin-analytics.service.js";

describe("Admin analytics catalog", () => {
  it("publishes a unique, traceable catalog above the required coverage floor", () => {
    expect(ADMIN_ANALYTICS_CATALOG.length).toBeGreaterThanOrEqual(100);
    const ids = ADMIN_ANALYTICS_CATALOG.map((metric) => metric.id);
    expect(ids.some((id) => id.startsWith("axis_"))).toBe(false);
    expect(ids).not.toContain("funded_5k_accounts");
    expect(ids.filter((id) => /^funded_\d+k_accounts$/.test(id))).toEqual([
      "funded_10k_accounts",
      "funded_25k_accounts",
      "funded_50k_accounts",
      "funded_100k_accounts",
      "funded_200k_accounts",
    ]);
    expect(new Set(ADMIN_ANALYTICS_CATALOG.map((metric) => metric.id)).size).toBe(
      ADMIN_ANALYTICS_CATALOG.length,
    );
    for (const metric of ADMIN_ANALYTICS_CATALOG) {
      expect(metric.formula).not.toBe("");
      expect(metric.source).not.toBe("");
      expect(metric.dateBasis).not.toBe("");
      expect(metric.timezone).toBe("UTC");
      expect(metric.exclusions).not.toBe("");
      expect(metric.emptyBehavior).not.toBe("");
      expect(metric.permission).toBe("ANALYTICS_READ");
      expect(metric.freshness).toBe("LIVE_QUERY");
    }
  });

  it("uses an inclusive 30-day UTC default and an exclusive upper bound", () => {
    expect(resolveAnalyticsWindow({}, new Date("2026-09-23T20:30:00.000Z"))).toEqual({
      fromDate: "2026-08-25",
      toDate: "2026-09-23",
      fromInclusive: new Date("2026-08-25T00:00:00.000Z"),
      toExclusive: new Date("2026-09-24T00:00:00.000Z"),
    });
  });

  it("rejects inverted, impossible, and overlong UTC windows", () => {
    for (const filters of [
      { from: "2026-09-24", to: "2026-09-23" },
      { from: "2026-02-30", to: "2026-03-01" },
      { from: "2025-09-22", to: "2026-09-23" },
    ]) {
      let failure: unknown;
      try {
        resolveAnalyticsWindow(filters);
      } catch (error) {
        failure = error;
      }
      expect(failure).toMatchObject({ code: "VALIDATION_FAILED" });
    }
  });

  it("maps every catalog metric from server query rows without client-side derivation", async () => {
    const metricRow = Object.fromEntries(
      ADMIN_ANALYTICS_CATALOG.map((metric) => [
        metric.id,
        metric.id === "profit_factor" ? null : "0",
      ]),
    );
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [metricRow] })
      .mockResolvedValueOnce({ rows: [{}] })
      .mockResolvedValueOnce({ rows: [{}] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    const release = vi.fn();
    const connect = vi.fn().mockResolvedValue({ query, release });
    const service = new AdminAnalyticsService({
      database: { pool: { connect } },
    } as unknown as RuntimeClients);

    const result = await service.read(
      { from: "2026-09-01", to: "2026-09-23" },
      new Date("2026-09-23T12:00:00.000Z"),
    );

    expect(result.metricCount).toBe(ADMIN_ANALYTICS_CATALOG.length);
    expect(result.groups.flatMap((group) => group.metrics)).toHaveLength(
      ADMIN_ANALYTICS_CATALOG.length,
    );
    expect(
      result.groups
        .flatMap((group) => group.metrics)
        .find((metric) => metric.id === "profit_factor"),
    ).toMatchObject({ value: null, status: "NOT_APPLICABLE" });
    expect(connect).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(query).toHaveBeenCalledTimes(9);
    expect(query.mock.calls[0]?.[0]).toBe("BEGIN");
    expect(query.mock.calls[1]?.[0]).toBe(
      "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
    );
    expect(query.mock.calls[8]?.[0]).toBe("COMMIT");
    const from = new Date("2026-09-01T00:00:00.000Z");
    const to = new Date("2026-09-24T00:00:00.000Z");
    const now = new Date("2026-09-23T12:00:00.000Z");
    const readCalls = query.mock.calls as [string, readonly unknown[]][];
    expect(readCalls.slice(2, 7).map(([, parameters]) => parameters)).toEqual([
      [from, to],
      [from, to, now],
      [from, to, now],
      [from, to],
      [from, to],
    ]);
  });

  it("rolls back and exposes a query failure instead of returning partial analytics", async () => {
    const databaseFailure = new Error("database read failed");
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(databaseFailure)
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    const release = vi.fn();
    const connect = vi.fn().mockResolvedValue({ query, release });
    const service = new AdminAnalyticsService({
      database: { pool: { connect } },
    } as unknown as RuntimeClients);

    await expect(
      service.read({ from: "2026-09-01", to: "2026-09-23" }, new Date("2026-09-23T12:00:00.000Z")),
    ).rejects.toBe(databaseFailure);

    const statementCalls = query.mock.calls as [string, ...unknown[]][];
    expect(statementCalls.map(([statement]) => statement)).toEqual([
      "BEGIN",
      "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
      expect.stringContaining("WITH paid_orders AS"),
      "ROLLBACK",
    ]);
    expect(release).toHaveBeenCalledOnce();
  });
});
