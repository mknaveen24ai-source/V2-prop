import { describe, expect, it, vi } from "vitest";
import type { DatabaseClient } from "@propfirm/database";
import type { Clock } from "@propfirm/shared/time";
import { createHydratedAccountFixture } from "../domain/engine-hot-state.fixture.js";
import type { EngineRuntime } from "./engine-runtime.js";
import { EngineAccountLifecycleService } from "./engine-account-lifecycle-service.js";

const NOW = new Date("2026-09-26T12:00:00.000Z");

describe("EngineAccountLifecycleService", () => {
  it("hydrates and installs an account from a durable activation event", async () => {
    const account = createHydratedAccountFixture("account-new");
    const job = {
      id: "event-1",
      event_type: "ChallengePhaseActivated",
      payload: { tradingAccountId: account.id },
      attempt_count: 0,
    };
    const transactionQuery = vi.fn((sql: string) => {
      if (sql.includes("FROM outbox_messages")) {
        return Promise.resolve({ rows: [job], rowCount: 1 });
      }
      return Promise.resolve({ rows: [], rowCount: 1 });
    });
    const directQuery = vi.fn((sql: string) => {
      void sql;
      return Promise.resolve({ rows: [], rowCount: 1 });
    });
    const database = {
      pool: {
        connect: vi.fn(() => Promise.resolve({ query: transactionQuery, release: vi.fn() })),
      },
      query: directQuery,
    } as unknown as DatabaseClient;
    const addHydratedAccount = vi.fn().mockResolvedValue(true);
    const runtime = {
      instanceId: "engine-1",
      status: () => ({ ready: true }),
      addHydratedAccount,
      removeHydratedAccount: vi.fn(),
    } as unknown as EngineRuntime;
    const loadAccount = vi.fn().mockResolvedValue(account);
    const service = new EngineAccountLifecycleService(database, runtime, { loadAccount }, {
      now: () => new Date(NOW),
    } satisfies Clock);

    await expect(service.poll()).resolves.toEqual({
      claimed: 1,
      added: 1,
      removed: 0,
      completed: 1,
      deferred: 0,
    });
    expect(loadAccount).toHaveBeenCalledWith(account.id);
    expect(addHydratedAccount).toHaveBeenCalledWith(account);
    expect(directQuery.mock.calls.some(([sql]) => String(sql).includes("SET published_at"))).toBe(
      true,
    );
  });

  it("resolves legacy challenge activation events through the durable attempt", async () => {
    const account = createHydratedAccountFixture("account-legacy");
    const job = {
      id: "event-legacy",
      event_type: "ChallengePhaseActivated",
      payload: { attemptId: "attempt-1" },
      attempt_count: 0,
    };
    const transactionQuery = vi.fn((sql: string) => {
      if (sql.includes("FROM outbox_messages")) {
        return Promise.resolve({ rows: [job], rowCount: 1 });
      }
      return Promise.resolve({ rows: [], rowCount: 1 });
    });
    const directQuery = vi.fn((sql: string) => {
      if (sql.startsWith("SELECT trading_account_id")) {
        return Promise.resolve({ rows: [{ trading_account_id: account.id }], rowCount: 1 });
      }
      return Promise.resolve({ rows: [], rowCount: 1 });
    });
    const database = {
      pool: {
        connect: vi.fn(() => Promise.resolve({ query: transactionQuery, release: vi.fn() })),
      },
      query: directQuery,
    } as unknown as DatabaseClient;
    const addHydratedAccount = vi.fn().mockResolvedValue(true);
    const service = new EngineAccountLifecycleService(
      database,
      {
        instanceId: "engine-1",
        status: () => ({ ready: true }),
        addHydratedAccount,
        removeHydratedAccount: vi.fn(),
      } as unknown as EngineRuntime,
      { loadAccount: vi.fn().mockResolvedValue(account) },
      { now: () => new Date(NOW) } satisfies Clock,
    );

    await expect(service.poll()).resolves.toMatchObject({ completed: 1, deferred: 0 });
    expect(addHydratedAccount).toHaveBeenCalledWith(account);
  });

  it("removes an account after its durable terminal lifecycle event", async () => {
    const job = {
      id: "event-failed",
      event_type: "ChallengeFailed",
      payload: { tradingAccountId: "account-failed" },
      attempt_count: 0,
    };
    const transactionQuery = vi.fn((sql: string) =>
      Promise.resolve({
        rows: sql.includes("FROM outbox_messages") ? [job] : [],
        rowCount: 1,
      }),
    );
    const database = {
      pool: {
        connect: vi.fn(() => Promise.resolve({ query: transactionQuery, release: vi.fn() })),
      },
      query: vi.fn(() => Promise.resolve({ rows: [], rowCount: 1 })),
    } as unknown as DatabaseClient;
    const removeHydratedAccount = vi.fn().mockResolvedValue(true);
    const loadAccount = vi.fn().mockResolvedValue(null);
    const service = new EngineAccountLifecycleService(
      database,
      {
        instanceId: "engine-1",
        status: () => ({ ready: true }),
        addHydratedAccount: vi.fn(),
        removeHydratedAccount,
      } as unknown as EngineRuntime,
      { loadAccount },
      { now: () => new Date(NOW) } satisfies Clock,
    );

    await expect(service.poll()).resolves.toEqual({
      claimed: 1,
      added: 0,
      removed: 1,
      completed: 1,
      deferred: 0,
    });
    expect(removeHydratedAccount).toHaveBeenCalledWith("account-failed");
    expect(loadAccount).toHaveBeenCalledWith("account-failed");
  });

  it.each([
    ["UniversalPayoutPaid", "UniversalPayoutRequested"],
    ["PayoutProceedAuthorized", "UniversalPayoutRequested"],
    ["AdminAccountLocked", "AdminAccountUnlocked"],
    ["DailyRiskRolledOver", "DailyRiskRolledOver"],
  ])("rehydrates %s and treats duplicate or late events as idempotent", async (first, second) => {
    const account = {
      ...createHydratedAccountFixture("account-payout"),
      status: "ACTIVE" as const,
      balance: "10000",
      equitySnapshot: "10000",
      version: 4n,
    };
    const jobs = [
      {
        id: "event-payout-paid",
        event_type: first,
        payload: { tradingAccountId: account.id },
        attempt_count: 0,
      },
      {
        id: "event-payout-requested-late",
        event_type: second,
        payload: { tradingAccountId: account.id },
        attempt_count: 0,
      },
    ];
    const transactionQuery = vi.fn((sql: string) =>
      Promise.resolve({
        rows: sql.includes("FROM outbox_messages") ? jobs : [],
        rowCount: sql.includes("FROM outbox_messages") ? jobs.length : 1,
      }),
    );
    const database = {
      pool: {
        connect: vi.fn(() => Promise.resolve({ query: transactionQuery, release: vi.fn() })),
      },
      query: vi.fn(() => Promise.resolve({ rows: [], rowCount: 1 })),
    } as unknown as DatabaseClient;
    const synchronizeHydratedAccount = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const service = new EngineAccountLifecycleService(
      database,
      {
        instanceId: "engine-1",
        status: () => ({ ready: true }),
        synchronizeHydratedAccount,
        addHydratedAccount: vi.fn(),
        removeHydratedAccount: vi.fn(),
      } as unknown as EngineRuntime,
      { loadAccount: vi.fn().mockResolvedValue(account) },
      { now: () => new Date(NOW) } satisfies Clock,
    );

    await expect(service.poll()).resolves.toEqual({
      claimed: 2,
      added: 1,
      removed: 0,
      completed: 2,
      deferred: 0,
    });
    expect(synchronizeHydratedAccount).toHaveBeenCalledTimes(2);
    expect(synchronizeHydratedAccount).toHaveBeenNthCalledWith(1, account);
    expect(synchronizeHydratedAccount).toHaveBeenNthCalledWith(2, account);
  });
});
