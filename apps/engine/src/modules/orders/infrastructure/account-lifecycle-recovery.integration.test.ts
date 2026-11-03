import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  lockAccountLifecycle,
  readDatabaseRiskNow,
  terminateAccountLifecycle,
  withTransaction,
  type InstrumentSessionSchedule,
} from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  seedVerifiedCalendarFixture,
  seedWeeklyTradingFixture,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { createLaunchSymbolRegistry, MockMarketDataProvider } from "@propfirm/providers";
import { afterEach, afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DrizzleChallengeSettledExecutionMetrics } from "../../challenge-rules/infrastructure/drizzle-settled-execution-metrics.js";
import { EngineMarketData } from "../../market-data/application/engine-market-data.js";
import { QuoteStore } from "../../market-data/domain/quote-store.js";
import type { LiveRiskService } from "../../risk/application/live-risk-service.js";
import { UtcEvaluationCalendar } from "../../risk/infrastructure/configured-broker-calendar.js";
import { EngineRuntime } from "../../runtime/application/index.js";
import {
  PostgresEngineHydrationRepository,
  PostgresSingleEngineOwnership,
} from "../../runtime/infrastructure/index.js";
import {
  AccountLifecycleRecoveryService,
  type LifecycleRecoveryEvent,
} from "../application/account-lifecycle-recovery-service.js";
import {
  PositionCloseService,
  type ClosePositionCommand,
} from "../application/position-close-service.js";
import { PostgresAccountLifecycleRecoveryPersistence } from "./postgres-account-lifecycle-recovery-persistence.js";
import { PostgresExecutionPersistence } from "./postgres-execution-persistence.js";
import { PostgresOrderPersistence } from "./postgres-order-persistence.js";
import {
  PostgresPositionClosePersistence,
  type PositionCloseResult,
} from "./postgres-position-close-persistence.js";

/**
 * PV-ROLLING-MODEL-002 Phase 4 (U3): the recovery service with the real persistence, the real
 * close persistence, the real runtime lane and real PostgreSQL. Cases ALR-* of P4D section 6.1.
 * Time is the database risk clock; the Engine clock and the quote clock are moved with it.
 */

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const T0 = new Date("2026-10-20T10:00:00.000Z");
const SECOND = 1_000;
const HOUR = 3_600_000;

type Row = Record<string, unknown>;
const AMPLE = [
  "MARKET_CLOSED",
  "MARKET_SUSPENDED",
  "MARKET_SCHEDULE_UNAVAILABLE",
  "MARKET_SCHEDULE_STALE",
];

let db: IsolatedTestDatabase;
let account: string;
let lifecycleId: string;
const time = { at: T0 };
let provider: MockMarketDataProvider;
let runtime: EngineRuntime | undefined;
let marketData: EngineMarketData;
let closeService: PositionCloseService;
let closePersistence: PostgresPositionClosePersistence;
const q = (text: string, params: readonly unknown[] = []) => db.client.query<Row>(text, params);
const recoveryPersistence = () => new PostgresAccountLifecycleRecoveryPersistence(db.client);

async function setTime(at: Date): Promise<void> {
  time.at = at;
  await setDatabaseRiskClock(db, at);
}
const advance = (milliseconds: number) => setTime(new Date(time.at.getTime() + milliseconds));

async function tick(bid = "1.1010", ask = "1.1012", providerAt = time.at): Promise<void> {
  await provider.emitTick({
    symbol: "EURUSD",
    rawSymbol: "EURUSD",
    bid,
    ask,
    providerTimestamp: providerAt.toISOString(),
    receivedTimestamp: time.at.toISOString(),
    marketState: "OPEN",
  });
}

async function schedule(
  overrides: Partial<InstrumentSessionSchedule> = {},
  verifiedAt = new Date(T0.getTime() - HOUR),
): Promise<void> {
  const document: InstrumentSessionSchedule = {
    symbol: "EURUSD",
    timeZone: "UTC",
    authority: "ISOLATED TEST",
    reference: "lifecycle recovery fixture",
    approvedBy: "TEST",
    verifiedAt: verifiedAt.toISOString(),
    validFrom: "2026-10-19T00:00:00Z",
    validUntil: "2026-10-26T00:00:00Z",
    suspended: false,
    sessions: [
      { opensAt: "2026-10-19T00:00:00Z", closesAt: "2026-10-23T20:00:00Z", fridayClose: true },
    ],
    ...overrides,
  };
  await q(
    "INSERT INTO instrument_session_schedules(id,symbol,document,verified_at) VALUES($1,'EURUSD',$2::jsonb,$3)",
    [randomUUID(), JSON.stringify(document), document.verifiedAt],
  );
}

async function placeOrder(
  type: "MARKET" | "LIMIT",
  side: "BUY" | "SELL" = "BUY",
  price: string | null = null,
): Promise<string> {
  const created = await new PostgresOrderPersistence(db.client).createOrReplay({
    id: randomUUID(),
    command: {
      accountId: account,
      clientCommandId: randomUUID(),
      orderType: type,
      side,
      symbol: "EURUSD",
      requestedVolume: "1",
      requestedPrice: type === "MARKET" ? null : (price ?? "1.0"),
      stopLoss: null,
      takeProfit: null,
    },
    expectedAccountVersion: 0n,
    status: type === "MARKET" ? "ACCEPTED" : "PENDING",
    createdAt: T0,
  });
  return created.order.id;
}

