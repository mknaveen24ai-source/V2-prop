import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  promoteWeeklyTradingFixtureToFunded,
  resetDatabaseTables,
  seedWeeklyTradingFixture,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { createLaunchSymbolRegistry, MockMarketDataProvider } from "@propfirm/providers";
import { decimalFromString } from "@propfirm/shared/decimal";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DrizzleChallengeSettledExecutionMetrics } from "../../challenge-rules/infrastructure/drizzle-settled-execution-metrics.js";
import { AcceptedTickPipeline, EngineMarketData } from "../../market-data/application/index.js";
import { QuoteStore } from "../../market-data/domain/index.js";
import { PositionCloseService } from "../../orders/application/position-close-service.js";
import { PositionProtectionService } from "../../orders/application/position-protection-service.js";
import { PostgresExecutionPersistence } from "../../orders/infrastructure/postgres-execution-persistence.js";
import { PostgresOrderPersistence } from "../../orders/infrastructure/postgres-order-persistence.js";
import { PostgresPositionClosePersistence } from "../../orders/infrastructure/postgres-position-close-persistence.js";
import { PostgresProtectionTriggerPersistence } from "../../orders/infrastructure/postgres-protection-trigger-persistence.js";
import { EngineRuntime } from "../../runtime/application/index.js";
import { PostgresEngineHydrationRepository } from "../../runtime/infrastructure/postgres-engine-hydration.js";
import { PostgresSingleEngineOwnership } from "../../runtime/infrastructure/postgres-engine-ownership.js";
import {
  ApplyChallengeDailyRollover,
  ClaimChallengeTerminalBreach,
} from "../application/challenge-risk-use-cases.js";
import { LiveRiskService } from "../application/live-risk-service.js";
import { UtcEvaluationCalendar } from "./configured-broker-calendar.js";
import { DrizzleChallengeRiskPersistence } from "./drizzle-challenge-risk-persistence.js";
import { DrizzleCompetitionRiskPersistence } from "./drizzle-competition-risk-persistence.js";
import { DrizzleFundedStaticRiskPersistence } from "./drizzle-funded-static-risk-persistence.js";
import { PostgresRiskObligationPersistence } from "./postgres-risk-obligation-persistence.js";

// ENG-GATE tick-path rule boundaries against a real PostgreSQL and the main.ts composition (live
// risk, protective exits and closes; only the price feed is a mock). One open lot of EURUSD from
// 1.10000 moves equity by exactly 1 USD per 0.00001 price tick. Every rule family is driven with
// three ticks: one tick inside the limit (nothing happens), exactly at it (one durable effect) and
// one tick past it (still exactly one). One-minor-unit (1e-8) checks live in the unit gates.

const NOW = new Date("2026-10-14T12:00:00.000Z"); // Wednesday inside the verified EURUSD session.
const DAY = "2026-10-14";
const HEALTHY = { bid: "1.10000", ask: "1.10002" };

const tick = (bid: string) => ({ bid, ask: decimalFromString(bid).plus("0.00002").toFixed(5) });
const sellTick = (ask: string) => ({
  bid: decimalFromString(ask).minus("0.00002").toFixed(5),
  ask,
});

