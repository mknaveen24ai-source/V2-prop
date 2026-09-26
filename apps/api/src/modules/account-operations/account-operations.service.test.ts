import { describe, expect, it, vi } from "vitest";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import {
  AccountOperationsService,
  classifyDeletionPreview,
  type AccountDependencyCounts,
} from "./account-operations.service.js";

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