async function openPosition(side: "BUY" | "SELL"): Promise<string> {
  const orderId = await placeOrder("MARKET", side);
  const positionId = randomUUID();
  await new PostgresExecutionPersistence(db.client).persistOpeningExecution({
    accountId: account,
    orderId,
    expectedOrderStatus: "ACCEPTED",
    executionId: randomUUID(),
    positionId,
    rawProviderBid: "1.1",
    rawProviderAsk: "1.1002",
    effectiveBid: "1.1",
    effectiveAsk: "1.1002",
    spreadMarkupPoints: "0",
    slippageCategory: "MARKET",
    slippagePoints: "0",
    baseExecutionPrice: side === "BUY" ? "1.1002" : "1.1",
    executionPrice: side === "BUY" ? "1.1002" : "1.1",
    commission: "0",
    swap: "0",
    provider: "mock-provider",
    providerTimestamp: T0,
    executedAt: T0,
    requiredMargin: "100",
    policy: { maxOpenPositions: null, hedgingRestricted: false },
  });
  return positionId;
}

/** Working orders of every kind the cancellation must remove. Returns their ids. */
async function seedWorkingOrders(): Promise<{
  pending: string;
  accepted: string;
  triggered: string;
}> {
  const pending = await placeOrder("LIMIT", "BUY", "1.0");
  const accepted = await placeOrder("MARKET", "BUY");
  const triggered = await placeOrder("LIMIT", "BUY", "1.0");
  await new PostgresOrderPersistence(db.client).triggerPending({
    accountId: account,
    orderId: triggered,
    expectedVersion: 0n,
    expectedAccountVersion: 0n,
    triggeredAt: T0,
  });
  return { pending, accepted, triggered };
}

async function openLifecycle(): Promise<void> {
  lifecycleId = randomUUID();
  const journey = await q(
    `SELECT p.challenge_id FROM challenge_phases p
       JOIN challenge_phase_attempts a ON a.challenge_phase_id = p.id
      WHERE a.trading_account_id = $1`,
    [account],
  );
  await q(
    `INSERT INTO account_lifecycles (id, scope, challenge_id, state, version)
     VALUES ($1, 'EVALUATION', $2, 'PENDING_ACTIVATION', 0)`,
    [lifecycleId, journey.rows[0]?.["challenge_id"]],
  );
  await q(
    "INSERT INTO account_lifecycle_accounts (trading_account_id, lifecycle_id, ordinal) VALUES ($1, $2, 1)",
    [account, lifecycleId],
  );
  await q(
    `UPDATE account_lifecycles
        SET state = 'OPEN', activated_at = $2::timestamptz,
            inactivity_deadline_at = $2::timestamptz + interval '240 hours', version = version + 1
      WHERE id = $1`,
    [lifecycleId, new Date(T0.getTime() - 48 * HOUR)],
  );
}

