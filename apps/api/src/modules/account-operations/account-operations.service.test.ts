import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Database from "@propfirm/database";
import type * as Audit from "../../platform/audit/index.js";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import {
  AccountOperationsService,
  classifyDeletionPreview,
  type AccountDependencyCounts,
} from "./account-operations.service.js";

const lifecycleMocks = vi.hoisted(() => ({
  gate: vi.fn(),
  auditEvent: vi.fn(),
}));
vi.mock("@propfirm/database", async (importOriginal) => ({
  ...(await importOriginal<typeof Database>()),
  gateLifecycleForCommand: lifecycleMocks.gate,
  assertNoPendingAccountRiskHold: vi.fn(),
}));
vi.mock("../../platform/audit/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof Audit>()),
  recordAdminAuditEvent: lifecycleMocks.auditEvent,
}));

function counts(
  overrides: Partial<Record<keyof AccountDependencyCounts, string>> = {},
): AccountDependencyCounts {
  return {
    orders: "0",
    pending_orders: "0",
    positions: "0",
    open_positions: "0",
    executions: "0",
    account_events: "0",
    challenge_attempts: "0",
    funded_instances: "0",
    lifecycle_records: "0",
    competition_entries: "0",
    balance_adjustments: "0",
    ledger_entries: "0",
    trading_ideas: "0",
    daily_risk_states: "0",
    drawdown_states: "0",
    news_events: "0",
    risk_breaches: "0",
    risk_warnings: "0",
    payouts: "0",
    kyc_cases: "0",
    governance_requests: "0",
    audit_events: "0",
    outbox_messages: "0",
    idempotency_records: "0",
    ...overrides,
  };
}

describe("trading-account deletion classification", () => {
  it("allows only a dependency-free pending account to be considered for hard deletion", () => {
    expect(classifyDeletionPreview({ status: "PENDING" }, counts())).toMatchObject({
      hardDeleteAllowed: true,
      recommendedAction: "HARD_DELETE_ALLOWED",
      blockingDependencies: [],
      financialHistory: false,
      tradingHistory: false,
      auditHistory: false,
    });
  });

  it("denies deletion while open positions or pending commands exist", () => {
    expect(
      classifyDeletionPreview(
        { status: "ACTIVE" },
        counts({ positions: "1", open_positions: "1", orders: "2", pending_orders: "1" }),
      ),
    ).toMatchObject({
      hardDeleteAllowed: false,
      openTradingState: true,
      tradingHistory: true,
      recommendedAction: "DENIED",
    });
  });

  it("preserves terminal accounts with financial and audit history", () => {
    const preview = classifyDeletionPreview(
      { status: "CLOSED" },
      counts({ ledger_entries: "2", payouts: "1", account_events: "3" }),
    );
    expect(preview).toMatchObject({
      hardDeleteAllowed: false,
      financialHistory: true,
      auditHistory: true,
      recommendedAction: "ARCHIVE_ONLY",
    });
    expect(preview.blockingDependencies.map(({ key }) => key)).toEqual([
      "account_events",
      "ledger_entries",
      "payouts",
    ]);
  });

  it("routes a settled active account to a future authoritative deactivation boundary", () => {
    expect(classifyDeletionPreview({ status: "ACTIVE" }, counts())).toMatchObject({
      hardDeleteAllowed: false,
      openTradingState: false,
      recommendedAction: "DEACTIVATE_ONLY",
    });
  });

  it("preserves durable outbox and idempotency references even without relational children", () => {
    const preview = classifyDeletionPreview(
      { status: "PENDING" },
      counts({ outbox_messages: "1", idempotency_records: "2" }),
    );
    expect(preview).toMatchObject({
      hardDeleteAllowed: false,
      auditHistory: true,
      recommendedAction: "ARCHIVE_ONLY",
    });
    expect(preview.blockingDependencies.map(({ key }) => key)).toEqual([
      "outbox_messages",
      "idempotency_records",
    ]);
  });

  it("starts account detail reads in a read-only repeatable-read transaction", async () => {
    const client = {
      query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
      release: vi.fn(),
    };
    const connect = vi.fn().mockResolvedValue(client);
    const service = new AccountOperationsService({
      database: { pool: { connect } },
    } as unknown as RuntimeClients);

    await expect(service.detail("81000000-0000-4000-8000-000000000010")).rejects.toMatchObject({
      code: "TRADING_ACCOUNT_NOT_FOUND",
    });
    expect(client.query).toHaveBeenNthCalledWith(1, "BEGIN");
    expect(client.query).toHaveBeenNthCalledWith(
      2,
      "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
      [],
    );
    expect(client.query).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining("FROM trading_accounts account"),
      ["81000000-0000-4000-8000-000000000010"],
    );
    expect(client.query).toHaveBeenNthCalledWith(4, "ROLLBACK");
    expect(client.release).toHaveBeenCalledOnce();
  });
});

