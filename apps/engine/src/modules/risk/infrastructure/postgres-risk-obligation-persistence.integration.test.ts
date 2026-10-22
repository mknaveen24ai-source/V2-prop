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
import {
  ApplyChallengeDailyRollover,
  ClaimChallengeTerminalBreach,
} from "../application/challenge-risk-use-cases.js";
import { LiveRiskService } from "../application/live-risk-service.js";
import { RiskEvidencePersistenceError } from "../application/live-risk-service.js";
import type { RiskBreachCandidate, RiskObligationPersistencePort } from "../application/ports.js";
import { UtcEvaluationCalendar } from "./configured-broker-calendar.js";
import { DrizzleChallengeRiskPersistence } from "./drizzle-challenge-risk-persistence.js";
import {
  PostgresRiskObligationPersistence,
  RISK_OBLIGATION_SCOPE,
} from "./postgres-risk-obligation-persistence.js";
import { PostgresAccountRiskHoldPersistence } from "./postgres-account-risk-hold-persistence.js";

const NOW = new Date("2026-10-14T12:00:00.000Z");
const DAY = "2026-10-14";
// BUY 1 EURUSD from 1.10000: bid 1.07900 makes equity 97900 <= the 98000 daily floor.
const ADVERSE = { bid: "1.07900", ask: "1.07910" };
const HEALTHY = { bid: "1.10000", ask: "1.10010" };

