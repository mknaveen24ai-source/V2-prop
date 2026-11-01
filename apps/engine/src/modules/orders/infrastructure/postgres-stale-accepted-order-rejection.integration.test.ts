import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  seedVerifiedCalendarFixture,
  seedWeeklyTradingFixture,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ExecutionRecoveryService } from "../application/execution-recovery-service.js";
import { StaleAcceptedOrderRejectionService } from "../application/stale-accepted-order-rejection-service.js";
import { EngineRuntime } from "../../runtime/application/index.js";
import {
  PostgresEngineHydrationRepository,
  PostgresSingleEngineOwnership,
} from "../../runtime/infrastructure/index.js";
import { PostgresStaleAcceptedOrderRejection } from "./postgres-stale-accepted-order-rejection.js";

// D-69 against a real PostgreSQL: the durable accepted time (orders.created_at) is the only age
// clock, the rejection is one idempotent guarded UPDATE, and a restart (second runtime) never
// rejects or fills an already rejected order.

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const NOW = new Date("2026-09-07T12:00:30.000Z");

function readyMarketData() {
  return {
    start: () => Promise.resolve(),
    updateRequiredSymbols: () => undefined,
    isReady: () => true,
    reconcile: () => true,
    onStateChange: () => () => undefined,
    stopAccepting: () => undefined,
    stop: () => Promise.resolve(),
  };
}

