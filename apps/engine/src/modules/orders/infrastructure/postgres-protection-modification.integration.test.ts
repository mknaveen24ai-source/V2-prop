import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  seedWeeklyTradingFixture,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PostgresProtectionModification } from "./postgres-protection-modification.js";
import { ProtectionModificationService } from "../application/protection-modification-service.js";
import { EngineHotState, type HydratedTradingAccount } from "../../runtime/domain/index.js";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import type { EngineRuntime } from "../../runtime/application/index.js";
import type { EngineMarketData } from "../../market-data/application/index.js";
const now = new Date("2026-10-07T12:00:00Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
describe("position protection PostgreSQL authority", () => {
  let db: IsolatedTestDatabase;
  let persistence: PostgresProtectionModification;
  let accountId: string;
  let userId: string;
  let positionId: string;
  beforeAll(async () => {
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    persistence = new PostgresProtectionModification(db.client);
  }, 30000);
  beforeEach(async () => {
    await resetDatabaseTables(db);
    await setDatabaseRiskClock(db, now);
    accountId = randomUUID();
    userId = randomUUID();
    positionId = randomUUID();
    await db.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,8401,'protection@example.test','protection@example.test','ACTIVE',$2,$2)",
      [userId, now],
    );
    await db.client.query(
      "INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at) VALUES($1,$2,'PZ-PROTECTION','CHALLENGE','USD',5000,5000,5000,0,0,0,'ACTIVE','{}',1,$3,$3)",
      [accountId, userId, now],
    );
    await db.client.query(
      "INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,status,opened_at) VALUES($1,$2,'EURUSD','BUY',1,1,1.1,'OPEN',$3)",
      [positionId, accountId, now],
    );
    await seedWeeklyTradingFixture(db, accountId, now, ["EURUSD"]);
  });
  afterAll(async () => {
    if (db) {
      await db.close();
      await db.destroy();
    }
  }, 30000);
  const command = () => ({ accountId, userId, positionId, clientCommandId: randomUUID() });
  it("sets, modifies and removes both levels with immutable provenance and no settlement", async () => {
    const first = await persistence.modify(
      { ...command(), stopLoss: "1.09", takeProfit: "1.12" },
      () => "1.1",
      now,
    );
    expect(first).toMatchObject({
      stopLoss: "1.09000000",
      takeProfit: "1.12000000",
      positionVersion: "1",
    });
    const second = await persistence.modify({ ...command(), stopLoss: "1.08" }, () => "1.1", now);
    expect(second).toMatchObject({
      stopLoss: "1.08000000",
      takeProfit: "1.12000000",
      positionVersion: "2",
    });
    await persistence.modify({ ...command(), stopLoss: null, takeProfit: null }, () => "1.1", now);
    expect(
      (
        await db.client.query(
          "SELECT stop_loss,take_profit,open_volume FROM positions WHERE id=$1",
          [positionId],
        )
      ).rows,
    ).toEqual([{ stop_loss: null, take_profit: null, open_volume: "1.00000000" }]);
    expect(
      (
        await db.client.query("SELECT balance,equity_snapshot FROM trading_accounts WHERE id=$1", [
          accountId,
        ])
      ).rows,
    ).toEqual([{ balance: "5000.00000000", equity_snapshot: "5000.00000000" }]);
    expect(
      (await db.client.query("SELECT payload FROM account_events ORDER BY sequence", [])).rows[1],
    ).toMatchObject({
      payload: {
        oldStopLoss: "1.09000000",
        newStopLoss: "1.08000000",
        oldTakeProfit: "1.12000000",
        newTakeProfit: "1.12000000",
        userId,
      },
    });
    expect(
      (
        await db.client.query(
          "SELECT id FROM outbox_messages WHERE event_type='PositionProtectionModified'",
          [],
        )
      ).rows,
    ).toHaveLength(3);
    expect((await db.client.query("SELECT id FROM trade_executions", [])).rows).toHaveLength(0);
  });
  it("serializes duplicate commands and replays after a locked/closed state without modifying it", async () => {
    const input = { ...command(), stopLoss: "1.09" };
    const results = await Promise.all([
      persistence.modify(input, () => "1.1"),
      persistence.modify(input, () => "1.1"),
    ]);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect((await db.client.query("SELECT id FROM account_events", [])).rows).toHaveLength(1);
    await db.client.query("UPDATE trading_accounts SET status='LOCKED' WHERE id=$1", [accountId]);
    await db.client.query(
      "UPDATE positions SET status='CLOSED',open_volume=0,closed_at=$2 WHERE id=$1",
      [positionId, now],
    );
    expect(
      (
        await persistence.modify(input, () => {
          throw new Error("No feed");
        })
      ).replayed,
    ).toBe(true);
    await expect(
      persistence.modify({ ...input, stopLoss: "1.08" }, () => "1.1"),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_CONFLICT" });
  });
  it("rejects foreign accounts/positions, closed positions, locked accounts and invalid precision atomically", async () => {
    await expect(
      persistence.modify({ ...command(), userId: randomUUID(), stopLoss: "1.09" }, () => "1.1"),
    ).rejects.toMatchObject({ code: "TRADING_ACCOUNT_NOT_FOUND" });
    await expect(
      persistence.modify({ ...command(), positionId: randomUUID(), stopLoss: "1.09" }, () => "1.1"),
    ).rejects.toMatchObject({ code: "POSITION_NOT_FOUND" });
    await expect(
      persistence.modify({ ...command(), stopLoss: "1.099999" }, () => "1.1"),
    ).rejects.toMatchObject({ code: "INVALID_PROTECTION" });
    await db.client.query("UPDATE trading_accounts SET status='LOCKED' WHERE id=$1", [accountId]);
    await expect(
      persistence.modify({ ...command(), stopLoss: "1.09" }, () => "1.1"),
    ).rejects.toMatchObject({ code: "ACCOUNT_NOT_ACTIVE" });
    await db.client.query("UPDATE trading_accounts SET status='ACTIVE' WHERE id=$1", [accountId]);
    await db.client.query(
      "UPDATE positions SET status='CLOSED',open_volume=0,closed_at=$2 WHERE id=$1",
      [positionId, now],
    );
    await expect(
      persistence.modify({ ...command(), takeProfit: "1.12" }, () => "1.1"),
    ).rejects.toMatchObject({ code: "POSITION_NOT_OPEN" });
    expect((await db.client.query("SELECT id FROM account_events", [])).rows).toHaveLength(0);
  });
  it("updates hot protection on the bid mark and never rolls back a later version on replay", async () => {
    const fixture = createHydratedAccountFixture(accountId);
    const account = {
      ...fixture,
      userId,
      positions: [{ ...fixture.positions[0]!, id: positionId }],
      pendingOrders: [],
    };
    const hotState = new EngineHotState({ accounts: [account], hydratedAt: now });
    const runtime = {
      hotState,
      executeAccountCommand: (_id: string, fn: (a: HydratedTradingAccount) => Promise<unknown>) =>
        fn(hotState.requireAccount(accountId)),
    } as unknown as EngineRuntime;
    const service = new ProtectionModificationService(
      runtime,
      {
        requireTradableQuote: () => ({ bid: "1.1", ask: "1.1002" }),
      } as unknown as EngineMarketData,
      persistence,
    );
    const first = { ...command(), takeProfit: "1.1001" };
    await service.modify(first);
    expect(hotState.requireAccount(accountId).positions[0]?.takeProfit).toBe("1.10010000");
    await service.modify({ ...command(), takeProfit: "1.12" });
    await service.modify(first);
    expect(hotState.requireAccount(accountId).positions[0]?.takeProfit).toBe("1.12000000");
  });
});
