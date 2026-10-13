import { setDatabaseRiskClock } from "@propfirm/database/test-utils";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DrizzleChallengeSettledExecutionMetrics } from "../../challenge-rules/infrastructure/drizzle-settled-execution-metrics.js";
import { AdminBalanceAdjustmentService } from "../application/admin-balance-adjustment-service.js";
import type { EngineRuntime } from "../../runtime/application/index.js";
import type { EngineMarketData } from "../../market-data/application/index.js";
import { PostgresUtcRiskBoundary } from "../../risk/infrastructure/postgres-utc-risk-boundary.js";
import {
  PostgresPositionClosePersistence,
  type PositionCloseInput,
} from "./postgres-position-close-persistence.js";

const OPENED_AT = new Date("2026-10-07T10:00:00.000Z");
const EXECUTED_AT = new Date("2026-10-07T12:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

describe("position close provenance against PostgreSQL", () => {
  let testDatabase: IsolatedTestDatabase;
  let userId: string;
  let persistence: PostgresPositionClosePersistence;

  beforeAll(async () => {
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    persistence = new PostgresPositionClosePersistence(
      testDatabase.client,
      new DrizzleChallengeSettledExecutionMetrics(testDatabase.client, {
        brokerTradingDay: (instant) => instant.toISOString().slice(0, 10),
      }),
    );
  }, 30_000);

  beforeEach(async () => {
    await resetDatabaseTables(testDatabase);
    await setDatabaseRiskClock(testDatabase, EXECUTED_AT);
    userId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,100701,'close-provenance@example.test','close-provenance@example.test',
               'ACTIVE',$2,$2)`,
      [userId, OPENED_AT],
    );
  });

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  async function seedPosition(
    overrides: Partial<{
      purpose: "CHALLENGE" | "COMPETITION";
      status: "ACTIVE" | "BREACH_PROCESSING";
    }> = {},
  ): Promise<PositionCloseInput> {
    const accountId = randomUUID();
    const positionId = randomUUID();
    // Non-challenge regressions isolate close classification from qualification metrics.
    // Breach cases use the terminal CHALLENGE/BREACH_PROCESSING path.
    await testDatabase.client.query(
      `INSERT INTO trading_accounts
         (id,user_id,public_account_id,purpose,currency,starting_balance,balance,
          equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,
          status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at,version)
       VALUES ($1,$2,$3,$4,'USD',100000,100000,100000,0,0,1000,$5,'{}'::jsonb,7,$6,$6,$6,0)`,
      [
        accountId,
        userId,
        `PF-CLOSE-${accountId}`,
        overrides.purpose ?? "COMPETITION",
        overrides.status ?? "ACTIVE",
        OPENED_AT,
      ],
    );
    await testDatabase.client.query(
      `INSERT INTO positions
         (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,
          stop_loss,take_profit,opened_at,status,version)
       VALUES ($1,$2,'EURUSD','BUY',1,1,1.1,1.09,1.12,$3,'OPEN',0)`,
      [positionId, accountId, OPENED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO trade_executions
         (id,trading_account_id,position_id,execution_type,symbol,side,volume,
          spread_markup_points,slippage_points,execution_price,commission,swap,
          executed_at,created_at,required_margin)
       VALUES ($1,$2,$3,'OPEN','EURUSD','BUY',1,0,0,1.1,2.5,0,$4,$4,1000)`,
      [randomUUID(), accountId, positionId, OPENED_AT],
    );
    return {
      accountId,
      positionId,
      clientCommandId: `close:${positionId}`,
      executionId: randomUUID(),
      volume: "1",
      grossRealizedPnl: "-2000",
      expectedPositionVersion: 0n,
      expectedOpenVolume: "1",
      rawProviderBid: "1.0801",
      rawProviderAsk: "1.0803",
      effectiveBid: "1.08005",
      effectiveAsk: "1.08035",
      spreadMarkupPoints: "0.0001",
      slippagePoints: "0.00005",
      baseExecutionPrice: "1.08005",
      executionPrice: "1.08",
      closingCommission: "1.25",
      provider: "TEST",
      providerTimestamp: EXECUTED_AT,
      executedAt: EXECUTED_AT,
    };
  }

  async function executionEvidence(executionId: string) {
    const result = await testDatabase.client.query<Record<string, unknown>>(
      `SELECT close_reason,execution_type,symbol,side,volume,raw_provider_bid,raw_provider_ask,
              effective_bid,effective_ask,spread_markup_points,slippage_category,
              slippage_points,base_execution_price,execution_price,required_margin,
              commission,swap,gross_realized_pnl,net_realized_pnl,provider,
              provider_timestamp,executed_at,created_at,execution_config_version,
              rule_snapshot_version,order_id
         FROM trade_executions WHERE id=$1`,
      [executionId],
    );
    expect(result.rows).toHaveLength(1);
    return result.rows[0];
  }

  async function financialState(input: PositionCloseInput) {
    const result = await testDatabase.client.query<Record<string, unknown>>(
      `SELECT account.balance,account.equity_snapshot,account.realized_pnl_snapshot,
              account.version AS account_version,position.entry_price AS fill_price,
              position.initial_volume,position.open_volume,position.status AS position_status,
              position.closed_at,position.version AS position_version
         FROM trading_accounts account
         JOIN positions position ON position.trading_account_id=account.id
        WHERE account.id=$1 AND position.id=$2`,
      [input.accountId, input.positionId],
    );
    expect(result.rows).toHaveLength(1);
    return result.rows[0];
  }

  it.each([
    ["BREACH_LIQUIDATION", "1", "LIQUIDATION"],
    ["MANUAL", "1", "CLOSE"],
    ["MANUAL", "0.4", "PARTIAL_CLOSE"],
    ["STOP_LOSS", "1", "SL"],
    ["TAKE_PROFIT", "1", "TP"],
    ["NEWS_WINDOW", "1", "CLOSE"],
    ["NEWS_WINDOW", "0.4", "PARTIAL_CLOSE"],
    ["COMPETITION_END", "1", "CLOSE"],
    ["COMPETITION_END", "0.4", "PARTIAL_CLOSE"],
  ] as const)("stores %s closing volume %s as %s", async (reason, volume, executionType) => {
    const input = {
      ...(await seedPosition(
        reason === "BREACH_LIQUIDATION"
          ? { purpose: "CHALLENGE", status: "BREACH_PROCESSING" }
          : {},
      )),
      reason,
      volume,
      grossRealizedPnl: volume === "1" ? "-2000" : "-800",
    };
    await persistence.close(input);
    expect(await executionEvidence(input.executionId)).toMatchObject({
      execution_type: executionType,
      close_reason: reason,
      volume: volume === "1" ? "1.00000000" : "0.40000000",
      slippage_category:
        reason === "STOP_LOSS" ? "STOP_LOSS" : reason === "TAKE_PROFIT" ? "TAKE_PROFIT" : null,
    });
    expect(await financialState(input)).toMatchObject({
      position_status: volume === "1" ? "CLOSED" : "OPEN",
      open_volume: volume === "1" ? "0.00000000" : "0.60000000",
    });
    const evidence = await testDatabase.client.query(
      `SELECT mutation.before_balance::text,mutation.delta::text,mutation.after_balance::text,
              mutation.balance_version::text,mutation.source_event_id,
              execution.net_realized_pnl::text
         FROM balance_mutations mutation JOIN trade_executions execution
           ON execution.id=mutation.source_event_id
        WHERE mutation.trading_account_id=$1 AND mutation.source_type='TRADE_SETTLEMENT'`,
      [input.accountId],
    );
    const net = volume === "1" ? "-2003.75000000" : "-802.25000000";
    expect(evidence.rows).toEqual([
      {
        before_balance: "100000.00000000",
        delta: net,
        after_balance: volume === "1" ? "97996.25000000" : "99197.75000000",
        balance_version: "1",
        source_event_id: input.executionId,
        net_realized_pnl: net,
      },
    ]);
  });

  it("journals a profitable close once across identical settlement replay", async () => {
    const input = { ...(await seedPosition()), grossRealizedPnl: "50" };
    await persistence.close(input);
    await persistence.close(input);
    const journal = await testDatabase.client.query(
      "SELECT balance_version::text,before_balance::text,delta::text,after_balance::text FROM balance_mutations WHERE trading_account_id=$1 AND source_event_id=$2",
      [input.accountId, input.executionId],
    );
    expect(journal.rows).toEqual([
      {
        balance_version: "1",
        before_balance: "100000.00000000",
        delta: "46.25000000",
        after_balance: "100046.25000000",
      },
    ]);
  });

  it("does not consume a version on an exactly zero-net close", async () => {
    const input = { ...(await seedPosition()), grossRealizedPnl: "3.75" };
    await persistence.close(input);
    expect(
      (
        await testDatabase.client.query(
          "SELECT balance_version::text,balance::text FROM trading_accounts WHERE id=$1",
          [input.accountId],
        )
      ).rows,
    ).toEqual([{ balance_version: "0", balance: "100000.00000000" }]);
    expect(
      (
        await testDatabase.client.query(
          "SELECT source_type FROM balance_mutations WHERE trading_account_id=$1",
          [input.accountId],
        )
      ).rows,
    ).toEqual([{ source_type: "INITIAL_ACCOUNT" }]);
  });

  it("journals an approved Admin adjustment once and rejects a no-op without another version", async () => {
    const { accountId } = await seedPosition();
    const admin = randomUUID(),
      approver = randomUUID(),
      session = randomUUID(),
      elevation = randomUUID(),
      governance = randomUUID();
    for (const id of [admin, approver])
      await testDatabase.client.query(
        "INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at) VALUES($1,$2,$2,'Balance admin','SUPER_ADMIN','ACTIVE',$3,$3)",
        [id, `${id}@test.example`, OPENED_AT],
      );
    await testDatabase.client.query(
      "INSERT INTO admin_sessions(id,admin_id,refresh_family_id,refresh_secret_hash,token_version,created_at,last_active_at,expires_at,idle_expires_at) VALUES($1,$2,$3,'fixture',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP+INTERVAL '5 minutes',CURRENT_TIMESTAMP+INTERVAL '5 minutes')",
      [session, admin, randomUUID()],
    );
    await testDatabase.client.query(
      "INSERT INTO admin_break_glass_sessions(id,admin_id,admin_session_id,reason,request_id,activated_at,expires_at) VALUES($1,$2,$3,'Journal integration proof','fixture',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP+INTERVAL '5 minutes')",
      [elevation, admin, session],
    );
    async function approve(id: string) {
      await testDatabase.client.query(
        "INSERT INTO admin_governance_requests(id,requester_admin_id,approver_admin_id,action_type,target_type,target_id,reason,payload,status,execution_status,created_at) VALUES($1,$2,$3,'FORCE_SET_BALANCE','TRADING_ACCOUNT',$4,'Journal integration proof',$5::jsonb,'APPROVED','AWAITING_EXECUTION',CURRENT_TIMESTAMP)",
        [id, admin, approver, accountId, JSON.stringify({ targetBalance: "100010.12345678" })],
      );
    }
    await approve(governance);
    // Runtime/market/risk ports isolate the durable Admin business method; SQL is real.
    const hot = { balance: "100000.00000000", status: "ACTIVE", positions: [] };
    const runtime = {
      containCapitalMovement: () => undefined,
      executeAccountCommand: async (
        _id: string,
        action: (account: typeof hot) => Promise<unknown>,
      ) => action(hot),
      hotState: {
        requireAccount: () => hot,
        updateAccountSettledBalance: (_id: string, balance: string) => {
          hot.balance = balance;
        },
      },
    } as unknown as EngineRuntime;
    const service = new AdminBalanceAdjustmentService(
      testDatabase.client,
      runtime,
      {} as EngineMarketData,
    );
    const command = {
      accountId,
      adminId: admin,
      adminSessionId: session,
      breakGlassId: elevation,
      governanceRequestId: governance,
      targetBalance: "100010.12345678",
      expectedBalance: "100000.00000000",
      reason: "Journal integration proof",
      requestId: "fixture",
      idempotencyKey: randomUUID(),
    };
    // The actual approved Admin command queues behind account authority. A
    // committed freeze rolls its adjustment, ledger and governance effects back.
    const freezer = await testDatabase.client.pool.connect(),
      boundary = new PostgresUtcRiskBoundary(testDatabase.client);
    let adjustment: ReturnType<typeof service.setBalance> | undefined;
    try {
      await setDatabaseRiskClock(testDatabase, new Date("2026-10-07T23:58:01Z"));
      await freezer.query("BEGIN");
      const fence = (
        await freezer.query<{ id: string }>("SELECT public.freeze_account_day($1) AS id", [
          accountId,
        ])
      ).rows[0]!.id;
      adjustment = service.setBalance(command);
      const rejected = expect(adjustment).rejects.toThrow("ACCOUNT_DAY_FENCED");
      let blocked = false;
      for (let i = 0; i < 200; i++) {
        const wait = await testDatabase.client.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%trading_accounts%FOR UPDATE%'",
          [],
        );
        if (wait.rows[0]!.n > 0) {
          blocked = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
      await freezer.query("COMMIT");
      await rejected;
      expect(
        (
          await testDatabase.client.query(
            `SELECT (SELECT count(*)::int FROM balance_adjustments WHERE trading_account_id=$1) AS adjustments,
        (SELECT count(*)::int FROM ledger_transactions WHERE idempotency_key=$2) AS ledgers,
        (SELECT execution_status FROM admin_governance_requests WHERE id=$3) AS governance`,
            [accountId, `admin-force-balance:${command.idempotencyKey}`, governance],
          )
        ).rows[0],
      ).toEqual({ adjustments: 0, ledgers: 0, governance: "AWAITING_EXECUTION" });
      await testDatabase.client.query("SELECT public.witness_account_day_fence($1,$2)", [
        accountId,
        fence,
      ]);
      await setDatabaseRiskClock(testDatabase, new Date("2026-10-08T00:00:05Z"));
      await boundary.recoverAccount(accountId);
      expect(
        (
          await testDatabase.client.query(
            "SELECT closed_balance::text,balance_version::text FROM risk_boundary_captures WHERE trading_account_id=$1",
            [accountId],
          )
        ).rows,
      ).toEqual([{ closed_balance: "100000.00000000", balance_version: "0" }]);
    } finally {
      await freezer.query("ROLLBACK");
      await adjustment?.catch(() => undefined);
      freezer.release();
    }
    const first = await service.setBalance(command);
    expect(first).toMatchObject({
      before: "100000.00000000",
      delta: "10.12345678",
      after: "100010.12345678",
      replay: false,
    });
    expect(await service.setBalance(command)).toMatchObject({ ...first, replay: true });
    expect(
      (
        await testDatabase.client.query(
          "SELECT before_balance::text,delta::text,after_balance::text,source_event_id FROM balance_mutations WHERE trading_account_id=$1 AND source_type='ADMIN_BALANCE_ADJUSTMENT'",
          [accountId],
        )
      ).rows,
    ).toEqual([
      {
        before_balance: "100000.00000000",
        delta: "10.12345678",
        after_balance: "100010.12345678",
        source_event_id: first.adjustmentId,
      },
    ]);
    const next = randomUUID();
    await approve(next);
    await expect(
      service.setBalance({
        ...command,
        governanceRequestId: next,
        expectedBalance: "100010.12345678",
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "BALANCE_UNCHANGED" });
    expect(
      (
        await testDatabase.client.query(
          "SELECT balance_version::text FROM trading_accounts WHERE id=$1",
          [accountId],
        )
      ).rows,
    ).toEqual([{ balance_version: "1" }]);
  });

  it("retains CLOSE when a full close omits its manual reason", async () => {
    const input = await seedPosition();
    await persistence.close(input);
    expect(await executionEvidence(input.executionId)).toMatchObject({ execution_type: "CLOSE" });
  });

  it("changes only execution provenance relative to an equivalent generic full close", async () => {
    const manualInput = { ...(await seedPosition()), reason: "MANUAL" as const };
    const manualResult = await persistence.close(manualInput);
    const manualEvidence = await executionEvidence(manualInput.executionId);
    const manualState = await financialState(manualInput);
    const breachInput = {
      ...(await seedPosition({ purpose: "CHALLENGE", status: "BREACH_PROCESSING" })),
      reason: "BREACH_LIQUIDATION" as const,
    };
    const openingBefore = await testDatabase.client.query<Record<string, unknown>>(
      "SELECT * FROM trade_executions WHERE position_id=$1 AND execution_type='OPEN'",
      [breachInput.positionId],
    );
    const breachResult = await persistence.close(breachInput);
    const breachEvidence = await executionEvidence(breachInput.executionId);

    expect(manualEvidence).toMatchObject({ execution_type: "CLOSE" });
    expect(breachEvidence).toEqual({
      ...manualEvidence,
      execution_type: "LIQUIDATION",
      close_reason: "BREACH_LIQUIDATION",
    });
    expect(breachEvidence).toMatchObject({
      base_execution_price: "1.08005000",
      execution_price: "1.08000000",
      gross_realized_pnl: "-2000.00000000",
      net_realized_pnl: "-2003.75000000",
      commission: "1.25000000",
      swap: "0.00000000",
    });
    expect(await financialState(breachInput)).toEqual(manualState);
    expect(manualState).toEqual({
      balance: "97996.25000000",
      equity_snapshot: "97996.25000000",
      realized_pnl_snapshot: "-2003.75000000",
      account_version: "1",
      fill_price: "1.10000000",
      initial_volume: "1.00000000",
      open_volume: "0.00000000",
      position_status: "CLOSED",
      closed_at: EXECUTED_AT,
      position_version: "1",
    });
    expect(breachResult).toEqual({
      ...manualResult,
      executionId: breachInput.executionId,
      positionId: breachInput.positionId,
    });
    const openingAfter = await testDatabase.client.query<Record<string, unknown>>(
      "SELECT * FROM trade_executions WHERE position_id=$1 AND execution_type='OPEN'",
      [breachInput.positionId],
    );
    expect(openingAfter.rows).toEqual(openingBefore.rows);
  });

  it("replays the same breach command without duplicating settlement or changing balance twice", async () => {
    const input = {
      ...(await seedPosition({ purpose: "CHALLENGE", status: "BREACH_PROCESSING" })),
      reason: "BREACH_LIQUIDATION" as const,
    };
    const first = await persistence.close(input);
    const settledState = await financialState(input);
    const settledExecution = await executionEvidence(input.executionId);
    const replayed = await persistence.close(input);
    expect(replayed).toEqual({ ...first, replayed: true });
    expect(
      await persistence.findReplay(
        input.accountId,
        input.clientCommandId,
        input.positionId,
        input.volume,
        input.reason,
      ),
    ).toEqual(replayed);
    expect(await financialState(input)).toEqual(settledState);
    expect(await executionEvidence(input.executionId)).toEqual(settledExecution);

    const durable = await testDatabase.client.query<Record<string, unknown>>(
      `SELECT account.balance,account.version AS account_version,
              (SELECT COUNT(*)::text FROM trade_executions
                WHERE position_id=$2) AS executions,
              (SELECT COUNT(*)::text FROM trade_executions
                WHERE position_id=$2 AND execution_type='LIQUIDATION') AS liquidations,
              (SELECT COUNT(*)::text FROM account_events
                WHERE trading_account_id=$1 AND event_type='PositionSettlementRecorded') AS settlements,
              (SELECT COUNT(*)::text FROM outbox_messages
                WHERE aggregate_id=$3 AND event_type='PositionSettlementRecorded') AS settlement_outbox,
              (SELECT COUNT(*)::text FROM idempotency_records
                WHERE scope='TRADING_POSITION_CLOSE' AND idempotency_key=$4) AS replay_records,
              (SELECT payload->>'executionType' FROM account_events
                WHERE trading_account_id=$1 AND event_type='PositionSettlementRecorded') AS event_execution_type,
              (SELECT payload->>'executionType' FROM outbox_messages
                WHERE aggregate_id=$3 AND event_type='PositionSettlementRecorded') AS outbox_execution_type
         FROM trading_accounts account WHERE account.id=$1`,
      [
        input.accountId,
        input.positionId,
        input.executionId,
        `${input.accountId}:${input.clientCommandId}`,
      ],
    );
    expect(durable.rows[0]).toEqual({
      balance: "97996.25000000",
      account_version: "1",
      executions: "2",
      liquidations: "1",
      settlements: "1",
      settlement_outbox: "1",
      replay_records: "1",
      event_execution_type: "LIQUIDATION",
      outbox_execution_type: "LIQUIDATION",
    });
  });

  it("leaves existing generic CLOSE execution rows unchanged", async () => {
    const historicalInput = { ...(await seedPosition()), reason: "MANUAL" as const };
    await persistence.close(historicalInput);
    const historicalBefore = await testDatabase.client.query<Record<string, unknown>>(
      "SELECT * FROM trade_executions WHERE id=$1",
      [historicalInput.executionId],
    );
    expect(historicalBefore.rows[0]).toMatchObject({ execution_type: "CLOSE" });

    await persistence.close({
      ...(await seedPosition({ purpose: "CHALLENGE", status: "BREACH_PROCESSING" })),
      reason: "BREACH_LIQUIDATION",
    });
    const historicalAfter = await testDatabase.client.query<Record<string, unknown>>(
      "SELECT * FROM trade_executions WHERE id=$1",
      [historicalInput.executionId],
    );
    expect(historicalAfter.rows).toEqual(historicalBefore.rows);
  });
});