describe("D-69 stale accepted order rejection against PostgreSQL", () => {
  let testDatabase: IsolatedTestDatabase;
  let accountId: string;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 60_000);

  beforeEach(async () => {
    await resetDatabaseTables(testDatabase);
    await setDatabaseRiskClock(testDatabase, NOW);
    await seedVerifiedCalendarFixture(testDatabase, NOW);
    const userId = randomUUID();
    accountId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO users
         (id, display_number, email_normalized, email_original, status, created_at, updated_at)
       VALUES ($1, 340001, 'stale-orders@example.test', 'stale-orders@example.test', 'ACTIVE', $2, $2)`,
      [userId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO trading_accounts
         (id, user_id, public_account_id, purpose, currency, starting_balance, balance,
          equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, used_margin_snapshot,
          status, rule_snapshot, rule_snapshot_version, created_at, updated_at, activated_at, version)
       VALUES ($1, $2, 'PF-D69-ONE', 'CHALLENGE', 'USD', '100000', '100000', '100000', '0', '0',
          '0', 'ACTIVE', '{"dailyLossPercent":"5"}'::jsonb, 1, $3, $3, $3, 0)`,
      [accountId, userId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO daily_risk_states
         (id, trading_account_id, broker_trading_day, reference_balance, reference_equity,
          daily_reference, daily_floor, reference_source, captured_at, rule_snapshot_version)
       VALUES ($1, $2, '2026-09-07', '100000', '100000', '100000', '95000',
               'STARTING_BALANCE', $3, 1)`,
      [randomUUID(), accountId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO drawdown_states
         (trading_account_id, drawdown_type, highest_balance, reference_balance,
          current_floor, rule_percent, updated_at, version)
       VALUES ($1, 'TRAILING_BALANCE', '100000', NULL, '90000', '10', $2, 0)`,
      [accountId, NOW],
    );
    await seedWeeklyTradingFixture(testDatabase, accountId, NOW);
  });

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  async function acceptedMarketOrder(ageMilliseconds: number, key = randomUUID()) {
    const id = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO orders
         (id, trading_account_id, client_command_id, order_type, side, symbol, requested_volume,
          requested_price, status, created_at, version)
       VALUES ($1, $2, $3, 'MARKET', 'BUY', 'NAS100', '1', NULL, 'ACCEPTED', $4, 0)`,
      [id, accountId, key, new Date(NOW.getTime() - ageMilliseconds)],
    );
    return id;
  }

  async function row(orderId: string) {
    return (
      await testDatabase.client.query<{
        status: string;
        rejected_at: Date | null;
        rejection_code: string | null;
        version: string;
      }>("SELECT status, rejected_at, rejection_code, version::text FROM orders WHERE id=$1", [
        orderId,
      ])
    ).rows[0]!;
  }

  function persistence() {
    return new PostgresStaleAcceptedOrderRejection(testDatabase.client);
  }

  function request(orderId: string, rejectedAt = NOW) {
    return {
      orderId,
      accountId,
      rejectedAt,
      staleBefore: new Date(rejectedAt.getTime() - 30_000),
      rejectionCode: "ORDER_STALE_AFTER_ENGINE_RESTART",
    };
  }

  it.each([
    ["29.999 s", 29_999, "NOT_STALE", "ACCEPTED"],
    ["30.000 s", 30_000, "NOT_STALE", "ACCEPTED"],
    ["30.001 s", 30_001, "REJECTED", "REJECTED"],
  ])(
    "rejects at the database only past the strict 30 s boundary: %s",
    async (_n, age, outcome, status) => {
      const orderId = await acceptedMarketOrder(age);
      await expect(persistence().rejectStaleAcceptedMarketOrder(request(orderId))).resolves.toEqual(
        {
          outcome,
        },
      );
      expect((await row(orderId)).status).toBe(status);
    },
  );

  it("writes status, time, trader-visible code and bumps the version", async () => {
    const orderId = await acceptedMarketOrder(120_000);
    await persistence().rejectStaleAcceptedMarketOrder(request(orderId));
    const after = await row(orderId);
    expect(after).toMatchObject({
      status: "REJECTED",
      rejection_code: "ORDER_STALE_AFTER_ENGINE_RESTART",
      version: "1",
    });
    expect(after.rejected_at?.toISOString()).toBe(NOW.toISOString());
  });

  it("is idempotent and concurrency-safe (one rejection, then NOT_ACCEPTED/REJECTED)", async () => {
    const orderId = await acceptedMarketOrder(120_000);
    const results = await Promise.all([
      persistence().rejectStaleAcceptedMarketOrder(request(orderId)),
      persistence().rejectStaleAcceptedMarketOrder(request(orderId)),
      persistence().rejectStaleAcceptedMarketOrder(request(orderId)),
    ]);
    expect(results.filter((result) => result.outcome === "REJECTED")).toHaveLength(1);
    expect(results.filter((result) => result.outcome === "NOT_ACCEPTED")).toEqual(
      Array(2).fill({ outcome: "NOT_ACCEPTED", status: "REJECTED" }),
    );
    expect((await row(orderId)).version).toBe("1");
  });

  it("never overwrites an order that was filled meanwhile, or a missing one", async () => {
    const orderId = await acceptedMarketOrder(120_000);
    await testDatabase.client.query(
      "UPDATE orders SET status='FILLED', filled_at=$2, version=version+1 WHERE id=$1",
      [orderId, NOW],
    );
    await expect(persistence().rejectStaleAcceptedMarketOrder(request(orderId))).resolves.toEqual({
      outcome: "NOT_ACCEPTED",
      status: "FILLED",
    });
    await expect(
      persistence().rejectStaleAcceptedMarketOrder(request(randomUUID())),
    ).resolves.toEqual({ outcome: "NOT_ACCEPTED", status: null });
  });

  it("refuses an account that is not ACTIVE and leaves the order for the breach flow", async () => {
    const orderId = await acceptedMarketOrder(120_000);
    await testDatabase.client.query("UPDATE trading_accounts SET status='LOCKED' WHERE id=$1", [
      accountId,
    ]);
    await expect(persistence().rejectStaleAcceptedMarketOrder(request(orderId))).resolves.toEqual({
      outcome: "ACCOUNT_NOT_ACTIVE",
    });
    expect((await row(orderId)).status).toBe("ACCEPTED");
  });

  it("hands the last terminalised working order of an active challenge attempt to completion", async () => {
    const attempt = await testDatabase.client.query<{ id: string }>(
      "UPDATE challenge_phase_attempts SET status='ACTIVE' WHERE trading_account_id=$1 RETURNING id",
      [accountId],
    );
    expect(attempt.rows).toHaveLength(1);
    const first = await acceptedMarketOrder(120_000);
    const second = await acceptedMarketOrder(120_000);
    await persistence().rejectStaleAcceptedMarketOrder(request(first));
    const events = () =>
      testDatabase.client.query<{ payload: { terminalStatus: string; orderId: string } }>(
        "SELECT payload FROM outbox_messages WHERE event_type='ChallengeOrderTerminalized'",
        [],
      );
    // One working order is still outstanding: no hand-off yet.
    expect((await events()).rows).toHaveLength(0);
    await persistence().rejectStaleAcceptedMarketOrder(request(second));
    const emitted = (await events()).rows;
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.payload).toMatchObject({ terminalStatus: "REJECTED", orderId: second });
  });

  it("hydrates the durable accepted time of an ACCEPTED market order", async () => {
    const orderId = await acceptedMarketOrder(45_000);
    const snapshot = await new PostgresEngineHydrationRepository(testDatabase.client).load();
    const order = snapshot.accounts
      .find((account) => account.id === accountId)
      ?.acceptedOrders.find((candidate) => candidate.id === orderId);
    expect(order?.acceptedAt?.toISOString()).toBe(new Date(NOW.getTime() - 45_000).toISOString());
  });

  it("recovers a restart end to end: stale rejected once, fresh executed, second restart is quiet", async () => {
    const stale = await acceptedMarketOrder(61_000);
    const fresh = await acceptedMarketOrder(5_000);
    const executed: string[] = [];
    const makeRuntime = () => {
      const runtime = new EngineRuntime(
        `d69-${randomUUID()}`,
        new PostgresEngineHydrationRepository(testDatabase.client),
        new PostgresSingleEngineOwnership(testDatabase.client),
        readyMarketData(),
        { now: () => new Date(NOW) },
      );
      const staleOrders = new StaleAcceptedOrderRejectionService({
        runtime,
        persistence: persistence(),
        clock: { now: () => new Date(NOW) },
      });
      const executionService = {
        execute: vi.fn(({ orderId }: { orderId: string }) => {
          executed.push(orderId);
          // The real fill is covered by the execution tests; remove it like a fill would.
          runtime.hotState?.removeAcceptedOrder(orderId);
          return Promise.resolve();
        }),
      };
      new ExecutionRecoveryService({ runtime, executionService, staleOrders }).start();
      return runtime;
    };

    const first = makeRuntime();
    await first.start();
    await first.stop();
    expect(executed).toEqual([fresh]);
    expect(await row(stale)).toMatchObject({
      status: "REJECTED",
      rejection_code: "ORDER_STALE_AFTER_ENGINE_RESTART",
    });
    expect((await row(fresh)).status).toBe("ACCEPTED"); // the stubbed executor did not persist

    // Next restart: the rejected order is not hydrated at all and cannot be rejected again.
    executed.length = 0;
    const second = makeRuntime();
    await second.start();
    await second.stop();
    expect(executed).toEqual([fresh]);
    expect((await row(stale)).version).toBe("1");
  });
});
