import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import { TradingAccountNotFoundError, TradingService } from "../application/trading.service.js";
import type { EngineTradingClient } from "./engine-trading.client.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const NOW = new Date("2026-09-17T12:00:00.000Z");

describe("trader-owned trading read persistence", () => {
  let testDatabase: IsolatedTestDatabase;
  let service: TradingService;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
    service = new TradingService(
      { database: testDatabase.client } as unknown as RuntimeClients,
      {} as EngineTradingClient,
    );
  }, 30_000);

  afterEach(async () => {
    await resetDatabaseTables(testDatabase);
  });

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  async function seedUser(displayNumber: number, label: string): Promise<string> {
    const id = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO users
         (id, display_number, email_normalized, email_original, status, created_at, updated_at)
       VALUES ($1, $2, $3, $3, 'ACTIVE', $4, $4)`,
      [id, displayNumber, `${label}@example.test`, NOW],
    );
    return id;
  }

  async function seedAccount(userId: string, publicId: string): Promise<string> {
    const id = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO trading_accounts
         (id, user_id, public_account_id, purpose, currency, starting_balance, balance,
          equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, used_margin_snapshot,
          status, rule_snapshot, rule_snapshot_version, created_at, updated_at, activated_at)
       VALUES ($1, $2, $3, 'COMPETITION', 'USD', 100000, 100000, 100000, 0, 0, 0,
               'ACTIVE', '{}'::jsonb, 1, $4, $4, $4)`,
      [id, userId, publicId, NOW],
    );
    return id;
  }

  async function seedTradingState(accountId: string, commandId: string) {
    const orderId = randomUUID();
    const positionId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO orders
         (id, trading_account_id, client_command_id, order_type, side, symbol,
          requested_volume, status, created_at)
       VALUES ($1, $2, $3, 'MARKET', 'BUY', 'EURUSD', 1, 'FILLED', $4)`,
      [orderId, accountId, commandId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO positions
         (id, trading_account_id, symbol, side, initial_volume, open_volume, entry_price,
          opened_at, status)
       VALUES ($1, $2, 'EURUSD', 'BUY', 1, 1, 1.1, $3, 'OPEN')`,
      [positionId, accountId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO trade_executions
         (id, trading_account_id, order_id, position_id, execution_type, symbol, side,
          volume, execution_price, required_margin, executed_at, created_at)
       VALUES ($1, $2, $3, $4, 'OPEN', 'EURUSD', 'BUY', 1, 1.1, 2500, $5, $5)`,
      [randomUUID(), accountId, orderId, positionId, NOW],
    );
    return { orderId, positionId };
  }

  it("lists only the authenticated trader's durable orders and open positions", async () => {
    const owner = await seedUser(1, "owner");
    const other = await seedUser(2, "other");
    const ownedAccount = await seedAccount(owner, "PF-OWNER");
    const foreignAccount = await seedAccount(other, "PF-FOREIGN");
    const owned = await seedTradingState(ownedAccount, "owner-command");
    await seedTradingState(foreignAccount, "foreign-command");

    await expect(service.listOrders(owner, "PF-OWNER", { limit: 100 })).resolves.toMatchObject([
      { id: owned.orderId, clientCommandId: "owner-command", status: "FILLED" },
    ]);
    await expect(service.listPositions(owner, "PF-OWNER")).resolves.toMatchObject([
      {
        id: owned.positionId,
        status: "OPEN",
        openVolume: "1.00000000",
        requiredMargin: "2500.00000000",
      },
    ]);
    const serialized = JSON.stringify(await service.listOrders(owner, "PF-OWNER", { limit: 100 }));
    expect(serialized).not.toContain("foreign-command");
  });

  it("returns the same not-found boundary for another trader's account", async () => {
    const owner = await seedUser(1, "owner");
    const other = await seedUser(2, "other");
    await seedAccount(owner, "PF-OWNER");
    await seedAccount(other, "PF-FOREIGN");

    await expect(service.listOrders(owner, "PF-FOREIGN", { limit: 100 })).rejects.toBeInstanceOf(
      TradingAccountNotFoundError,
    );
    await expect(service.listPositions(owner, "PF-FOREIGN")).rejects.toBeInstanceOf(
      TradingAccountNotFoundError,
    );
  });
  it("checks account and position ownership before forwarding protection modification", async () => {
    const owner = await seedUser(1, "owner");
    const other = await seedUser(2, "other");
    const own = await seedAccount(owner, "PF-OWNER");
    const foreign = await seedAccount(other, "PF-FOREIGN");
    const owned = await seedTradingState(own, "owner");
    const external = await seedTradingState(foreign, "other");
    const modifyProtection = vi.fn().mockResolvedValue({ positionId: owned.positionId });
    const mutation = new TradingService(
      { database: testDatabase.client } as unknown as RuntimeClients,
      { modifyProtection } as unknown as EngineTradingClient,
    );
    await expect(
      mutation.modifyProtection(owner, "PF-FOREIGN", external.positionId, "key", {
        stopLoss: null,
      }),
    ).rejects.toBeInstanceOf(TradingAccountNotFoundError);
    await expect(
      mutation.modifyProtection(owner, "PF-OWNER", external.positionId, "key", { stopLoss: null }),
    ).rejects.toBeInstanceOf(TradingAccountNotFoundError);
    expect(modifyProtection).not.toHaveBeenCalled();
    await mutation.modifyProtection(owner, "PF-OWNER", owned.positionId, "key", { stopLoss: null });
    expect(modifyProtection).toHaveBeenCalledWith({
      userId: owner,
      accountId: own,
      positionId: owned.positionId,
      clientCommandId: "key",
      stopLoss: null,
    });
  });
});