describe("ENG-GATE rule boundaries on the real tick path", () => {
  let db: IsolatedTestDatabase;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: fileURLToPath(
        new URL("../../../../../../packages/database/src/migrations", import.meta.url),
      ),
    });
  }, 30_000);

  afterAll(async () => {
    if (db !== undefined) {
      await db.close();
      await db.destroy();
    }
  }, 30_000);

  beforeEach(async () => {
    await resetDatabaseTables(db);
    await db.client.query("TRUNCATE instrument_session_schedules CASCADE", []);
    await setDatabaseRiskClock(db, NOW);
  });

  /** main.ts composition (live risk + protection + close) over PostgreSQL. */
  function engine() {
    const now = NOW.getTime();
    const clock = { now: () => new Date(now) };
    const provider = new MockMarketDataProvider();
    const marketData = new EngineMarketData({
      provider,
      clock,
      registry: createLaunchSymbolRegistry(),
      configuredCanonicalSymbols: ["EURUSD"],
      quoteStore: new QuoteStore({
        canonicalSymbols: ["EURUSD"],
        staleAfterMillisecondsBySymbol: { EURUSD: 30_000 },
        futureToleranceMilliseconds: 5_000,
        maximumSpreadBasisPoints: "100",
        maximumJumpBasisPoints: "5000",
      }),
      initialRetryMilliseconds: 1_000,
      maximumRetryMilliseconds: 8_000,
      onAcceptedTick: (accepted, capability): Promise<void> =>
        pipeline.onAcceptedTick(accepted, capability),
    });
    const runtime = new EngineRuntime(
      randomUUID(),
      new PostgresEngineHydrationRepository(db.client),
      new PostgresSingleEngineOwnership(db.client),
      marketData,
      clock,
    );
    const challengeRisk = new DrizzleChallengeRiskPersistence(db.client);
    const liveRisk = new LiveRiskService({
      runtime,
      marketData,
      brokerCalendar: new UtcEvaluationCalendar(),
      dailyRollover: new ApplyChallengeDailyRollover(challengeRisk),
      breachClaim: new ClaimChallengeTerminalBreach(challengeRisk),
      fundedBreachClaim: new DrizzleFundedStaticRiskPersistence(db.client),
      competitionRisk: new DrizzleCompetitionRiskPersistence(db.client),
      clock,
      createId: randomUUID,
      obligations: new PostgresRiskObligationPersistence(db.client),
      onDiagnostic: () => undefined,
    });
    runtime.useAccountRiskFence(liveRisk);
    runtime.registerRecoveryParticipant(liveRisk);
    const closes = new PositionCloseService(
      runtime,
      marketData,
      liveRisk,
      new PostgresPositionClosePersistence(
        db.client,
        new DrizzleChallengeSettledExecutionMetrics(db.client, new UtcEvaluationCalendar()),
      ),
      { spreadMarkupPoints: "0", adverseSlippagePoints: "0", commission: "0" },
      clock,
    );
    const protection = new PositionProtectionService(
      runtime,
      closes,
      new PostgresProtectionTriggerPersistence(db.client),
      { quotes: marketData, clock },
    );
    runtime.registerRecoveryParticipant(protection);
    const pipeline = new AcceptedTickPipeline({
      pendingTriggers: { onAcceptedTick: () => Promise.resolve() },
      executionRecovery: { recoverAcceptedTick: () => Promise.resolve() },
      positionProtection: protection,
      liveRisk,
      realtime: {
        publishAccountRisk: () => undefined,
        publishAccountStatus: () => undefined,
        publishRiskBreach: () => undefined,
        publishQuote: () => undefined,
      },
    });
    const emit = (quote: { bid: string; ask: string }) =>
      provider.emitTick({
        symbol: "EURUSD",
        rawSymbol: "EURUSD",
        bid: quote.bid,
        ask: quote.ask,
        providerTimestamp: new Date(now).toISOString(),
        receivedTimestamp: new Date(now).toISOString(),
        marketState: "OPEN",
      });
    const start = async () => {
      await runtime.start();
      await emit(HEALTHY);
      await runtime.refreshReadiness();
      expect(runtime.status()).toMatchObject({ phase: "READY", ready: true });
    };
    const accepted = () => marketData.status().statistics.ticksAccepted;
    return { accepted, emit, marketData, runtime, start };
  }

  describe("challenge terminal risk (EOD_EQUITY, D-73: 2% daily and 4% maximum of S = 100000)", () => {
    let accountId: string;

    /** A full evaluation chain with one open BUY lot from 1.1 and the given risk states. */
    async function seedChallenge(input: {
      readonly dailyReference: string;
      readonly dailyFloor: string;
      readonly highestBalance: string;
      readonly currentFloor: string;
    }) {
      const userId = randomUUID();
      const productId = randomUUID();
      const orderId = randomUUID();
      const challengeId = randomUUID();
      const phaseId = randomUUID();
      const positionId = randomUUID();
      accountId = randomUUID();
      const snapshot = {
        dailyLossPercent: "2.00000000",
        overallLossPercent: "4.00000000",
        dailyReferenceMode: "EOD_EQUITY",
      };
      await db.client.query(
        "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,996101,$2,$2,'ACTIVE',$3,$3)",
        [userId, `${userId}@rule-boundary.test`, NOW],
      );
      await db.client.query(
        "INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at) VALUES($1,1,'ONE_STEP',100000,100,'USD','ACTIVE',$2,$2)",
        [productId, NOW],
      );
      const checkoutId = await insertChallengeCheckoutFixture(db, {
        userId,
        challengeProductId: productId,
        productSnapshot: snapshot,
        unitBaseAmount: "100.00000000",
        unitFinalAmount: "100.00000000",
        createdAt: NOW,
      });
      await db.client.query(
        `INSERT INTO challenge_orders(id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,final_amount,currency,code_application_type,status,created_at,updated_at,completed_at)
         VALUES($1::uuid,$1::text,$2,$3,$4,$5::jsonb,100,100,'USD','NONE','COMPLETED',$6,$6,$6)`,
        [orderId, checkoutId, userId, productId, JSON.stringify(snapshot), NOW],
      );
      await db.client.query(
        "INSERT INTO challenges(id,user_id,challenge_order_id,challenge_type,original_account_size,product_version,current_phase_number,status,created_at,version) VALUES($1,$2,$3,'ONE_STEP',100000,1,1,'ACTIVE',$4,1)",
        [challengeId, userId, orderId, NOW],
      );
      await db.client.query(
        "INSERT INTO challenge_phases(id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at) VALUES($1,$2,1,$3::jsonb,10,'ACTIVE',$4)",
        [phaseId, challengeId, JSON.stringify(snapshot), NOW],
      );
      await db.client.query(
        `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at,version)
         VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',100000,100000,100000,0,0,0,'ACTIVE',$3::jsonb,1,$4,$4,$4,1)`,
        [accountId, userId, JSON.stringify(snapshot), NOW],
      );
      await db.client.query(
        "INSERT INTO challenge_phase_attempts(id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,base_public_number,started_at,deadline_at,status,created_at,version) VALUES($1,$2,1,$3::uuid,$3::text,996101,$4,$5,'ACTIVE',$4,1)",
        [randomUUID(), phaseId, accountId, NOW, new Date("2026-11-30T00:00:00.000Z")],
      );
      await db.client.query(
        `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
         VALUES($1,$2,$3,100000,$4,$4,$5,'STARTING_BALANCE',$6,1)`,
        [randomUUID(), accountId, DAY, input.dailyReference, input.dailyFloor, NOW],
      );
      await db.client.query(
        "INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,current_floor,rule_percent,updated_at,version) VALUES($1,'TRAILING_BALANCE',$2,$3,4,$4,0)",
        [accountId, input.highestBalance, input.currentFloor, NOW],
      );
      await db.client.query(
        "INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version) VALUES($1,$2,'EURUSD','BUY',1,1,1.1,$3,'OPEN',0)",
        [positionId, accountId, NOW],
      );
      await db.client.query(
        "INSERT INTO trade_executions(id,trading_account_id,position_id,execution_type,symbol,side,volume,execution_price,required_margin,executed_at,created_at) VALUES($1,$2,$3,'OPEN','EURUSD','BUY',1,1.1,1000,$4,$4)",
        [randomUUID(), accountId, positionId, NOW],
      );
    }

    async function breaches() {
      return (
        await db.client.query<{ rule_type: string; status: string; equity: string }>(
          "SELECT rule_type,status,evidence->>'observedEquity' AS equity FROM risk_breaches WHERE trading_account_id=$1",
          [accountId],
        )
      ).rows;
    }

    async function accountStatus() {
      return (
        await db.client.query<{ status: string }>(
          "SELECT status FROM trading_accounts WHERE id=$1",
          [accountId],
        )
      ).rows[0]!.status;
    }

    // Daily: R = 100000 gives 100000 - 2% of S = 98000 (bid 1.08000); H = S keeps maximum at 96000.
    const DAILY = {
      dailyReference: "100000",
      dailyFloor: "98000",
      highestBalance: "100000",
      currentFloor: "96000",
    };
    // Maximum: H = 103000 gives 103000 - 4% of S = 99000 (bid 1.09000), above the 98000 daily floor.
    const MAXIMUM = {
      dailyReference: "100000",
      dailyFloor: "98000",
      highestBalance: "103000",
      currentFloor: "99000",
    };

    it.each([
      ["daily loss", DAILY, "1.08001", "1.08000", "1.07999", "RISK-CH-DL-005", "98000"],
      ["maximum drawdown", MAXIMUM, "1.09001", "1.09000", "1.08999", "RISK-CH-MD-007", "99000"],
    ] as const)(
      "%s: one tick inside does nothing, at the floor claims once, one tick past adds nothing",
      async (_name, states, inside, atFloor, past, ruleType, floorEquity) => {
        await seedChallenge(states);
        const test = engine();
        try {
          await test.start();

          const acceptedBeforeInside = test.accepted();
          await test.emit(tick(inside));
          expect(test.accepted()).toBe(acceptedBeforeInside + 1);
          expect(await breaches()).toEqual([]);
          expect(await accountStatus()).toBe("ACTIVE");
          expect(test.runtime.hotState!.requireAccount(accountId).status).toBe("ACTIVE");

          await test.emit(tick(atFloor));
          expect(await breaches()).toEqual([
            { rule_type: ruleType, status: "CLAIMED", equity: floorEquity },
          ]);
          expect(await accountStatus()).toBe("BREACH_PROCESSING");
          expect(test.runtime.hotState!.requireAccount(accountId).status).toBe("BREACH_PROCESSING");

          await test.emit(tick(past));
          await test.emit(tick(atFloor));
          expect(await breaches()).toHaveLength(1);
          expect(test.marketData.status().statistics.processingFailures).toBe(0);
        } finally {
          await test.runtime.stop();
        }
      },
    );

    it.each([
      ["daily loss", DAILY, "1.07999", "1.07998", "RISK-CH-DL-005", "97999"],
      ["maximum drawdown", MAXIMUM, "1.08999", "1.08998", "RISK-CH-MD-007", "98999"],
    ] as const)(
      "%s: a first tick one past the floor claims exactly once",
      async (_name, states, past, further, ruleType, pastEquity) => {
        await seedChallenge(states);
        const test = engine();
        try {
          await test.start();
          await test.emit(tick(past));
          await test.emit(tick(further));
          expect(await breaches()).toEqual([
            { rule_type: ruleType, status: "CLAIMED", equity: pastEquity },
          ]);
        } finally {
          await test.runtime.stop();
        }
      },
    );

    it("both floors at the same value (R 100000, H 102000 -> 98000) claim once as multiple", async () => {
      await seedChallenge({
        dailyReference: "100000",
        dailyFloor: "98000",
        highestBalance: "102000",
        currentFloor: "98000",
      });
      const test = engine();
      try {
        await test.start();
        const acceptedBeforeInside = test.accepted();
        await test.emit(tick("1.08001"));
        expect(test.accepted()).toBe(acceptedBeforeInside + 1);
        expect(await breaches()).toEqual([]);
        await test.emit(tick("1.08000"));
        await test.emit(tick("1.07999"));
        expect(await breaches()).toEqual([
          { rule_type: "CHALLENGE_MULTIPLE_TERMINAL_RISK", status: "CLAIMED", equity: "98000" },
        ]);
      } finally {
        await test.runtime.stop();
      }
    });
  });

  describe("funded static maximum loss (2% of S = 100000, floor 98000)", () => {
    let accountId: string;

    /** A funded account as activation writes it (STATIC, reference S, floor 98000, 2%) with one
     * open BUY lot of EURUSD from 1.1. */
    async function seedFunded() {
      const userId = randomUUID();
      const positionId = randomUUID();
      accountId = randomUUID();
      await db.client.query(
        "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,996103,$2,$2,'ACTIVE',$3,$3)",
        [userId, `${userId}@rule-boundary.test`, NOW],
      );
      await db.client.query(
        `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at)
         VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',100000,100000,100000,0,0,0,'ACTIVE','{"dailyLossPercent":"2","overallLossPercent":"4","drawdownType":"TRAILING_BALANCE","dailyReferenceMode":"EOD_CLOSED_BALANCE"}',1,$3,$3,$3)`,
        [accountId, userId, NOW],
      );
      await seedWeeklyTradingFixture(db, accountId, NOW, ["EURUSD"]);
      await promoteWeeklyTradingFixtureToFunded(db, accountId, NOW);
      await db.client.query(
        `UPDATE trading_accounts SET rule_snapshot='{"maximumDrawdownType":"STATIC","maximumLossPercent":"2.00000000"}' WHERE id=$1`,
        [accountId],
      );
      await db.client.query(
        `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
         VALUES($1,$2,$3,100000,100000,100000,98000,'STARTING_BALANCE',$4,1)`,
        [randomUUID(), accountId, DAY, NOW],
      );
      await db.client.query(
        "INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,reference_balance,current_floor,rule_percent,updated_at) VALUES($1,'STATIC',NULL,100000,98000,2,$2)",
        [accountId, NOW],
      );
      await db.client.query(
        "INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version) VALUES($1,$2,'EURUSD','BUY',1,1,1.1,$3,'OPEN',0)",
        [positionId, accountId, NOW],
      );
      await db.client.query(
        "INSERT INTO trade_executions(id,trading_account_id,position_id,execution_type,symbol,side,volume,execution_price,required_margin,executed_at,created_at) VALUES($1,$2,$3,'OPEN','EURUSD','BUY',1,1.1,1000,$4,$4)",
        [randomUUID(), accountId, positionId, NOW],
      );
    }

    async function breaches() {
      return (
        await db.client.query<{ rule_type: string; status: string; equity: string }>(
          "SELECT rule_type,status,evidence->>'observedEquity' AS equity FROM risk_breaches WHERE trading_account_id=$1",
          [accountId],
        )
      ).rows;
    }

    // Equity = 100000 + (bid - 1.1) x 100000: 1.08001 -> 98001, 1.08000 -> 98000, 1.07999 -> 97999.
    it("one tick inside does nothing, at the floor claims once, one tick past adds nothing", async () => {
      await seedFunded();
      const test = engine();
      try {
        await test.start();
        expect(test.runtime.hotState!.requireAccount(accountId)).toMatchObject({
          purpose: "FUNDED",
          status: "ACTIVE",
        });

        const acceptedBeforeInside = test.accepted();
        await test.emit(tick("1.08001"));
        expect(test.accepted()).toBe(acceptedBeforeInside + 1);
        expect(await breaches()).toEqual([]);
        expect(test.runtime.hotState!.requireAccount(accountId).status).toBe("ACTIVE");

        await test.emit(tick("1.08000"));
        expect(await breaches()).toEqual([
          { rule_type: "FUNDED_STATIC_MAX_LOSS", status: "PROCESSING", equity: "98000" },
        ]);
        expect(
          (
            await db.client.query<{ status: string }>(
              "SELECT status FROM trading_accounts WHERE id=$1",
              [accountId],
            )
          ).rows[0]!.status,
        ).toBe("BREACH_PROCESSING");
        expect(test.runtime.hotState!.requireAccount(accountId).status).toBe("BREACH_PROCESSING");

        await test.emit(tick("1.07999"));
        expect(await breaches()).toHaveLength(1);
        expect(test.marketData.status().statistics.processingFailures).toBe(0);
      } finally {
        await test.runtime.stop();
      }
    });
  });

  describe("competition risk (5% daily loss of the day-start balance, 10% maximum of S = 100000)", () => {
    let accountId: string;

    const RULES = {
      schema: "PROP_VENTURAS_COMPETITION_RULES",
      version: 1,
      startingBalance: "100000",
      currency: "USD",
      leverageByAssetClass: { FOREX: "30", METAL: "10", INDEX: "10" },
      allowedSymbols: ["EURUSD"],
      maxOpenPositions: 5,
      maxLotSize: "2",
      hedgingAllowed: false,
      ranking: {
        method: "PROFIT_PERCENT",
        version: 1,
        liveBasis: "EQUITY",
        finalBasis: "SETTLED_BALANCE",
        tieBreakers: ["LOWER_MAX_DRAWDOWN", "EARLIER_REGISTRATION", "ENTRY_PUBLIC_ID"],
      },
      risk: {
        maxDailyLossPercent: "5",
        maxDrawdownPercent: "10",
        dailyReference: "BROKER_DAY_START_BALANCE",
        maximumDrawdownReference: "STARTING_BALANCE",
        consequence: "DISQUALIFY",
      },
      endPolicy: { positionHandling: "FORCE_CLOSE", stalePricePolicy: "HOLD_FINALIZATION" },
    };

    /** An ACTIVE competition, entry and account as the start worker leaves them, today's
     * broker-day reference row, the static drawdown row and one open BUY lot of EURUSD from 1.1. */
    async function seedCompetition(input: { dailyReference: string; dailyFloor: string }) {
      const adminId = randomUUID();
      const userId = randomUUID();
      const competitionId = randomUUID();
      const entryId = randomUUID();
      const positionId = randomUUID();
      accountId = randomUUID();
      await db.client.query(
        "INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at) VALUES($1,$2,$2,'Rule boundary fixture','SUPER_ADMIN','ACTIVE',$3,$3)",
        [adminId, `${adminId}@rule-boundary.test`, NOW],
      );
      await db.client.query(
        "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,996104,$2,$2,'ACTIVE',$3,$3)",
        [userId, `${userId}@rule-boundary.test`, NOW],
      );
      await db.client.query(
        `INSERT INTO competitions
           (id,public_competition_id,slug,title,description,status,visibility,start_mode,
            registration_opens_at,registration_closes_at,scheduled_start_at,duration_seconds,
            real_participant_count,real_entries_per_user,eligibility_config,current_rule_version,
            rank_version,final_rank_validated,created_by_admin_id,created_at,updated_at,version)
         VALUES($1,$2,$3,'Rule boundary','Tick-path competition fixture','ACTIVE','PUBLIC',
                'FIXED_SCHEDULE',$4,$5,$6,3600,1,1,'{}',1,0,false,$7,$6,$6,0)`,
        [
          competitionId,
          `PZ-COMP-${competitionId}`,
          `rule-boundary-${competitionId}`,
          new Date(NOW.getTime() - 2 * 86_400_000),
          new Date(NOW.getTime() - 86_400_000),
          NOW,
          adminId,
        ],
      );
      await db.client.query(
        `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at,version)
         VALUES($1::uuid,$2,$1::text,'COMPETITION','USD',100000,100000,100000,0,0,0,'ACTIVE',$3::jsonb,1,$4,$4,$4,1)`,
        [accountId, userId, JSON.stringify(RULES), NOW],
      );
      await db.client.query(
        `INSERT INTO competition_entries
           (id,public_entry_id,competition_id,user_id,trading_account_id,participant_type,status,
            registration_sequence,public_alias,rule_version,registered_at,maximum_drawdown_percent,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,'REAL','ACTIVE',1,'Rule boundary',1,$6,0,$6,$6)`,
        [entryId, `PZ-CE-${entryId}`, competitionId, userId, accountId, NOW],
      );
      await db.client.query(
        `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
         VALUES($1,$2,$3,$4,$4,$4,$5,'BROKER_DAY_START_BALANCE',$6,1)`,
        [randomUUID(), accountId, DAY, input.dailyReference, input.dailyFloor, NOW],
      );
      await db.client.query(
        "INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,reference_balance,current_floor,rule_percent,updated_at) VALUES($1,'STATIC',NULL,100000,90000,10,$2)",
        [accountId, NOW],
      );
      await db.client.query(
        "INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version) VALUES($1,$2,'EURUSD','BUY',1,1,1.1,$3,'OPEN',0)",
        [positionId, accountId, NOW],
      );
      await db.client.query(
        "INSERT INTO trade_executions(id,trading_account_id,position_id,execution_type,symbol,side,volume,execution_price,required_margin,executed_at,created_at) VALUES($1,$2,$3,'OPEN','EURUSD','BUY',1,1.1,1000,$4,$4)",
        [randomUUID(), accountId, positionId, NOW],
      );
    }

    async function breaches() {
      return (
        await db.client.query<{
          rule_type: string;
          status: string;
          profile_type: string;
          equity: string;
          threshold: string;
          reference_value: string;
        }>(
          "SELECT rule_type,status,profile_type,evidence->>'observedEquity' AS equity,threshold::text,reference_value::text FROM risk_breaches WHERE trading_account_id=$1",
          [accountId],
        )
      ).rows;
    }

    async function accountStatus() {
      return (
        await db.client.query<{ status: string }>(
          "SELECT status FROM trading_accounts WHERE id=$1",
          [accountId],
        )
      ).rows[0]!.status;
    }

    async function entryStatus() {
      return (
        await db.client.query<{ status: string }>(
          "SELECT status FROM competition_entries WHERE trading_account_id=$1",
          [accountId],
        )
      ).rows[0]!.status;
    }

    // Equity = 100000 + (bid - 1.1) x 100000. Floor = reference x (1 - percent / 100).
    // Daily: reference 100000, 5% -> floor 95000 at bid 1.05000 (inside 1.05001 = 95001, past
    //   1.04999 = 94999); the 10% maximum floor 90000 is far below.
    // Maximum: the day started at 94000 (daily floor 94000 x 0.95 = 89300), so the daily rule is
    //   not reached; maximum 10% of S = 100000 -> floor 90000 at bid 1.00000 (inside 1.00001 =
    //   90001, past 0.99999 = 89999).
    it.each([
      [
        "daily loss",
        { dailyReference: "100000", dailyFloor: "95000" },
        "1.05001",
        "1.05000",
        "1.04999",
        "COMPETITION_DAILY_LOSS",
        "95000",
        "95000.00000000",
        "100000.00000000",
      ],
      [
        "maximum drawdown",
        { dailyReference: "94000", dailyFloor: "89300" },
        "1.00001",
        "1.00000",
        "0.99999",
        "COMPETITION_MAXIMUM_DRAWDOWN",
        "90000",
        "90000.00000000",
        "100000.00000000",
      ],
    ] as const)(
      "%s: one tick inside does nothing, at the limit breaches once, one tick past adds nothing",
      async (_name, states, inside, atLimit, past, ruleType, limitEquity, threshold, reference) => {
        await seedCompetition(states);
        const test = engine();
        try {
          await test.start();
          expect(test.runtime.hotState!.requireAccount(accountId)).toMatchObject({
            purpose: "COMPETITION",
            status: "ACTIVE",
          });

          const acceptedBeforeInside = test.accepted();
          await test.emit(tick(inside));
          expect(test.accepted()).toBe(acceptedBeforeInside + 1);
          expect(await breaches()).toEqual([]);
          expect(await accountStatus()).toBe("ACTIVE");
          expect(await entryStatus()).toBe("ACTIVE");
          expect(test.runtime.hotState!.requireAccount(accountId).status).toBe("ACTIVE");

          await test.emit(tick(atLimit));
          expect(await breaches()).toEqual([
            {
              rule_type: ruleType,
              status: "PROCESSING",
              profile_type: "COMPETITION",
              equity: limitEquity,
              threshold,
              reference_value: reference,
            },
          ]);
          expect(await accountStatus()).toBe("BREACH_PROCESSING");
          expect(await entryStatus()).toBe("DISQUALIFIED");
          expect(test.runtime.hotState!.requireAccount(accountId).status).toBe("BREACH_PROCESSING");

          const acceptedBeforeRedelivery = test.accepted();
          await test.emit(tick(past));
          await test.emit(tick(atLimit));
          expect(test.accepted()).toBe(acceptedBeforeRedelivery + 2);
          expect(await breaches()).toHaveLength(1);
          expect(test.marketData.status().statistics.processingFailures).toBe(0);
        } finally {
          await test.runtime.stop();
        }
      },
    );
  });

  describe("protective exits (SL/TP on the executable close side)", () => {
    let accountId: string;

    beforeEach(async () => {
      const userId = randomUUID();
      accountId = randomUUID();
      await db.client.query(
        "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,996102,$2,$2,'ACTIVE',$3,$3)",
        [userId, `${userId}@rule-boundary.test`, NOW],
      );
      await db.client.query(
        `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at)
         VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',100000,100000,100000,0,0,0,'ACTIVE','{"dailyLossPercent":"2","overallLossPercent":"4","drawdownType":"TRAILING_BALANCE","dailyReferenceMode":"EOD_CLOSED_BALANCE"}',1,$3,$3,$3)`,
        [accountId, userId, NOW],
      );
      await seedWeeklyTradingFixture(db, accountId, NOW, ["EURUSD"]);
      await db.client.query(
        `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
         VALUES($1,$2,$3,100000,100000,100000,98000,'STARTING_BALANCE',$4,1)`,
        [randomUUID(), accountId, DAY, NOW],
      );
      await db.client.query(
        "INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,current_floor,rule_percent,updated_at) VALUES($1,'TRAILING_BALANCE',100000,96000,4,$2)",
        [accountId, NOW],
      );
    });

    async function openPosition(
      side: "BUY" | "SELL",
      stopLoss: string,
      takeProfit: string,
    ): Promise<string> {
      const order = await new PostgresOrderPersistence(db.client).createOrReplay({
        id: randomUUID(),
        command: {
          accountId,
          clientCommandId: randomUUID(),
          orderType: "MARKET",
          side,
          symbol: "EURUSD",
          requestedVolume: "1",
          requestedPrice: null,
          stopLoss: null,
          takeProfit: null,
        },
        expectedAccountVersion: 0n,
        status: "ACCEPTED",
        createdAt: NOW,
      });
      const positionId = randomUUID();
      await new PostgresExecutionPersistence(db.client).persistOpeningExecution({
        accountId,
        orderId: order.order.id,
        expectedOrderStatus: "ACCEPTED",
        executionId: randomUUID(),
        positionId,
        rawProviderBid: "1.1",
        rawProviderAsk: "1.1",
        effectiveBid: "1.1",
        effectiveAsk: "1.1",
        spreadMarkupPoints: "0",
        slippageCategory: "MARKET",
        slippagePoints: "0",
        baseExecutionPrice: "1.1",
        executionPrice: "1.1",
        commission: "0",
        swap: "0",
        provider: "mock-provider",
        providerTimestamp: NOW,
        executedAt: NOW,
        requiredMargin: "100",
        policy: { maxOpenPositions: null, hedgingRestricted: false },
      });
      await db.client.query(
        "UPDATE positions SET stop_loss=$2,take_profit=$3,version=version+1 WHERE id=$1",
        [positionId, stopLoss, takeProfit],
      );
      return positionId;
    }

    async function closes(positionId: string) {
      return (
        await db.client.query<{ close_reason: string; price: string; closed: string }>(
          `SELECT e.close_reason, e.execution_price::text AS price, p.status AS closed
             FROM trade_executions e JOIN positions p ON p.id=e.position_id
            WHERE e.position_id=$1 AND e.execution_type<>'OPEN'`,
          [positionId],
        )
      ).rows;
    }

    async function settlementMutations() {
      return Number(
        (
          await db.client.query<{ n: string }>(
            "SELECT count(*)::text AS n FROM balance_mutations WHERE trading_account_id=$1 AND source_type='TRADE_SETTLEMENT'",
            [accountId],
          )
        ).rows[0]!.n,
      );
    }

    it.each([
      // side, stop, target, quote one tick before, at, past, reason, executed price
      [
        "BUY",
        "1.09500",
        "1.12000",
        tick("1.09501"),
        tick("1.09500"),
        tick("1.09499"),
        "STOP_LOSS",
        "1.09500000",
      ],
      [
        "BUY",
        "1.09500",
        "1.12000",
        tick("1.11999"),
        tick("1.12000"),
        tick("1.12001"),
        "TAKE_PROFIT",
        "1.12000000",
      ],
      [
        "SELL",
        "1.10500",
        "1.08000",
        sellTick("1.10499"),
        sellTick("1.10500"),
        sellTick("1.10501"),
        "STOP_LOSS",
        "1.10500000",
      ],
      [
        "SELL",
        "1.10500",
        "1.08000",
        sellTick("1.08001"),
        sellTick("1.08000"),
        sellTick("1.07999"),
        "TAKE_PROFIT",
        "1.08000000",
      ],
    ] as const)(
      "%s SL %s TP %s: one tick before keeps it open, at the level closes once, past adds nothing",
      async (side, stopLoss, takeProfit, before, at, past, reason, price) => {
        const positionId = await openPosition(side, stopLoss, takeProfit);
        const test = engine();
        try {
          await test.start();
          const acceptedBeforeInside = test.accepted();
          await test.emit(before);
          expect(test.accepted()).toBe(acceptedBeforeInside + 1);
          expect(await closes(positionId)).toEqual([]);
          expect(test.runtime.hotState!.requireAccount(accountId).positions).toHaveLength(1);

          await test.emit(at);
          expect(await closes(positionId)).toEqual([
            { close_reason: reason, price, closed: "CLOSED" },
          ]);
          expect(test.runtime.hotState!.requireAccount(accountId).positions).toEqual([]);

          await test.emit(past);
          await test.emit(at);
          expect(await closes(positionId)).toHaveLength(1);
          expect(await settlementMutations()).toBe(1);
          expect(test.marketData.status().statistics.processingFailures).toBe(0);
        } finally {
          await test.runtime.stop();
        }
      },
    );

    it.each([
      ["BUY", "1.09500", "1.12000", tick("1.09499"), tick("1.09498"), "STOP_LOSS"],
      ["SELL", "1.10500", "1.08000", sellTick("1.07999"), sellTick("1.07998"), "TAKE_PROFIT"],
    ] as const)(
      "%s SL %s TP %s: a first quote one tick past the level closes exactly once",
      async (side, stopLoss, takeProfit, past, further, reason) => {
        const positionId = await openPosition(side, stopLoss, takeProfit);
        const test = engine();
        try {
          await test.start();
          await test.emit(past);
          await test.emit(further);
          expect((await closes(positionId)).map((row) => row.close_reason)).toEqual([reason]);
          expect(await settlementMutations()).toBe(1);
        } finally {
          await test.runtime.stop();
        }
      },
    );
  });
});