async function newIntent(cause = "SUBSCRIPTION_EXPIRY", requiredMinutesAgo = 1): Promise<string> {
  const id = randomUUID();
  await q(
    `INSERT INTO account_liquidation_intents
       (id, lifecycle_id, trading_account_id, cause, source_generation_key, required_at, available_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      id,
      lifecycleId,
      account,
      cause,
      `gen-${randomUUID()}`,
      new Date(time.at.getTime() - requiredMinutesAgo * 60_000),
      time.at,
    ],
  );
  return id;
}

interface Engine {
  readonly events: LifecycleRecoveryEvent[];
  service(
    ownerId?: string,
    positions?: Pick<PositionCloseService, "close">,
    persistence?: PostgresAccountLifecycleRecoveryPersistence,
  ): AccountLifecycleRecoveryService;
}

/** Hydrates the account into a real runtime with real market data and the real close service. */
async function startEngine(
  closeOverride?: (
    persistence: PostgresPositionClosePersistence,
  ) => PostgresPositionClosePersistence,
): Promise<Engine> {
  await q(
    `INSERT INTO daily_risk_states (id, trading_account_id, broker_trading_day, reference_balance, reference_equity, daily_reference, daily_floor, reference_source, captured_at, rule_snapshot_version)
     SELECT gen_random_uuid(), id, '2026-10-20', '100000', '100000', '100000', '95000', 'STARTING_BALANCE', $1, rule_snapshot_version FROM trading_accounts`,
    [T0],
  );
  await q(
    `INSERT INTO drawdown_states (trading_account_id, drawdown_type, highest_balance, reference_balance, current_floor, rule_percent, updated_at, version)
     SELECT id, 'TRAILING_BALANCE', '100000', NULL, '90000', '10', $1, 0 FROM trading_accounts`,
    [T0],
  );
  provider = new MockMarketDataProvider();
  const clock = { now: () => time.at };
  marketData = new EngineMarketData({
    provider,
    clock,
    registry: createLaunchSymbolRegistry(),
    configuredCanonicalSymbols: ["EURUSD"],
    quoteStore: new QuoteStore({
      canonicalSymbols: ["EURUSD"],
      staleAfterMillisecondsBySymbol: { EURUSD: 30000 },
      futureToleranceMilliseconds: 5000,
      maximumSpreadBasisPoints: "100",
      maximumJumpBasisPoints: "1000",
    }),
    initialRetryMilliseconds: 1000,
    maximumRetryMilliseconds: 8000,
  });
  runtime = new EngineRuntime(
    randomUUID(),
    new PostgresEngineHydrationRepository(db.client),
    new PostgresSingleEngineOwnership(db.client),
    marketData,
    clock,
  );
  const base = new PostgresPositionClosePersistence(
    db.client,
    new DrizzleChallengeSettledExecutionMetrics(db.client, new UtcEvaluationCalendar()),
  );
  closePersistence = closeOverride ? closeOverride(base) : base;
  closeService = new PositionCloseService(
    runtime,
    marketData,
    {
      ensureDailyRiskForSettlement: () => Promise.resolve(),
      evaluateSettledAccount: () => Promise.resolve(),
    } as unknown as LiveRiskService,
    closePersistence,
    { spreadMarkupPoints: "0", adverseSlippagePoints: "0", commission: "0" },
    clock,
  );
  await runtime.start();
  expect(runtime.terminalRecoveryAvailable).toBe(true);
  await tick();
  const events: LifecycleRecoveryEvent[] = [];
  const active = runtime;
  return {
    events,
    service: (
      ownerId = "engine-alr",
      positions = closeService,
      persistence = recoveryPersistence(),
    ) =>
      new AccountLifecycleRecoveryService(
        {
          runtime: active,
          persistence,
          positions,
          clock,
          ownerId,
          onEvent: (event) => events.push(event),
        },
        { intervalMilliseconds: 250, leaseSeconds: 30, waitingRetrySeconds: 30 },
      ),
  };
}

const intentRow = async (id: string): Promise<Row> =>
  (
    await q(
      "SELECT state, last_error_code, attempts, lease_token::text AS lease_token, available_at FROM account_liquidation_intents WHERE id = $1",
      [id],
    )
  ).rows[0]!;
const executions = async (): Promise<Row[]> =>
  (
    await q(
      `SELECT close_reason, provider_reference, side, volume::text AS volume, execution_price::text AS execution_price,
              net_realized_pnl::text AS net_realized_pnl
         FROM trade_executions WHERE close_reason IS NOT NULL ORDER BY executed_at, id`,
    )
  ).rows;
const attempts = async (intent: string): Promise<Row[]> =>
  (
    await q(
      `SELECT position_id, position_version::text AS position_version, requested_volume::text AS requested_volume,
              close_command_id, outcome, error_code FROM account_liquidation_attempts
        WHERE intent_id = $1 ORDER BY position_id, position_version`,
      [intent],
    )
  ).rows;
const openPositions = async (): Promise<number> =>
  Number(
    (await q("SELECT count(*)::int AS n FROM positions WHERE status IN ('OPEN','CLOSING')"))
      .rows[0]!["n"],
  );

beforeAll(async () => {
  db = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
}, 60_000);

afterAll(async () => {
  if (db) {
    await db.close();
    await db.destroy();
  }
});

beforeEach(async () => {
  await resetDatabaseTables(db);
  await q("TRUNCATE instrument_session_schedules CASCADE");
  await setTime(T0);
  await seedVerifiedCalendarFixture(db, T0);
  const user = randomUUID();
  account = randomUUID();
  await q(
    "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,998101,$2,$2,'ACTIVE',$3,$3)",
    [user, `${user}@alr.test`, T0],
  );
  await q(
    `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at) VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',100000,100000,100000,0,0,0,'ACTIVE','{"dailyLossPercent":"5","dailyReferenceMode":"EOD_MAX_BALANCE_EQUITY"}',1,$3,$3,$3)`,
    [account, user, T0],
  );
  await seedWeeklyTradingFixture(db, account, T0, ["EURUSD"]);
  await schedule();
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (runtime) await runtime.stop();
  runtime = undefined;
});

