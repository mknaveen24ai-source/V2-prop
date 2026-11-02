import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  resetDatabaseTables,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { createLaunchSymbolRegistry, MockMarketDataProvider } from "@propfirm/providers";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AcceptedTickPipeline, EngineMarketData } from "../../market-data/application/index.js";
import { QuoteStore } from "../../market-data/domain/index.js";
import { EngineRuntime } from "../../runtime/application/index.js";
import { PostgresEngineHydrationRepository } from "../../runtime/infrastructure/postgres-engine-hydration.js";
import { PostgresSingleEngineOwnership } from "../../runtime/infrastructure/postgres-engine-ownership.js";
import type { BreachLatencySample } from "../application/breach-latency.js";
import {
  ApplyChallengeDailyRollover,
  ClaimChallengeTerminalBreach,
} from "../application/challenge-risk-use-cases.js";
import { LiveRiskService } from "../application/live-risk-service.js";
import { UtcEvaluationCalendar } from "./configured-broker-calendar.js";
import { DrizzleChallengeRiskPersistence } from "./drizzle-challenge-risk-persistence.js";
import { PostgresRiskObligationPersistence } from "./postgres-risk-obligation-persistence.js";

// FI-03: the tick-path breach latency sample is reported only after the claim transaction has
// committed (account BREACH_PROCESSING + risk_breaches row), against a real PostgreSQL.

const NOW = new Date("2026-10-14T12:00:00.000Z");
const DAY = "2026-10-14";
// BUY 1 EURUSD from 1.10000: bid 1.07900 makes equity 97900 <= the 98000 daily floor.
const ADVERSE = { bid: "1.07900", ask: "1.07910" };
const HEALTHY = { bid: "1.10000", ask: "1.10010" };
/** Engine-clock time the claim "takes" after its real transaction returned. */
const CLAIM_MILLISECONDS = 25;

interface CommitProof {
  readonly accountStatus: string;
  readonly claimedBreaches: number;
  readonly detectedAtMs: number;
}