describe("durable deferred-risk obligations against PostgreSQL", () => {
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
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,996001,$2,$2,'ACTIVE',$3,$3)",
      [userId, `${userId}@risk-obligation.test`, NOW],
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
      "INSERT INTO challenge_phase_attempts(id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,base_public_number,started_at,deadline_at,status,created_at,version) VALUES($1,$2,1,$3::uuid,$3::text,996001,$4,$5,'ACTIVE',$4,1)",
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

  async function rows() {
    return (
      await db.client.query<{
        status: string;
        result_reference_type: string | null;
        response_snapshot: Record<string, unknown>;
      }>(
        "SELECT status,result_reference_type,response_snapshot FROM idempotency_records WHERE scope=$1 ORDER BY idempotency_key",
        [RISK_OBLIGATION_SCOPE],
      )
    ).rows;
  }

  async function holds() {
    return (
      await db.client.query<{
        hold_kind: string;
        status: string;
        resolution_kind: string | null;
        source_key: string;
        evidence: Record<string, unknown>;
      }>(
        "SELECT hold_kind,status,resolution_kind,source_key,evidence FROM account_risk_holds WHERE trading_account_id=$1 ORDER BY created_at,id",
        [accountId],
      )
    ).rows;
  }

  async function durableAccount() {
    return (
      await db.client.query<{ status: string; version: string; breaches: string }>(
        "SELECT t.status,t.version::text AS version,(SELECT count(*)::text FROM risk_breaches b WHERE b.trading_account_id=t.id) AS breaches FROM trading_accounts t WHERE t.id=$1",
        [accountId],
      )
    ).rows[0]!;
  }

  function candidate(accountVersion: string): RiskBreachCandidate {
    return {
      key: `${accountId}:${accountVersion}`,
      accountId,
      accountVersion,
      epoch: "epoch-fixture",
      decision: {
        kind: "FUNDED_STATIC",
        ruleSnapshotVersion: 1,
        observedEquity: "97900",
        staticFloor: "98000",
        previousEquity: "100000",
        evaluationTimestamp: NOW.toISOString(),
        quoteTimestamp: NOW.toISOString(),
      },
      snapshot: { floatingPnl: "-2100", equity: "97900", usedMargin: "1000", freeMargin: "96900" },
      quotes: [],
      observedAt: NOW.toISOString(),
      unavailableReason: "RUNTIME_RECONCILING",
    };
  }

  /** main.ts risk composition with PostgreSQL authority; the provider is a mock feed. */
  function engine(
    dailyRiskRecovery?: { recover(): Promise<void> },
    obligations: RiskObligationPersistencePort = new PostgresRiskObligationPersistence(db.client),
    sharedHolds?: PostgresAccountRiskHoldPersistence,
  ) {
    const clock = { now: () => new Date(NOW) };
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
      dailyRiskRecovery,
    );
    const challengeRisk = new DrizzleChallengeRiskPersistence(db.client);
    const liveRisk = new LiveRiskService({
      runtime,
      marketData,
      brokerCalendar: new UtcEvaluationCalendar(),
      dailyRollover: new ApplyChallengeDailyRollover(challengeRisk),
      breachClaim: new ClaimChallengeTerminalBreach(challengeRisk),
      clock,
      createId: randomUUID,
      obligations,
      ...(sharedHolds === undefined ? {} : { holds: sharedHolds }),
      onDiagnostic: () => undefined,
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
    const emit = (
      quote: { bid: string; ask: string },
      marketState: "OPEN" | "CLOSED" | "SUSPENDED" = "OPEN",
    ) =>
      provider.emitTick({
        symbol: "EURUSD",
        rawSymbol: "EURUSD",
        bid: quote.bid,
        ask: quote.ask,
        providerTimestamp: NOW.toISOString(),
        receivedTimestamp: NOW.toISOString(),
        marketState,
      });
    return { emit, liveRisk, marketData, runtime };
  }

  /** A boundary recovery that succeeds at startup and then holds the runtime RECONCILING. */
  function heldBoundary() {
    const control = { release: () => {} };
    let recoveries = 0;
    return {
      control,
      recovery: {
        recover: () =>
          ++recoveries === 1
            ? Promise.resolve()
            : new Promise<void>((resolve) => (control.release = resolve)),
      },
    };
  }

  /** Captures a breach while the runtime is RECONCILING, then crashes without claiming. */
  async function observeBreachDuringReconciliation() {
    let release!: () => void;
    let recoveries = 0;
    const first = engine({
      recover: () =>
        ++recoveries === 1
          ? Promise.resolve()
          : new Promise<void>((resolve) => (release = resolve)),
    });
    try {
      await first.runtime.start();
      await first.emit(HEALTHY);
      await first.runtime.refreshReadiness();
      expect(first.runtime.status().phase).toBe("READY");
      const reconciliation = first.runtime.reconcileDailyBoundary();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(first.runtime.status().phase).toBe("RECONCILING");
      await first.emit(ADVERSE);
      expect(first.marketData.status()).toMatchObject({
        accepting: true,
        processingHealthy: true,
        statistics: expect.objectContaining({ processingFailures: 0 }) as unknown,
      });
      expect(first.liveRisk.pendingBreachClaim(accountId)).toBe(true);
      first.runtime.beginStopping();
      release();
      await reconciliation.catch(() => undefined);
    } finally {
      await first.runtime.stop();
    }
  }

  it("captures one epoch-keyed candidate and completes it only after the account left ACTIVE", async () => {
    const persistence = new PostgresRiskObligationPersistence(db.client);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => persistence.capture(candidate("1"))),
    );
    expect(results.filter((result) => result.outcome === "CAPTURED")).toHaveLength(1);
    expect(results.filter((result) => result.outcome === "EXISTING")).toHaveLength(4);
    expect((await persistence.listOpen()).map((item) => item.status)).toEqual(["PENDING"]);

    await expect(
      persistence.resolve(candidate("1"), { kind: "ACCOUNT_NOT_ACTIVE", resolvedAt: NOW }),
    ).resolves.toBe("ACCOUNT_ACTIVE");
    expect((await rows()).map((row) => row.status)).toEqual(["IN_PROGRESS"]);
    await db.client.query("UPDATE trading_accounts SET status='LOCKED' WHERE id=$1", [accountId]);
    await expect(
      persistence.resolve(candidate("1"), { kind: "ACCOUNT_NOT_ACTIVE", resolvedAt: NOW }),
    ).resolves.toBe("RESOLVED");
    expect(await rows()).toMatchObject([
      { status: "COMPLETED", response_snapshot: { resolution: { kind: "ACCOUNT_NOT_ACTIVE" } } },
    ]);
    expect(await persistence.listOpen()).toEqual([]);
  });

  it("retains evidence observed against a superseded account version as FAILED_FINAL", async () => {
    const persistence = new PostgresRiskObligationPersistence(db.client);
    await expect(persistence.capture(candidate("0"))).resolves.toEqual({ outcome: "SUPERSEDED" });
    expect(await rows()).toMatchObject([
      {
        status: "FAILED_FINAL",
        response_snapshot: {
          accountVersion: "0",
          resolution: { kind: "EPOCH_SUPERSEDED", durableVersion: "1" },
        },
      },
    ]);
    // Superseded evidence is no longer open Engine work: the same transaction created the shared
    // durable hold (C3), whose evidence is the complete original candidate.
    expect(await persistence.listOpen()).toEqual([]);
    expect(await holds()).toMatchObject([
      {
        hold_kind: "EPOCH_SUPERSEDED_BREACH",
        status: "PENDING_RECONCILIATION",
        source_key: `${accountId}:0`,
        evidence: {
          candidate: { accountVersion: "0", decision: { kind: "FUNDED_STATIC" } },
          supersession: { reason: "ACCOUNT_VERSION_CHANGED_BEFORE_CAPTURE", durableVersion: "1" },
        },
      },
    ]);
    expect((await durableAccount()).breaches).toBe("0");
  });

  it("claims a breach observed during RECONCILING exactly once after a crash and restart", async () => {
    await observeBreachDuringReconciliation();
    expect(await durableAccount()).toEqual({ status: "ACTIVE", version: "1", breaches: "0" });
    expect(await rows()).toMatchObject([
      {
        status: "IN_PROGRESS",
        response_snapshot: {
          accountVersion: "1",
          unavailableReason: "RUNTIME_RECONCILING",
          decision: { kind: "CHALLENGE", evidence: { brokerTradingDay: DAY } },
          quotes: [{ symbol: "EURUSD", bid: "1.079" }],
        },
      },
    ]);

    const restarted = engine();
    try {
      // The durable candidate is restored as an account fence before any admission.
      await restarted.liveRisk.load();
      expect(restarted.liveRisk.pendingBreachClaim(accountId)).toBe(true);
      expect(restarted.liveRisk.newExposureRestriction(accountId)).toBe("RISK_OBLIGATION_PENDING");
      // Startup reaches shared authority without quotes and claims first: a claim needs none.
      await restarted.runtime.start();
      expect(await durableAccount()).toEqual({
        status: "BREACH_PROCESSING",
        version: "2",
        breaches: "1",
      });
      // The market recovered; duplicate drains and ticks cannot claim the breach again.
      await restarted.emit(HEALTHY);
      await restarted.runtime.refreshReadiness();
      await Promise.all([
        restarted.liveRisk.drainObligations(),
        restarted.liveRisk.drainObligations(),
      ]);
      expect(await durableAccount()).toEqual({
        status: "BREACH_PROCESSING",
        version: "2",
        breaches: "1",
      });
      expect(
        (
          await db.client.query<{ observed_equity: string }>(
            "SELECT observed_equity::text FROM risk_breaches WHERE trading_account_id=$1",
            [accountId],
          )
        ).rows,
      ).toEqual([{ observed_equity: "97900.00000000" }]);
      expect(await rows()).toMatchObject([
        { status: "COMPLETED", result_reference_type: "RISK_BREACH" },
      ]);
      expect(restarted.liveRisk.pendingBreachClaim(accountId)).toBe(false);
      expect(restarted.runtime.hotState!.requireAccount(accountId).status).toBe(
        "BREACH_PROCESSING",
      );
    } finally {
      await restarted.runtime.stop();
    }
  });

  it("never claims a stored breach against a changed account epoch", async () => {
    await observeBreachDuringReconciliation();
    // Lifecycle versioning (as the UTC boundary performs) moves the account to a new epoch.
    await db.client.query(
      "UPDATE trading_accounts SET version=version+1,updated_at=$2 WHERE id=$1",
      [accountId, NOW],
    );

    const restarted = engine();
    try {
      await restarted.runtime.start();
      await restarted.emit(HEALTHY);
      await restarted.runtime.refreshReadiness();
      expect(await durableAccount()).toEqual({ status: "ACTIVE", version: "2", breaches: "0" });
      expect(await rows()).toMatchObject([
        {
          status: "FAILED_FINAL",
          response_snapshot: { resolution: { kind: "EPOCH_SUPERSEDED" } },
        },
      ]);
      // Evidence is retained and new exposure stays fenced pending operator review.
      expect(() => restarted.runtime.assertAccountReadyForNewExposure(accountId)).toThrow(
        expect.objectContaining({ reason: "ACCOUNT_RISK_UNAVAILABLE" }) as unknown,
      );
      await expect(
        restarted.runtime.executeAccountCommand(accountId, () => Promise.resolve("reduce")),
      ).resolves.toBe("reduce");
    } finally {
      await restarted.runtime.stop();
    }

    // The ordinary version-guarded path never claimed it; the supersession created the shared
    // durable hold, which is now the restriction every service observes.
    expect(await holds()).toMatchObject([
      { hold_kind: "EPOCH_SUPERSEDED_BREACH", status: "PENDING_RECONCILIATION" },
    ]);
    // The production composition reads that hold on restart. The epoch moved only by lifecycle
    // versioning inside the same ACTIVE challenge and rule snapshot, which the frozen claim
    // adapter re-verifies, so the deterministic late claim applies it exactly once.
    const again = engine(undefined, undefined, new PostgresAccountRiskHoldPersistence(db.client));
    try {
      await again.liveRisk.load();
      expect(again.liveRisk.newExposureRestriction(accountId)).toBe("ACCOUNT_RISK_HOLD");
      await again.runtime.start();
      expect(await durableAccount()).toEqual({
        status: "BREACH_PROCESSING",
        version: "3",
        breaches: "1",
      });
      expect(await holds()).toMatchObject([
        { status: "RESOLVED_CLAIMED", resolution_kind: "AUTOMATIC_LATE_CLAIM" },
      ]);
      await again.liveRisk.reconcileHolds();
      expect((await durableAccount()).breaches).toBe("1");
    } finally {
      await again.runtime.stop();
    }
  });

  it("keeps the hold pending for review when the epoch moved into a successor rule lifecycle", async () => {
    await observeBreachDuringReconciliation();
    // The challenge lifecycle moved on (pending review) while the account itself stayed ACTIVE:
    // only the frozen claim adapter's lifecycle check can tell, and it must refuse.
    await db.client.query(
      "UPDATE trading_accounts SET version=version+1,updated_at=$2 WHERE id=$1",
      [accountId, NOW],
    );
    await db.client.query(
      `UPDATE challenges SET status='PENDING_ADMIN_REVIEW'
        WHERE id=(SELECT p.challenge_id FROM challenge_phase_attempts a
                    JOIN challenge_phases p ON p.id=a.challenge_phase_id WHERE a.trading_account_id=$1)`,
      [accountId],
    );
    const restarted = engine(
      undefined,
      undefined,
      new PostgresAccountRiskHoldPersistence(db.client),
    );
    try {
      await restarted.runtime.start();
      await restarted.emit(HEALTHY);
      await restarted.runtime.refreshReadiness();
      expect(await durableAccount()).toEqual({ status: "ACTIVE", version: "2", breaches: "0" });
      const [hold] = await holds();
      expect(hold).toMatchObject({
        hold_kind: "EPOCH_SUPERSEDED_BREACH",
        status: "PENDING_RECONCILIATION",
      });
      expect(
        (
          await db.client.query(
            "SELECT reconciliation_attempts,last_reconciliation_code FROM account_risk_holds WHERE trading_account_id=$1",
            [accountId],
          )
        ).rows,
      ).toEqual([
        { reconciliation_attempts: 1, last_reconciliation_code: "CHALLENGE_RISK_NOT_ELIGIBLE" },
      ]);
      expect(() => restarted.runtime.assertAccountReadyForNewExposure(accountId)).toThrow(
        expect.objectContaining({ reason: "ACCOUNT_RISK_HOLD" }) as unknown,
      );
      // Risk reduction and concurrent reconciliation share the account lane safely.
      const [reduced] = await Promise.all([
        restarted.runtime.executeAccountCommand(accountId, () => Promise.resolve("reduce")),
        restarted.liveRisk.reconcileHolds(),
      ]);
      expect(reduced).toBe("reduce");
      expect(await durableAccount()).toEqual({ status: "ACTIVE", version: "2", breaches: "0" });
    } finally {
      await restarted.runtime.stop();
    }
  });

  it.each(["CLOSED", "SUSPENDED"] as const)(
    "records no breach and no obligation from a breach-decisive %s quote (PV-FINAL-P0-001)",
    async (marketState) => {
      const ready = engine();
      try {
        await ready.runtime.start();
        await ready.emit(HEALTHY);
        await ready.runtime.refreshReadiness();
        expect(ready.runtime.status()).toMatchObject({ phase: "READY", ready: true });

        await ready.emit({ bid: "1.04000", ask: "1.04010" }, marketState);
        expect(await durableAccount()).toEqual({ status: "ACTIVE", version: "1", breaches: "0" });
        expect(await rows()).toEqual([]);
        expect(ready.runtime.hotState!.requireAccount(accountId)).toMatchObject({
          status: "ACTIVE",
          riskAvailability: "UNAVAILABLE",
        });

        // The same non-executable price observed while RECONCILING records nothing either.
        const boundary = heldBoundary();
        const held = engine(boundary.recovery);
        await ready.runtime.stop();
        await held.runtime.start();
        await held.emit(HEALTHY);
        await held.runtime.refreshReadiness();
        const reconciliation = held.runtime.reconcileDailyBoundary();
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(held.runtime.status().phase).toBe("RECONCILING");
        await held.emit({ bid: "1.04000", ask: "1.04010" }, marketState);
        expect(held.liveRisk.pendingBreachClaim(accountId)).toBe(false);
        expect(await rows()).toEqual([]);
        held.runtime.beginStopping();
        boundary.control.release();
        await reconciliation.catch(() => undefined);
        await held.runtime.stop();

        // A later genuine adverse OPEN quote still breaches exactly once.
        const reopened = engine();
        try {
          await reopened.runtime.start();
          await reopened.emit(ADVERSE);
          expect(await durableAccount()).toEqual({
            status: "BREACH_PROCESSING",
            version: "2",
            breaches: "1",
          });
        } finally {
          await reopened.runtime.stop();
        }
      } finally {
        await ready.runtime.stop();
      }
    },
  );

  it("fails the tick closed on capture failure and secures the evidence before a clean stop", async () => {
    const durable = new PostgresRiskObligationPersistence(db.client);
    const authority = { lost: true };
    const obligations: RiskObligationPersistencePort = {
      capture: (value) =>
        authority.lost
          ? Promise.reject(new Error("database authority lost"))
          : durable.capture(value),
      listOpen: () => durable.listOpen(),
      resolve: (value, resolution) => durable.resolve(value, resolution),
      supersede: (value, reason, at) => durable.supersede(value, reason, at),
    };
    const boundary = heldBoundary();
    const first = engine(boundary.recovery, obligations);
    try {
      await first.runtime.start();
      await first.emit(HEALTHY);
      await first.runtime.refreshReadiness();
      const reconciliation = first.runtime.reconcileDailyBoundary();
      await new Promise<void>((resolve) => setImmediate(resolve));
      await expect(first.emit(ADVERSE)).rejects.toBeInstanceOf(RiskEvidencePersistenceError);
      // Shared authority failure: accepted-tick processing is closed, nothing is acknowledged.
      expect(first.marketData.status()).toMatchObject({
        accepting: false,
        processingHealthy: false,
        statistics: expect.objectContaining({ processingFailures: 1 }) as unknown,
      });
      expect(first.liveRisk.statistics()).toMatchObject({
        pendingBreachClaims: 1,
        unpersistedBreachClaims: 1,
      });
      expect(await rows()).toEqual([]);

      // Clean stop while ownership is held: the evidence is secured once authority returns.
      first.runtime.beginStopping();
      boundary.control.release();
      await reconciliation.catch(() => undefined);
      authority.lost = false;
      await expect(first.liveRisk.secureUnpersistedEvidence()).resolves.toEqual([]);
    } finally {
      await first.runtime.stop();
    }
    expect(await rows()).toMatchObject([
      { status: "IN_PROGRESS", response_snapshot: { accountVersion: "1" } },
    ]);

    // Restart with a favorable market claims the secured breach exactly once.
    const restarted = engine();
    try {
      await restarted.runtime.start();
      await restarted.emit(HEALTHY);
      await restarted.runtime.refreshReadiness();
      expect(await durableAccount()).toEqual({
        status: "BREACH_PROCESSING",
        version: "2",
        breaches: "1",
      });
      expect(await rows()).toMatchObject([{ status: "COMPLETED" }]);
    } finally {
      await restarted.runtime.stop();
    }
  });

  it("converges on the committed row when a capture's acknowledgement is lost, then crashes", async () => {
    const durable = new PostgresRiskObligationPersistence(db.client);
    const obligations: RiskObligationPersistencePort = {
      capture: async (value) => {
        await durable.capture(value);
        throw new Error("connection reset after commit");
      },
      listOpen: () => durable.listOpen(),
      resolve: (value, resolution) => durable.resolve(value, resolution),
      supersede: (value, reason, at) => durable.supersede(value, reason, at),
    };
    const boundary = heldBoundary();
    const first = engine(boundary.recovery, obligations);
    try {
      await first.runtime.start();
      await first.emit(HEALTHY);
      await first.runtime.refreshReadiness();
      const reconciliation = first.runtime.reconcileDailyBoundary();
      await new Promise<void>((resolve) => setImmediate(resolve));
      await expect(first.emit(ADVERSE)).rejects.toBeInstanceOf(RiskEvidencePersistenceError);
      expect(first.liveRisk.statistics().unpersistedBreachClaims).toBe(1);
      first.runtime.beginStopping();
      boundary.control.release();
      await reconciliation.catch(() => undefined);
    } finally {
      // Abrupt termination: no flush; only the committed row survives.
      await first.runtime.stop();
    }
    expect(await rows()).toMatchObject([{ status: "IN_PROGRESS" }]);

    for (let restart = 0; restart < 2; restart += 1) {
      const restarted = engine();
      try {
        await restarted.runtime.start();
        await restarted.emit(HEALTHY);
        await restarted.runtime.refreshReadiness();
      } finally {
        await restarted.runtime.stop();
      }
    }
    expect(await durableAccount()).toEqual({
      status: "BREACH_PROCESSING",
      version: "2",
      breaches: "1",
    });
    expect(await rows()).toMatchObject([
      { status: "COMPLETED", result_reference_type: "RISK_BREACH" },
    ]);
  });
});