describe("account lifecycle recovery, service plus real persistence plus real close", () => {
  it("ALR-INERT empty tables: five ticks issue only the scan and change nothing", async () => {
    await openPosition("BUY");
    const engine = await startEngine();
    const before = runtime!.hotState!.getAccount(account);
    const query = vi.fn(db.client.query.bind(db.client));
    const counted = new PostgresAccountLifecycleRecoveryPersistence({
      ...db.client,
      query: query as typeof db.client.query,
    });
    const service = engine.service("engine-alr", closeService, counted);
    for (let index = 0; index < 5; index += 1) await service.recover();
    expect(query).toHaveBeenCalledTimes(5);
    for (const call of query.mock.calls)
      expect(String(call[0])).toContain("FROM account_liquidation_intents");
    for (const table of [
      "account_lifecycles",
      "account_lifecycle_accounts",
      "account_lifecycle_holds",
      "account_liquidation_intents",
      "account_liquidation_attempts",
    ]) {
      expect((await q(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]!["n"]).toBe(0);
    }
    expect(runtime!.hotState!.getAccount(account)).toBe(before);
    expect(await openPositions()).toBe(1);
    expect(engine.events).toEqual([]);
  });

  it("ALR-EXP / ALR-NOREDIS one pass cancels every order, closes both positions at the bid and ask side and reconciles from PostgreSQL alone", async () => {
    const working = await seedWorkingOrders();
    await openPosition("BUY");
    await openPosition("SELL");
    await openLifecycle();
    const intent = await newIntent("SUBSCRIPTION_EXPIRY");
    const engine = await startEngine();
    const result = await engine.service().recover();
    expect(result).toMatchObject({ scanned: 1, claimed: 1, reconciled: 1, retryable: 0 });

    expect(await intentRow(intent)).toMatchObject({ state: "RECONCILED", lease_token: null });
    const statuses = new Map(
      (await q("SELECT id, status FROM orders")).rows.map((row) => [
        String(row["id"]),
        String(row["status"]),
      ]),
    );
    for (const id of Object.values(working)) expect(statuses.get(id)).toBe("CANCELLED");
    expect(await openPositions()).toBe(0);

    const done = await executions();
    expect(done).toHaveLength(2);
    expect(done.every((row) => row["close_reason"] === "SUBSCRIPTION_EXPIRY")).toBe(true);
    const bySide = new Map(done.map((row) => [row["side"], row]));
    expect(bySide.get("SELL")!["execution_price"]).toBe("1.10100000");
    expect(bySide.get("BUY")!["execution_price"]).toBe("1.10120000");
    const stored = await attempts(intent);
    expect(stored.map((row) => row["outcome"])).toEqual(["SETTLED", "SETTLED"]);
    expect(new Set(done.map((row) => row["provider_reference"]))).toEqual(
      new Set(stored.map((row) => row["close_command_id"])),
    );
    const pnl = done.reduce((sum, row) => sum + Number(row["net_realized_pnl"]), 0);
    const balance = Number(
      (await q("SELECT balance::text AS b FROM trading_accounts WHERE id=$1", [account])).rows[0]![
        "b"
      ],
    );
    expect(balance).toBeCloseTo(100000 + pnl, 6);
    expect(runtime!.hotState!.getAccount(account)!.positions).toHaveLength(0);
    expect(runtime!.hotState!.getAccount(account)!.pendingOrders).toHaveLength(0);
    expect(engine.events).toContainEqual(
      expect.objectContaining({ kind: "RECONCILED", intentId: intent }),
    );

    // V32: the outbox row exists, is unpublished and irrelevant to completion; nothing queues.
    const outbox = await q(
      "SELECT count(*)::int AS n FROM outbox_messages WHERE event_type = 'AccountLiquidationReconciled'",
    );
    expect(outbox.rows[0]!["n"]).toBe(1);
    for (const file of [
      "../application/account-lifecycle-recovery-service.ts",
      "./postgres-account-lifecycle-recovery-persistence.ts",
    ]) {
      expect(readFileSync(new URL(file, import.meta.url), "utf8")).not.toMatch(
        /redis|bullmq|queue/i,
      );
    }
  });

  describe("ALR-CLOSED a market that is not executable keeps the duty and never invents a fill", () => {
    const variants: [string, () => Promise<void>][] = [
      [
        "closed session",
        () =>
          schedule({
            sessions: [
              {
                opensAt: "2026-10-19T00:00:00Z",
                closesAt: "2026-10-20T09:00:00Z",
                fridayClose: false,
              },
            ],
          }),
      ],
      ["suspended", () => schedule({ suspended: true })],
      [
        "unknown schedule",
        () => q("TRUNCATE instrument_session_schedules CASCADE").then(() => undefined),
      ],
      ["stale schedule", () => schedule({ validUntil: "2026-10-20T08:00:00Z" })],
    ];
    it.each(variants)("%s", async (_name, arrange) => {
      const working = await seedWorkingOrders();
      await openPosition("BUY");
      await openLifecycle();
      const intent = await newIntent();
      await q("TRUNCATE instrument_session_schedules CASCADE");
      await arrange();
      const engine = await startEngine();
      const expected = await recoveryPersistence().readSession("EURUSD");
      expect(expected.executable).toBe(false);
      expect(AMPLE).toContain(expected.code);

      const first = await engine.service().recover();
      expect(first).toMatchObject({ claimed: 1, waiting: 1, reconciled: 0 });
      expect(await intentRow(intent)).toMatchObject({
        state: "WAITING_EXECUTABLE_MARKET",
        last_error_code: expected.code,
        lease_token: null,
      });
      const statuses = new Map(
        (await q("SELECT id, status FROM orders")).rows.map((row) => [
          String(row["id"]),
          String(row["status"]),
        ]),
      );
      for (const id of Object.values(working)) expect(statuses.get(id)).toBe("CANCELLED");
      expect(await openPositions()).toBe(1);
      expect(await executions()).toEqual([]);

      // Not due again until the poll interval passes; a tick before that does nothing.
      expect(await engine.service().recover()).toMatchObject({ claimed: 0 });

      // A verified executable session and a fresh quote: the next claim settles.
      await advance(40 * SECOND);
      await q("TRUNCATE instrument_session_schedules CASCADE");
      await schedule({}, new Date(time.at.getTime() - 60 * SECOND));
      await tick();
      expect(await engine.service().recover()).toMatchObject({ claimed: 1, reconciled: 1 });
      expect(await intentRow(intent)).toMatchObject({ state: "RECONCILED" });
      expect(await executions()).toHaveLength(1);
    });
  });

  it("ALR-CLOSED a missing quote with a valid schedule waits as QUOTE_UNAVAILABLE", async () => {
    await openPosition("BUY");
    await openLifecycle();
    const intent = await newIntent();
    const engine = await startEngine();
    // The quote ages past the 30 second window; nothing newer arrives.
    await advance(60 * SECOND);
    expect(await engine.service().recover()).toMatchObject({ claimed: 1, waiting: 1 });
    expect(await intentRow(intent)).toMatchObject({
      state: "WAITING_EXECUTABLE_MARKET",
      last_error_code: "QUOTE_UNAVAILABLE",
    });
    expect(await executions()).toEqual([]);
    expect(await openPositions()).toBe(1);
    await advance(40 * SECOND);
    await tick();
    expect(await engine.service().recover()).toMatchObject({ reconciled: 1 });
    expect(await executions()).toHaveLength(1);
  });

  it("ALR-STALE a quote older than the executable window is never used", async () => {
    await openPosition("SELL");
    await openLifecycle();
    const intent = await newIntent();
    const engine = await startEngine();
    await advance(5 * 60 * SECOND);
    await tick("1.2000", "1.2002", new Date(time.at.getTime() - 5 * 60 * SECOND));
    await engine.service().recover();
    expect(await intentRow(intent)).toMatchObject({ last_error_code: "QUOTE_UNAVAILABLE" });
    expect(await executions()).toEqual([]);
  });

  describe("ALR-RESTART a crash after the close committed neither fills nor debits twice", () => {
    it("the response is lost after COMMIT", async () => {
      class LostResponse extends PostgresPositionClosePersistence {
        lost = false;
        override async close(input: Parameters<PostgresPositionClosePersistence["close"]>[0]) {
          const result = await super.close(input);
          if (!this.lost) {
            this.lost = true;
            throw new Error("synthetic response loss after real COMMIT");
          }
          return result;
        }
      }
      await openPosition("BUY");
      await openLifecycle();
      const intent = await newIntent();
      const engine = await startEngine(
        () =>
          new LostResponse(
            db.client,
            new DrizzleChallengeSettledExecutionMetrics(db.client, new UtcEvaluationCalendar()),
          ),
      );
      await engine.service("engine-one").recover();
      expect(await executions()).toHaveLength(1);
      expect(await intentRow(intent)).toMatchObject({ state: "RETRY_REQUIRED" });
      expect((await attempts(intent))[0]).toMatchObject({ outcome: "PENDING" });

      // A new process: its service starts cold after the retry delay and the quote is fresh.
      await advance(10 * SECOND);
      await tick();
      expect(await engine.service("engine-two").recover()).toMatchObject({ reconciled: 1 });
      expect(await executions()).toHaveLength(1);
      expect((await attempts(intent))[0]).toMatchObject({ outcome: "SETTLED" });
      const debits = await q("SELECT balance::text AS b FROM trading_accounts WHERE id=$1", [
        account,
      ]);
      const pnl = Number((await executions())[0]!["net_realized_pnl"]);
      expect(Number(debits.rows[0]!["b"])).toBeCloseTo(100000 + pnl, 6);
    });

    it("the process stops after the close committed and before the attempt link", async () => {
      await openPosition("SELL");
      await openLifecycle();
      const intent = await newIntent();
      const engine = await startEngine();
      const crashing = recoveryPersistence();
      vi.spyOn(crashing, "linkAttempt").mockRejectedValueOnce(new Error("process crashed"));
      await engine.service("engine-one", closeService, crashing).recover();
      expect(await executions()).toHaveLength(1);
      expect((await attempts(intent))[0]).toMatchObject({ outcome: "PENDING" });
      await advance(10 * SECOND);
      await tick();
      expect(await engine.service("engine-two").recover()).toMatchObject({ reconciled: 1 });
      expect(await executions()).toHaveLength(1);
      expect((await attempts(intent))[0]).toMatchObject({ outcome: "SETTLED" });
    });
  });

  it("ALR-LOSTCLAIM a former owner whose lease expired cannot settle; the new owner finishes with the same identities", async () => {
    await openPosition("BUY");
    await openLifecycle();
    const intent = await newIntent();
    const engine = await startEngine();
    const stolen = { done: false };
    const racing: Pick<PositionCloseService, "close"> = {
      close: async (command: ClosePositionCommand): Promise<PositionCloseResult> => {
        if (!stolen.done) {
          stolen.done = true;
          await advance(31 * SECOND);
          const claim = await recoveryPersistence().claim(intent, "engine-two", 30);
          expect(claim.kind).toBe("CLAIMED");
        }
        return closeService.close(command);
      },
    };
    const planned = await (async () => {
      await engine.service("engine-one", racing).recover();
      return attempts(intent);
    })();
    expect(await executions()).toEqual([]);
    expect(planned[0]).toMatchObject({ outcome: "PENDING" });
    expect(await intentRow(intent)).toMatchObject({ state: "CLOSING" });
    await advance(31 * SECOND);
    await tick();
    expect(await engine.service("engine-two").recover()).toMatchObject({ reconciled: 1 });
    const finished = await attempts(intent);
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({
      close_command_id: planned[0]!["close_command_id"],
      outcome: "SETTLED",
    });
    expect(await executions()).toHaveLength(1);
  });

  it("ALR-RENEWAL a renewal during CLOSING does not cancel the duty and entry stays refused until RECONCILED", async () => {
    await openPosition("BUY");
    await openLifecycle();
    const intent = await newIntent();
    await q("TRUNCATE instrument_session_schedules CASCADE");
    await schedule({ suspended: true });
    const engine = await startEngine();
    await engine.service().recover();
    expect(await intentRow(intent)).toMatchObject({ state: "WAITING_EXECUTABLE_MARKET" });
    const lifecycleBefore = (
      await q("SELECT version::text AS v, state FROM account_lifecycles WHERE id=$1", [lifecycleId])
    ).rows[0];
    // Coverage is extended by one more weekly period.
    await q("UPDATE weekly_subscriptions SET paid_through = paid_through + interval '7 days'");
    await expect(
      new PostgresOrderPersistence(db.client).createOrReplay({
        id: randomUUID(),
        command: {
          accountId: account,
          clientCommandId: "renewed-entry",
          orderType: "MARKET",
          side: "BUY",
          symbol: "EURUSD",
          requestedVolume: "1",
          requestedPrice: null,
          stopLoss: null,
          takeProfit: null,
        },
        expectedAccountVersion: 0n,
        status: "ACCEPTED",
        createdAt: time.at,
      }),
    ).rejects.toMatchObject({ code: "ACCOUNT_NOT_ACTIVE" });
    await advance(40 * SECOND);
    await q("TRUNCATE instrument_session_schedules CASCADE");
    await schedule({}, new Date(time.at.getTime() - 60 * SECOND));
    await tick();
    expect(await engine.service().recover()).toMatchObject({ reconciled: 1 });
    expect(await openPositions()).toBe(0);
    expect(
      (
        await q("SELECT version::text AS v, state FROM account_lifecycles WHERE id=$1", [
          lifecycleId,
        ])
      ).rows[0],
    ).toEqual(lifecycleBefore);
    expect(
      (await q("SELECT count(*)::int AS n FROM account_lifecycle_holds WHERE status='RELEASED'"))
        .rows[0]!["n"],
    ).toBe(0);
  });

  it("ALR-PARTIAL a partial settlement is recorded and the remainder is closed under a new identity", async () => {
    const position = await openPosition("BUY");
    await openLifecycle();
    const intent = await newIntent();
    const engine = await startEngine();
    const partial = { done: false };
    const wrapper: Pick<PositionCloseService, "close"> = {
      close: async (command: ClosePositionCommand): Promise<PositionCloseResult> => {
        if (!partial.done) {
          partial.done = true;
          const execution = randomUUID();
          await q(
            `INSERT INTO trade_executions(id,trading_account_id,position_id,execution_type,close_reason,symbol,side,volume,execution_price,provider_reference,executed_at,created_at)
             VALUES ($1,$2,$3,'PARTIAL_CLOSE',$4,'EURUSD','SELL',0.4,1.101,$5,$6,$6)`,
            [execution, account, position, command.reason, command.clientCommandId, time.at],
          );
          await q("UPDATE positions SET open_volume = 0.6, version = version + 1 WHERE id = $1", [
            position,
          ]);
          return {
            executionId: execution,
            positionId: position,
            closedVolume: "0.40000000",
            remainingVolume: "0.60000000",
            positionVersion: 1n,
            balance: "100000.00000000",
            realizedPnl: "0",
            netRealizedPnl: "0",
            openingRequiredMargin: "100",
            dailyRiskState: null,
            replayed: false,
          };
        }
        return closeService.close(command);
      },
    };
    expect(await engine.service("engine-alr", wrapper).recover()).toMatchObject({ reconciled: 1 });
    const stored = await attempts(intent);
    expect(
      stored.map((row) => [row["position_version"], row["requested_volume"], row["outcome"]]),
    ).toEqual([
      ["0", "1.00000000", "PARTIALLY_SETTLED"],
      ["1", "0.60000000", "SETTLED"],
    ]);
    expect(new Set(stored.map((row) => row["close_command_id"])).size).toBe(2);
    const proof = await q(
      "SELECT jsonb_array_length(completion_proof->'attempts') AS n FROM account_liquidation_intents WHERE id=$1",
      [intent],
    );
    expect(proof.rows[0]!["n"]).toBe(2);
  });

  describe("ALR-RACE / ALR-FRIDAY / ALR-NEWS another closer wins the same position version", () => {
    it.each(["MANUAL", "STOP_LOSS", "TAKE_PROFIT"] as const)(
      "a %s close that commits first leaves one execution, a superseded attempt and a reconciled duty",
      async (reason) => {
        const position = await openPosition("BUY");
        await openLifecycle();
        const intent = await newIntent();
        const engine = await startEngine();
        const raced = { done: false };
        const wrapper: Pick<PositionCloseService, "close"> = {
          close: async (command: ClosePositionCommand): Promise<PositionCloseResult> => {
            if (!raced.done) {
              raced.done = true;
              await closePersistence.close({
                accountId: account,
                positionId: position,
                clientCommandId: `race-${reason}`,
                executionId: randomUUID(),
                volume: "1.00000000",
                grossRealizedPnl: "0",
                expectedPositionVersion: 0n,
                expectedOpenVolume: "1.00000000",
                rawProviderBid: "1.1010",
                rawProviderAsk: "1.1012",
                effectiveBid: "1.1010",
                effectiveAsk: "1.1012",
                spreadMarkupPoints: "0",
                slippagePoints: "0",
                baseExecutionPrice: "1.1010",
                executionPrice: "1.1010",
                closingCommission: "0",
                provider: "mock-provider",
                providerTimestamp: time.at,
                executedAt: time.at,
                reason,
              });
            }
            return closeService.close(command);
          },
        };
        expect(await engine.service("engine-alr", wrapper).recover()).toMatchObject({
          reconciled: 1,
        });
        const all = (
          await q("SELECT close_reason FROM trade_executions WHERE close_reason IS NOT NULL")
        ).rows;
        expect(all.map((row) => row["close_reason"])).toEqual([reason]);
        expect((await attempts(intent))[0]).toMatchObject({
          outcome: "FAILED",
          error_code: "POSITION_SUPERSEDED",
        });
        expect(await intentRow(intent)).toMatchObject({ state: "RECONCILED" });
      },
    );
  });

  it("ALR-BREACH a breach that arrives mid-duty wins; the duty reconciles from flat afterwards", async () => {
    const position = await openPosition("BUY");
    await openLifecycle();
    const intent = await newIntent();
    const engine = await startEngine();
    const breach = randomUUID();
    const wrapper: Pick<PositionCloseService, "close"> = {
      close: async (command: ClosePositionCommand): Promise<PositionCloseResult> => {
        await q("UPDATE trading_accounts SET status = 'BREACH_PROCESSING' WHERE id = $1", [
          account,
        ]);
        await q(
          "INSERT INTO risk_breaches(id,trading_account_id,lifecycle_version,breach_key,profile_type,rule_type,observed_balance,observed_equity,evidence,status,detected_at,created_at) VALUES($1,$2,1,$3,'CHALLENGE','CHALLENGE_MAX_DRAWDOWN',100000,90000,'{}','PROCESSING',$4,$4)",
          [breach, account, `alr-${breach}`, time.at],
        );
        return closeService.close(command);
      },
    };
    const first = await engine.service("engine-alr", wrapper).recover();
    expect(first).toMatchObject({ reconciled: 0, claimed: 1 });
    expect(await executions()).toEqual([]);
    expect(await intentRow(intent)).toMatchObject({ state: "RETRY_REQUIRED" });

    // The breach path liquidates under its own reason, then finalizes.
    await closePersistence.close({
      accountId: account,
      positionId: position,
      clientCommandId: `breach-liquidation:${breach}:${position}`,
      executionId: randomUUID(),
      volume: "1.00000000",
      grossRealizedPnl: "0",
      expectedPositionVersion: 0n,
      expectedOpenVolume: "1.00000000",
      rawProviderBid: "1.1010",
      rawProviderAsk: "1.1012",
      effectiveBid: "1.1010",
      effectiveAsk: "1.1012",
      spreadMarkupPoints: "0",
      slippagePoints: "0",
      baseExecutionPrice: "1.1010",
      executionPrice: "1.1010",
      closingCommission: "0",
      provider: "mock-provider",
      providerTimestamp: time.at,
      executedAt: time.at,
      reason: "BREACH_LIQUIDATION",
    });
    await advance(10 * SECOND);
    // While the breach is claimed the lifecycle lane keeps away and writes nothing.
    const snapshot = await intentRow(intent);
    expect(await engine.service().recover()).toMatchObject({ deferred: 1, claimed: 0 });
    expect(await intentRow(intent)).toEqual(snapshot);

    await q("UPDATE risk_breaches SET status = 'FINALIZED', finalized_at = $2 WHERE id = $1", [
      breach,
      time.at,
    ]);
    await q("UPDATE trading_accounts SET status = 'FAILED' WHERE id = $1", [account]);
    expect(await engine.service().recover()).toMatchObject({ reconciled: 1 });
    expect((await executions()).map((row) => row["close_reason"])).toEqual(["BREACH_LIQUIDATION"]);
    expect((await attempts(intent))[0]).toMatchObject({
      outcome: "FAILED",
      error_code: "POSITION_SUPERSEDED",
    });
  });

  it("ALR-MULTI the oldest duty leads and the younger one reconciles because the account is flat", async () => {
    await openPosition("BUY");
    await openLifecycle();
    const older = await newIntent("SUBSCRIPTION_EXPIRY", 30);
    const younger = await newIntent("EVALUATION_QUALIFICATION", 5);
    const engine = await startEngine();
    expect(await engine.service().recover()).toMatchObject({ claimed: 1, reconciled: 1 });
    expect(await intentRow(older)).toMatchObject({ state: "RECONCILED" });
    expect(await intentRow(younger)).toMatchObject({ state: "REQUIRED" });
    expect((await executions()).map((row) => row["close_reason"])).toEqual(["SUBSCRIPTION_EXPIRY"]);
    expect(await engine.service().recover()).toMatchObject({ claimed: 1, reconciled: 1 });
    expect(await intentRow(younger)).toMatchObject({ state: "RECONCILED" });
    expect(await attempts(younger)).toEqual([]);
    expect(await executions()).toHaveLength(1);
  });

  it("ALR-QUAL cancels the working order before any close, closes under the qualification reason and cannot fill a crossing LIMIT", async () => {
    const limit = await placeOrder("LIMIT", "BUY", "1.2000");
    await openPosition("BUY");
    await openLifecycle();
    const intent = await newIntent("EVALUATION_QUALIFICATION");
    await q("TRUNCATE instrument_session_schedules CASCADE");
    await schedule({ suspended: true });
    const engine = await startEngine();
    await engine.service().recover();
    // Orders are cancelled first, the position stays and the duty is not reconciled before flat.
    expect(await intentRow(intent)).toMatchObject({ state: "WAITING_EXECUTABLE_MARKET" });
    expect((await q("SELECT status FROM orders WHERE id=$1", [limit])).rows[0]!["status"]).toBe(
      "CANCELLED",
    );
    expect(await openPositions()).toBe(1);
    // A price that would cross the LIMIT arrives after the intent: it cannot fill.
    await tick("1.1000", "1.1001");
    expect((await q("SELECT status FROM orders WHERE id=$1", [limit])).rows[0]!["status"]).toBe(
      "CANCELLED",
    );
    await advance(40 * SECOND);
    await q("TRUNCATE instrument_session_schedules CASCADE");
    await schedule({}, new Date(time.at.getTime() - 60 * SECOND));
    await tick();
    expect(await engine.service().recover()).toMatchObject({ reconciled: 1 });
    expect((await executions()).map((row) => row["close_reason"])).toEqual([
      "EVALUATION_QUALIFICATION",
    ]);
  });

  it("ALR-TERM a permanently closed lifecycle still has its positions closed and stays terminal", async () => {
    await openPosition("BUY");
    await openLifecycle();
    await withTransaction(db.client.pool, async (tx) => {
      const lifecycle = await lockAccountLifecycle(tx, account);
      const now = await readDatabaseRiskNow(tx);
      await terminateAccountLifecycle(tx, lifecycle!, {
        reasons: ["UNPAID_EXPIRY"],
        effectiveText: now.text,
        now,
      });
    });
    const before = (
      await q(
        "SELECT state, version::text AS v, terminal_reasons FROM account_lifecycles WHERE id=$1",
        [lifecycleId],
      )
    ).rows[0];
    expect(before).toMatchObject({
      state: "PERMANENTLY_CLOSED",
      terminal_reasons: ["UNPAID_EXPIRY"],
    });
    const intent = String(
      (await q("SELECT id FROM account_liquidation_intents WHERE cause='ACCOUNT_TERMINATION'"))
        .rows[0]!["id"],
    );
    const engine = await startEngine();
    expect(await engine.service().recover()).toMatchObject({ reconciled: 1 });
    expect((await executions()).map((row) => row["close_reason"])).toEqual(["ACCOUNT_TERMINATION"]);
    expect(await intentRow(intent)).toMatchObject({ state: "RECONCILED" });
    expect(
      (
        await q(
          "SELECT state, version::text AS v, terminal_reasons FROM account_lifecycles WHERE id=$1",
          [lifecycleId],
        )
      ).rows[0],
    ).toEqual(before);
  });

  it("ALR-NOFAKE no Engine path and no forged update can reconcile a duty with an open position", async () => {
    await openPosition("BUY");
    await openLifecycle();
    const intent = await newIntent();
    const persistence = recoveryPersistence();
    const claim = await persistence.claim(intent, "engine-alr", 30);
    if (claim.kind !== "CLAIMED") throw new Error("expected a claim");
    await persistence.cancelAndAdvance(claim.lease, 30);
    const lease = { ...claim.lease, state: "CLOSING" as const };
    await expect(persistence.reconcile(lease)).resolves.toMatchObject({ kind: "NOT_RECONCILABLE" });
    await expect(
      q(
        `UPDATE account_liquidation_intents SET state='RECONCILED', version=version+1, lease_owner=NULL, lease_token=NULL,
           lease_until=NULL, completion_proof='{"flat":true}'::jsonb,
           completion_proof_sha256=encode(sha256(convert_to('{"flat": true}','UTF8')),'hex') WHERE id=$1`,
        [intent],
      ),
    ).rejects.toThrow(/ACCOUNT_LIQUIDATION_EXPOSURE_REMAINS/);
    expect(await intentRow(intent)).toMatchObject({ state: "CLOSING" });
    expect(await openPositions()).toBe(1);
  });

  it("a LOCKED challenge account keeps the duty RETRY_REQUIRED and settles after unlock", async () => {
    await openPosition("BUY");
    await openLifecycle();
    const intent = await newIntent();
    await q("UPDATE trading_accounts SET status = 'LOCKED' WHERE id = $1", [account]);
    const engine = await startEngine();
    expect(await engine.service().recover()).toMatchObject({
      claimed: 1,
      retryable: 1,
      reconciled: 0,
    });
    expect(await intentRow(intent)).toMatchObject({
      state: "RETRY_REQUIRED",
      last_error_code: "ACCOUNT_NOT_ACTIVE",
    });
    expect(await executions()).toEqual([]);
    expect((await attempts(intent))[0]).toMatchObject({ outcome: "PENDING" });
    await q("UPDATE trading_accounts SET status = 'ACTIVE' WHERE id = $1", [account]);
    await advance(10 * SECOND);
    await tick();
    expect(await engine.service().recover()).toMatchObject({ reconciled: 1 });
    expect(await executions()).toHaveLength(1);
  });
});