describe("breach latency is reported after the durable claim (FI-03)", () => {
  let db: IsolatedTestDatabase;
  let accountId: string;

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
    await setDatabaseRiskClock(db, NOW);
    const userId = randomUUID();
    const productId = randomUUID();
    const orderId = randomUUID();
    const challengeId = randomUUID();
    const phaseId = randomUUID();
    const positionId = randomUUID();
    accountId = randomUUID();
    const snapshot = {
      dailyLossPercent: "2.00000000",
      maxDrawdownPercent: "4.00000000",
      ruleSnapshotVersion: 1,
      dailyReferenceMode: "EOD_CLOSED_BALANCE",
    };
    await db.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,996002,$2,$2,'ACTIVE',$3,$3)",
      [userId, `${userId}@breach-latency.test`, NOW],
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
      "INSERT INTO challenge_phase_attempts(id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,base_public_number,started_at,deadline_at,status,created_at,version) VALUES($1,$2,1,$3::uuid,$3::text,996002,$4,$5,'ACTIVE',$4,1)",
      [randomUUID(), phaseId, accountId, NOW, new Date("2026-11-30T00:00:00.000Z")],
    );
    await db.client.query(
      `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
       VALUES($1,$2,$3,100000,100000,100000,98000,'STARTING_BALANCE',$4,1)`,
      [randomUUID(), accountId, DAY, NOW],
    );
    await db.client.query(
      "INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,current_floor,rule_percent,updated_at,version) VALUES($1,'TRAILING_BALANCE',100000,96000,4,$2,0)",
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
  });

  /** main.ts risk composition over PostgreSQL; the Engine clock moves after each real claim. */
  function engine(options: { failSink?: boolean } = {}) {
    const clock = { nowMs: NOW.getTime() };
    const engineClock = { now: () => new Date(clock.nowMs) };
    const samples: BreachLatencySample[] = [];
    const hotStatuses: string[] = [];
    const proofs: Promise<CommitProof>[] = [];
    const provider = new MockMarketDataProvider();
    const marketData = new EngineMarketData({
      provider,
      clock: engineClock,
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
      engineClock,
    );
    const challengeRisk = new DrizzleChallengeRiskPersistence(db.client);
    const realClaim = new ClaimChallengeTerminalBreach(challengeRisk);
    const liveRisk = new LiveRiskService({
      runtime,
      marketData,
      brokerCalendar: new UtcEvaluationCalendar(),
      dailyRollover: new ApplyChallengeDailyRollover(challengeRisk),
      breachClaim: {
        execute: async (input) => {
          const result = await realClaim.execute(input);
          clock.nowMs += CLAIM_MILLISECONDS; // time passes while the commit is acknowledged
          return result;
        },
      },
      clock: engineClock,
      createId: randomUUID,
      obligations: new PostgresRiskObligationPersistence(db.client),
      onDiagnostic: () => undefined,
      onBreachLatency: (sample) => {
        samples.push(sample);
        hotStatuses.push(runtime.hotState!.requireAccount(accountId).status);
        // A query issued now sees the claim only if it had already committed.
        proofs.push(
          db.client
            .query<{ status: string; claimed: number; detected_at_ms: string }>(
              `SELECT t.status,
                      (SELECT count(*)::int FROM risk_breaches b
                        WHERE b.trading_account_id=t.id AND b.status='CLAIMED') AS claimed,
                      (SELECT (extract(epoch FROM min(b.detected_at))*1000)::bigint::text
                         FROM risk_breaches b WHERE b.trading_account_id=t.id) AS detected_at_ms
                 FROM trading_accounts t WHERE t.id=$1`,
              [accountId],
            )
            .then(({ rows }) => ({
              accountStatus: rows[0]!.status,
              claimedBreaches: rows[0]!.claimed,
              detectedAtMs: Number(rows[0]!.detected_at_ms),
            })),
        );
        if (options.failSink === true) throw new Error("metrics sink exploded");
      },
    });
    runtime.useAccountRiskFence(liveRisk);
    runtime.registerRecoveryParticipant(liveRisk);
    const pipeline = new AcceptedTickPipeline({
      pendingTriggers: { onAcceptedTick: () => Promise.resolve() },
      executionRecovery: { recoverAcceptedTick: () => Promise.resolve() },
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
        providerTimestamp: NOW.toISOString(),
        receivedTimestamp: NOW.toISOString(),
        marketState: "OPEN",
      });
    return { emit, runtime, samples, hotStatuses, proofs };
  }

  async function durableAccount() {
    return (
      await db.client.query<{ status: string; breaches: string }>(
        "SELECT t.status,(SELECT count(*)::text FROM risk_breaches b WHERE b.trading_account_id=t.id) AS breaches FROM trading_accounts t WHERE t.id=$1",
        [accountId],
      )
    ).rows[0]!;
  }

  it("reports once, with the account already BREACH_PROCESSING and the breach row committed", async () => {
    const e = engine();
    try {
      await e.runtime.start();
      await e.emit(HEALTHY);
      await e.runtime.refreshReadiness();
      expect(e.runtime.status().phase).toBe("READY");
      expect(e.samples).toEqual([]);

      await e.emit(ADVERSE);

      expect(e.samples).toHaveLength(1);
      const proofs = await Promise.all(e.proofs);
      // Seen from a fresh query at the moment of the report: the claim had already committed.
      expect(proofs).toEqual([
        { accountStatus: "BREACH_PROCESSING", claimedBreaches: 1, detectedAtMs: NOW.getTime() },
      ]);
      expect(e.hotStatuses).toEqual(["BREACH_PROCESSING"]);
      expect(e.samples[0]).toEqual({
        tickReceivedAtMs: NOW.getTime(),
        detectedAtMs: NOW.getTime(),
        disabledAtMs: NOW.getTime() + CLAIM_MILLISECONDS,
      });
      expect(e.samples[0]!.disabledAtMs).toBeGreaterThanOrEqual(proofs[0]!.detectedAtMs);

      // A later healthy tick on the already-breached account reports nothing more.
      await e.emit(HEALTHY);
      expect(e.samples).toHaveLength(1);
      expect(await durableAccount()).toEqual({ status: "BREACH_PROCESSING", breaches: "1" });
    } finally {
      await e.runtime.stop();
    }
  });

  it("keeps the claim durable when the metrics sink throws", async () => {
    const e = engine({ failSink: true });
    try {
      await e.runtime.start();
      await e.emit(HEALTHY);
      await e.runtime.refreshReadiness();

      await e.emit(ADVERSE);

      expect(e.samples).toHaveLength(1);
      expect(await durableAccount()).toEqual({ status: "BREACH_PROCESSING", breaches: "1" });
      expect(e.runtime.hotState!.requireAccount(accountId).status).toBe("BREACH_PROCESSING");
    } finally {
      await e.runtime.stop();
    }
  });
});
