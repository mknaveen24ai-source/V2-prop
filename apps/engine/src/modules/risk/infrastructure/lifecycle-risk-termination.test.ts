import type { DatabaseTransaction } from "@propfirm/database";
import { beforeEach, describe, expect, it, vi } from "vitest";

const authority = vi.hoisted(() => ({
  lockAccountLifecycle: vi.fn(),
  readDatabaseRiskNow: vi.fn(),
  terminateAccountLifecycle: vi.fn(),
}));

vi.mock("@propfirm/database", () => authority);

import { terminateLifecycleForRiskBreach } from "./lifecycle-risk-termination.js";

const ACCOUNT = "10000000-0000-4000-8000-000000000001";
const NOW = { text: "2026-11-02 12:00:00.000000+00", date: new Date("2026-11-02T12:00:00.000Z") };

function lifecycle(overrides: Record<string, unknown> = {}) {
  return { id: "lifecycle-1", state: "OPEN", currentTradingAccountId: ACCOUNT, ...overrides };
}

function fakeTransaction(failOn?: RegExp) {
  const statements: string[] = [];
  const tx = {
    query: vi.fn((sql: string) => {
      statements.push(sql);
      if (failOn?.test(sql)) return Promise.reject(new Error(`FAKE_FAILED:${sql}`));
      return Promise.resolve({ rows: [], rowCount: 0 });
    }),
  };
  return { tx: tx as unknown as DatabaseTransaction, statements };
}

describe("RB terminateLifecycleForRiskBreach (helper)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    authority.readDatabaseRiskNow.mockResolvedValue(NOW);
    authority.terminateAccountLifecycle.mockResolvedValue({ kind: "TERMINAL_COMMITTED" });
  });

  it("RB-INERT: without a mapping it returns NO_LIFECYCLE and issues no statement of its own", async () => {
    authority.lockAccountLifecycle.mockResolvedValue(null);
    const { tx, statements } = fakeTransaction();
    await expect(terminateLifecycleForRiskBreach(tx, ACCOUNT)).resolves.toBe("NO_LIFECYCLE");
    expect(authority.lockAccountLifecycle).toHaveBeenCalledTimes(1);
    expect(authority.lockAccountLifecycle).toHaveBeenCalledWith(tx, ACCOUNT);
    expect(statements).toEqual([]);
    expect(authority.terminateAccountLifecycle).not.toHaveBeenCalled();
  });

  it("returns NOT_APPLICABLE for a superseded phase account and for a non-OPEN lifecycle", async () => {
    const { tx, statements } = fakeTransaction();
    authority.lockAccountLifecycle.mockResolvedValue(
      lifecycle({ currentTradingAccountId: "other" }),
    );
    await expect(terminateLifecycleForRiskBreach(tx, ACCOUNT)).resolves.toBe("NOT_APPLICABLE");
    authority.lockAccountLifecycle.mockResolvedValue(lifecycle({ state: "PENDING_ACTIVATION" }));
    await expect(terminateLifecycleForRiskBreach(tx, ACCOUNT)).resolves.toBe("NOT_APPLICABLE");
    expect(statements).toEqual([]);
    expect(authority.terminateAccountLifecycle).not.toHaveBeenCalled();
  });

  it("returns ALREADY_TERMINAL without writing for a PERMANENTLY_CLOSED lifecycle", async () => {
    authority.lockAccountLifecycle.mockResolvedValue(lifecycle({ state: "PERMANENTLY_CLOSED" }));
    const { tx, statements } = fakeTransaction();
    await expect(terminateLifecycleForRiskBreach(tx, ACCOUNT)).resolves.toBe("ALREADY_TERMINAL");
    expect(statements).toEqual([]);
    expect(authority.terminateAccountLifecycle).not.toHaveBeenCalled();
  });

  it("TERMINATED: terminates inside a savepoint with the RISK_BREACH reason and the database instant", async () => {
    const locked = lifecycle();
    authority.lockAccountLifecycle.mockResolvedValue(locked);
    const { tx, statements } = fakeTransaction();
    await expect(terminateLifecycleForRiskBreach(tx, ACCOUNT)).resolves.toBe("TERMINATED");
    expect(authority.terminateAccountLifecycle).toHaveBeenCalledWith(tx, locked, {
      reasons: ["RISK_BREACH"],
      effectiveText: NOW.text,
      now: NOW,
    });
    expect(statements).toEqual([
      "SAVEPOINT lifecycle_risk_termination",
      "RELEASE SAVEPOINT lifecycle_risk_termination",
    ]);
  });

  it("DEFERRED: a failing termination rolls back to the savepoint and never throws", async () => {
    authority.lockAccountLifecycle.mockResolvedValue(lifecycle());
    authority.terminateAccountLifecycle.mockRejectedValue(new Error("LIFECYCLE_VERSION_CONFLICT"));
    const { tx, statements } = fakeTransaction();
    await expect(terminateLifecycleForRiskBreach(tx, ACCOUNT)).resolves.toBe("DEFERRED");
    expect(statements).toEqual([
      "SAVEPOINT lifecycle_risk_termination",
      "ROLLBACK TO SAVEPOINT lifecycle_risk_termination",
      "RELEASE SAVEPOINT lifecycle_risk_termination",
    ]);
  });

  it("DEFERRED: a failing clock read is contained the same way", async () => {
    authority.lockAccountLifecycle.mockResolvedValue(lifecycle());
    authority.readDatabaseRiskNow.mockRejectedValue(new Error("LIFECYCLE_CLOCK_UNAVAILABLE"));
    const { tx } = fakeTransaction();
    await expect(terminateLifecycleForRiskBreach(tx, ACCOUNT)).resolves.toBe("DEFERRED");
    expect(authority.terminateAccountLifecycle).not.toHaveBeenCalled();
  });

  it("C1: when the savepoint rollback itself fails the original error is rethrown, not DEFERRED", async () => {
    authority.lockAccountLifecycle.mockResolvedValue(lifecycle());
    const original = new Error("LIFECYCLE_VERSION_CONFLICT");
    authority.terminateAccountLifecycle.mockRejectedValue(original);
    const { tx } = fakeTransaction(/^ROLLBACK TO SAVEPOINT/u);
    await expect(terminateLifecycleForRiskBreach(tx, ACCOUNT)).rejects.toBe(original);
  });

  it("C1: a failing RELEASE after a successful rollback also rethrows the original error", async () => {
    authority.lockAccountLifecycle.mockResolvedValue(lifecycle());
    const original = new Error("LIFECYCLE_VERSION_CONFLICT");
    authority.terminateAccountLifecycle.mockRejectedValue(original);
    const { tx } = fakeTransaction(/^RELEASE SAVEPOINT/u);
    await expect(terminateLifecycleForRiskBreach(tx, ACCOUNT)).rejects.toBe(original);
  });

  it("propagates a failure to create the savepoint (the transaction is unusable)", async () => {
    authority.lockAccountLifecycle.mockResolvedValue(lifecycle());
    const { tx } = fakeTransaction(/^SAVEPOINT/u);
    await expect(terminateLifecycleForRiskBreach(tx, ACCOUNT)).rejects.toThrow("FAKE_FAILED");
    expect(authority.terminateAccountLifecycle).not.toHaveBeenCalled();
  });
});
