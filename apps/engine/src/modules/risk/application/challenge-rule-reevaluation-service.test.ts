import { describe, expect, it, vi } from "vitest";
import type { DatabaseClient } from "@propfirm/database";
import type { Clock } from "@propfirm/shared/time";
import type { EngineRuntime } from "../../runtime/application/index.js";
import { ChallengeRuleReevaluationService } from "./challenge-rule-reevaluation-service.js";

describe("ChallengeRuleReevaluationService", () => {
  it("claims, evaluates and completes a durable published-rule job", async () => {
    const job = {
      id: "57000000-0000-4000-8000-000000000001",
      aggregate_id: "57000000-0000-4000-8000-000000000002",
      payload: {
        tradingAccountId: "57000000-0000-4000-8000-000000000002",
        ruleVersion: 4,
        dailyLossPercent: "4",
        overallLossPercent: "8",
      },
      attempt_count: 0,
    };
    const transactionQuery = vi.fn((sql: string) => {
      if (sql === "BEGIN" || sql === "COMMIT") {
        return Promise.resolve({ rows: [], rowCount: null });
      }
      if (sql.includes("FROM outbox_messages")) {
        return Promise.resolve({ rows: [job], rowCount: 1 });
      }
      return Promise.resolve({ rows: [], rowCount: 1 });
    });
    const directQuery = vi.fn((sql: string) => {
      if (sql.includes("SET published_at")) {
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      return Promise.resolve({ rows: [], rowCount: 1 });
    });
    const database = {
      pool: {
        connect: () => Promise.resolve({ query: transactionQuery, release: vi.fn() }),
      },
      query: directQuery,
    } as unknown as DatabaseClient;
    const runtime = {
      instanceId: "engine-1",
      status: () => ({ ready: true }),
      hotState: { getAccount: () => ({ id: job.aggregate_id, status: "ACTIVE" }) },
    } as unknown as EngineRuntime;
    const reevaluateAccountForPublishedRule = vi.fn().mockResolvedValue({});
    const service = new ChallengeRuleReevaluationService(
      database,
      runtime,
      { reevaluateAccountForPublishedRule },
      { now: () => new Date("2026-09-21T10:00:00.000Z") } satisfies Clock,
      1_000,
    );

    await expect(service.poll()).resolves.toEqual({ claimed: 1, completed: 1, deferred: 0 });
    expect(reevaluateAccountForPublishedRule).toHaveBeenCalledWith(job.aggregate_id, {
      ruleVersion: 4,
      dailyLossPercent: "4",
      overallLossPercent: "8",
    });
    expect(directQuery.mock.calls.some(([sql]) => String(sql).includes("SET published_at"))).toBe(
      true,
    );
  });
});