describe("trading-account deletion safeguard for lifecycle records", () => {
  it("never allows a mapped account to be hard deleted and keeps it as lifecycle history", () => {
    const preview = classifyDeletionPreview(
      { status: "PENDING" },
      counts({ lifecycle_records: "1" }),
    );
    expect(preview).toMatchObject({
      hardDeleteAllowed: false,
      recommendedAction: "ARCHIVE_ONLY",
    });
    expect(preview.blockingDependencies.map(({ key }) => key)).toEqual(["lifecycle_records"]);
  });
});

describe("Admin status command lifecycle gate", () => {
  const accountId = "81000000-0000-4000-8000-000000000011";
  const context = {
    actorId: "81000000-0000-4000-8000-000000000012",
    actorRole: "SUPER_ADMIN" as const,
    sessionId: "81000000-0000-4000-8000-000000000013",
    requestId: "request",
    correlationId: null,
  };
  const input = { reason: "Account review requested", idempotencyKey: "key-1" };

  interface Script {
    status?: string;
    lockReason?: string | null;
    replay?: { request_fingerprint: string; response_snapshot: unknown } | undefined;
  }
  function service(script: Script = {}) {
    const statements: string[] = [];
    const client = {
      query: vi.fn((sql: string) => {
        statements.push(sql.trim().split(/\s+/).slice(0, 3).join(" "));
        if (sql.startsWith("SELECT status,lock_reason"))
          return Promise.resolve({
            rows: [
              {
                status: script.status ?? "ACTIVE",
                lock_reason: script.lockReason ?? null,
                version: "3",
              },
            ],
            rowCount: 1,
          });
        if (sql.includes("FROM idempotency_records"))
          return Promise.resolve({
            rows: script.replay ? [script.replay] : [],
            rowCount: script.replay ? 1 : 0,
          });
        if (sql.includes("AS blocked"))
          return Promise.resolve({ rows: [{ blocked: false }], rowCount: 1 });
        if (sql.startsWith("UPDATE trading_accounts"))
          return Promise.reject(new Error("PROCEEDED_PAST_GATE"));
        return Promise.resolve({ rows: [], rowCount: 0 });
      }),
      release: vi.fn(),
    };
    const instance = new AccountOperationsService({
      database: { pool: { connect: vi.fn().mockResolvedValue(client) } },
    } as unknown as RuntimeClients);
    return { instance, client, statements };
  }
  const fingerprintFor = async (action: "LOCK" | "UNLOCK") =>
    (await import("node:crypto"))
      .createHash("sha256")
      .update(JSON.stringify({ accountId, action, reason: input.reason }))
      .digest("hex");

  beforeEach(() => {
    vi.clearAllMocks();
    lifecycleMocks.gate.mockResolvedValue({ kind: "NO_LIFECYCLE" });
  });

  it.each([
    ["LOCK", "ACTIVE", null, "ADMIN_LOCK"],
    ["UNLOCK", "LOCKED", "ADMIN_LOCK:review", "ADMIN_UNLOCK"],
  ] as const)(
    "%s asks the gate for %s after the replay lookup and before eligibility",
    async (action, status, lockReason, command) => {
      const { instance, client } = service({ status, lockReason });
      await expect(instance.changeStatus(accountId, action, input, context)).rejects.toThrow(
        "PROCEEDED_PAST_GATE",
      );
      expect(lifecycleMocks.gate).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        accountId,
        command,
      );
      const lookupOrder =
        client.query.mock.invocationCallOrder[
          client.query.mock.calls.findIndex(([text]) =>
            String(text).includes("FROM idempotency_records"),
          )
        ]!;
      const gateOrder = lifecycleMocks.gate.mock.invocationCallOrder[0]!;
      expect(lookupOrder).toBeLessThan(gateOrder);
    },
  );

  it.each([
    ["TERMINAL_COMMITTED", "The account lifecycle does not permit this operation"],
    ["ALREADY_TERMINAL", "The account lifecycle does not permit this operation"],
    ["EXPIRED", "The account lifecycle does not permit this operation"],
    ["ACTIVE_HOLD", "An account lifecycle hold prevents unlock"],
  ] as const)(
    "a blocked gate (%s) commits first, then refuses with STATE_CONFLICT",
    async (reason, message) => {
      lifecycleMocks.gate.mockResolvedValue({
        kind: "BLOCKED",
        code: "ACCOUNT_NOT_ACTIVE",
        reason,
        committed: true,
      });
      const { instance, client, statements } = service({
        status: "LOCKED",
        lockReason: "ADMIN_LOCK:review",
      });
      await expect(
        instance.changeStatus(accountId, "UNLOCK", input, context),
      ).rejects.toMatchObject({
        code: "STATE_CONFLICT",
        message,
      });
      // The refusal is thrown after the transaction committed, so the gate's writes survive.
      expect(statements).toContain("COMMIT");
      expect(statements).not.toContain("ROLLBACK");
      expect(client.query.mock.calls.map(([text]) => String(text))).not.toContainEqual(
        expect.stringContaining("UPDATE trading_accounts"),
      );
      expect(client.release).toHaveBeenCalledOnce();
    },
  );

  it("a blocked gate also refuses LOCK before any account write", async () => {
    lifecycleMocks.gate.mockResolvedValue({
      kind: "BLOCKED",
      code: "ACCOUNT_NOT_ACTIVE",
      reason: "ALREADY_TERMINAL",
      committed: false,
    });
    const { instance, statements } = service();
    await expect(instance.changeStatus(accountId, "LOCK", input, context)).rejects.toMatchObject({
      code: "STATE_CONFLICT",
    });
    expect(statements).toContain("COMMIT");
  });

  it("a CLEAR lifecycle proceeds exactly like an unmapped account", async () => {
    lifecycleMocks.gate.mockResolvedValue({ kind: "CLEAR" });
    const { instance } = service();
    await expect(instance.changeStatus(accountId, "LOCK", input, context)).rejects.toThrow(
      "PROCEEDED_PAST_GATE",
    );
  });

  it("an idempotent replay returns the recorded response before the gate runs", async () => {
    const recorded = { accountId, status: "ACTIVE", lockReason: null, version: "9" };
    const { instance } = service({
      status: "LOCKED",
      lockReason: "ADMIN_LOCK:review",
      replay: {
        request_fingerprint: await fingerprintFor("UNLOCK"),
        response_snapshot: recorded,
      },
    });
    await expect(instance.changeStatus(accountId, "UNLOCK", input, context)).resolves.toEqual(
      recorded,
    );
    expect(lifecycleMocks.gate).not.toHaveBeenCalled();
    expect(lifecycleMocks.auditEvent).toHaveBeenCalledOnce();
  });

  it("an unknown account never reaches the gate", async () => {
    const { instance, client } = service();
    client.query.mockImplementationOnce(() => Promise.resolve({ rows: [], rowCount: 0 }));
    client.query.mockImplementationOnce(() => Promise.resolve({ rows: [], rowCount: 0 }));
    client.query.mockImplementationOnce(() => Promise.resolve({ rows: [], rowCount: 0 }));
    await expect(instance.changeStatus(accountId, "LOCK", input, context)).rejects.toMatchObject({
      code: "TRADING_ACCOUNT_NOT_FOUND",
    });
    expect(lifecycleMocks.gate).not.toHaveBeenCalled();
  });
});
