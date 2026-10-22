import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  AccountRiskHoldError,
  assertAccountRiskSettled,
  withTransaction,
} from "@propfirm/database";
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
import { LiveRiskService, RiskEvidencePersistenceError } from "../application/live-risk-service.js";
import type { RiskObligationPersistencePort } from "../application/ports.js";
import {
  EngineRiskContinuity,
  type RiskContinuityPersistencePort,
} from "../application/risk-continuity-service.js";
import { UtcEvaluationCalendar } from "./configured-broker-calendar.js";
import { DrizzleChallengeRiskPersistence } from "./drizzle-challenge-risk-persistence.js";
import { PostgresAccountRiskHoldPersistence } from "./postgres-account-risk-hold-persistence.js";
import { PostgresRiskContinuityPersistence } from "./postgres-risk-continuity-persistence.js";
import { PostgresRiskObligationPersistence } from "./postgres-risk-obligation-persistence.js";

const T0 = new Date("2026-10-14T12:00:00.000Z");
const DAY = "2026-10-14";
const LONG_AGO = new Date("2026-10-13T08:00:00.000Z");
// BUY 1 EURUSD from 1.10000: bid 1.07900 makes equity 97900 <= the 98000 daily floor.
const ADVERSE = { bid: "1.07900", ask: "1.07910" };
const HEALTHY = { bid: "1.10000", ask: "1.10010" };

type Exposure = "OPEN" | "CLOSED_IN_INTERVAL" | "CLOSED_LONG_AGO" | "FLAT";

describe("CTO-PV1-004 crash-safe Engine risk continuity against PostgreSQL", () => {
  let db: IsolatedTestDatabase;
  let display = 997000;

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
    await setDatabaseRiskClock(db, T0);
  });

  /** An ACTIVE one-step challenge account, created long before the tenure under test. */
  async function seedAccount(exposure: Exposure): Promise<string> {
    const userId = randomUUID();
    const productId = randomUUID();
    const orderId = randomUUID();
    const challengeId = randomUUID();
    const phaseId = randomUUID();
    const accountId = randomUUID();
    display += 1;
    const snapshot = {
      dailyLossPercent: "2.00000000",
      maxDrawdownPercent: "4.00000000",
      ruleSnapshotVersion: 1,
      dailyReferenceMode: "EOD_CLOSED_BALANCE",
    };
    await db.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,$2,$3,$3,'ACTIVE',$4,$4)",
      [userId, display, `${userId}@continuity.test`, LONG_AGO],
    );
    await db.client.query(
      "INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at) VALUES($1,1,'ONE_STEP',100000,100,'USD','ACTIVE',$2,$2)",
      [productId, LONG_AGO],
    );
    const checkoutId = await insertChallengeCheckoutFixture(db, {
      userId,
      challengeProductId: productId,
      productSnapshot: snapshot,
      unitBaseAmount: "100.00000000",
      unitFinalAmount: "100.00000000",
      createdAt: LONG_AGO,
    });
    await db.client.query(
      `INSERT INTO challenge_orders(id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,final_amount,currency,code_application_type,status,created_at,updated_at,completed_at)
       VALUES($1::uuid,$1::text,$2,$3,$4,$5::jsonb,100,100,'USD','NONE','COMPLETED',$6,$6,$6)`,
      [orderId, checkoutId, userId, productId, JSON.stringify(snapshot), LONG_AGO],
    );
    await db.client.query(
      "INSERT INTO challenges(id,user_id,challenge_order_id,challenge_type,original_account_size,product_version,current_phase_number,status,created_at,version) VALUES($1,$2,$3,'ONE_STEP',100000,1,1,'ACTIVE',$4,1)",
      [challengeId, userId, orderId, LONG_AGO],
    );
    await db.client.query(
      "INSERT INTO challenge_phases(id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at) VALUES($1,$2,1,$3::jsonb,10,'ACTIVE',$4)",
      [phaseId, challengeId, JSON.stringify(snapshot), LONG_AGO],
    );
    await db.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at,version)
       VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',100000,100000,100000,0,0,0,'ACTIVE',$3::jsonb,1,$4,$4,$4,1)`,
      [accountId, userId, JSON.stringify(snapshot), LONG_AGO],
    );
    await db.client.query(
      "INSERT INTO challenge_phase_attempts(id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,base_public_number,started_at,deadline_at,status,created_at,version) VALUES($1,$2,1,$3::uuid,$3::text,$4,$5,$6,'ACTIVE',$5,1)",
      [randomUUID(), phaseId, accountId, display, LONG_AGO, new Date("2026-11-30T00:00:00.000Z")],
    );
    await db.client.query(
      `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
       VALUES($1,$2,$3,100000,100000,100000,98000,'STARTING_BALANCE',$4,1)`,
      [randomUUID(), accountId, DAY, T0],
    );
    await db.client.query(
      "INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,current_floor,rule_percent,updated_at,version) VALUES($1,'TRAILING_BALANCE',100000,96000,4,$2,0)",
      [accountId, LONG_AGO],
    );
    if (exposure === "FLAT") return accountId;
    const positionId = randomUUID();
    const closedAt =
      exposure === "OPEN"
        ? null
        : exposure === "CLOSED_IN_INTERVAL"
          ? new Date(T0.getTime() - 10_000)
          : LONG_AGO;
    await db.client.query(
      "INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,closed_at,status,version) VALUES($1,$2,'EURUSD','BUY',1,$3,1.1,$4,$5,$6,0)",
      [
        positionId,
        accountId,
        closedAt === null ? 1 : 0,
        LONG_AGO,
        closedAt,
        closedAt === null ? "OPEN" : "CLOSED",
      ],
    );
    await db.client.query(
      "INSERT INTO trade_executions(id,trading_account_id,position_id,execution_type,symbol,side,volume,execution_price,required_margin,executed_at,created_at) VALUES($1,$2,$3,'OPEN','EURUSD','BUY',1,1.1,1000,$4,$4)",
      [randomUUID(), accountId, positionId, LONG_AGO],
    );
    return accountId;
  }

  /** Prior proven history: a predecessor tenure that ended clean long ago. */
  async function seedCleanHistory(): Promise<string> {
    const id = randomUUID();
    await db.client.query(
      `INSERT INTO engine_risk_continuity_epochs(id,engine_instance_id,status,predecessor_state,
         opened_at,evidence_complete_through,checkpointed_at,bootstrap_held_account_count)
       VALUES($1,'engine-history','OPEN','NONE_BOOTSTRAP',$2,$2,$2,0)`,
      [id, LONG_AGO],
    );
    await db.client.query(
      `UPDATE engine_risk_continuity_epochs SET status='CLOSED_CLEAN',closed_at=$2,
         clean_close_proof='{"fixture":"prior clean tenure"}'::jsonb,version=version+1 WHERE id=$1`,
      [id, LONG_AGO],
    );
    return id;
  }

  async function epochs() {
    return (
      await db.client.query<{
        id: string;
        status: string;
        predecessor_state: string;
        held_account_count: number | null;
        bootstrap_held_account_count: number | null;
        reconciled_by_epoch_id: string | null;
      }>(
        `WITH RECURSIVE chain AS (
           SELECT e.*, 0 AS position FROM engine_risk_continuity_epochs e
            WHERE e.predecessor_epoch_id IS NULL
           UNION ALL
           SELECT e.*, chain.position + 1 FROM engine_risk_continuity_epochs e
             JOIN chain ON e.predecessor_epoch_id = chain.id)
         SELECT id,status,predecessor_state,held_account_count,bootstrap_held_account_count,
                reconciled_by_epoch_id FROM chain ORDER BY position`,
        [],
      )
    ).rows;
  }

  async function holdsOf(accountId: string) {
    return (
      await db.client.query<{
        hold_kind: string;
        status: string;
        continuity_epoch_id: string | null;
        resolution_kind: string | null;
        evidence: Record<string, unknown>;
      }>(
        `SELECT hold_kind,status,continuity_epoch_id,resolution_kind,evidence FROM account_risk_holds
          WHERE trading_account_id=$1 ORDER BY created_at,id`,
        [accountId],
      )
    ).rows;
  }

  async function breaches(accountId: string): Promise<number> {
    return (
      await db.client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM risk_breaches WHERE trading_account_id=$1",
        [accountId],
      )
    ).rows[0]!.n;
  }

  async function settledRefusal(accountId: string): Promise<string> {
    return withTransaction(db.client.pool, async (tx) => {
      await tx.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [accountId]);
      await assertAccountRiskSettled(tx, accountId);
      return "SETTLED";
    }).catch((error: unknown) => {
      if (error instanceof AccountRiskHoldError) return error.code;
      throw error;
    });
  }

  /** main.ts composition: continuity tracks the whole accepted-tick path; the feed is a mock. */
  function engine(
    options: {
      readonly obligations?: RiskObligationPersistencePort;
      readonly continuity?: RiskContinuityPersistencePort;
      readonly dailyRiskRecovery?: { recover(): Promise<void> };
    } = {},
  ) {
    const clock = { now: () => new Date(T0) };
    const provider = new MockMarketDataProvider();
    const ownership = new PostgresSingleEngineOwnership(db.client);
    const diagnostics: Record<string, string>[] = [];
    const marketData: EngineMarketData = new EngineMarketData({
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
        continuity.track(() => pipeline.onAcceptedTick(accepted, capability)),
    });
    const runtime: EngineRuntime = new EngineRuntime(
      randomUUID(),
      new PostgresEngineHydrationRepository(db.client),
      ownership,
      marketData,
      clock,
      options.dailyRiskRecovery,
    );
    const challengeRisk = new DrizzleChallengeRiskPersistence(db.client);
    const liveRisk: LiveRiskService = new LiveRiskService({
      runtime,
      marketData,
      brokerCalendar: new UtcEvaluationCalendar(),
      dailyRollover: new ApplyChallengeDailyRollover(challengeRisk),
      breachClaim: new ClaimChallengeTerminalBreach(challengeRisk),
      clock,
      createId: randomUUID,
      obligations: options.obligations ?? new PostgresRiskObligationPersistence(db.client),
      holds: new PostgresAccountRiskHoldPersistence(db.client),
      onDiagnostic: () => undefined,
    });
    let authorityLost = false;
    const continuity: EngineRiskContinuity = new EngineRiskContinuity({
      persistence: options.continuity ?? new PostgresRiskContinuityPersistence(db.client),
      proof: liveRisk,
      clock,
      engineInstanceId: runtime.instanceId,
      createId: randomUUID,
      authority: () => runtime.ownsRecoveryAuthority,
      onAuthorityLost: () => {
        authorityLost = true;
        runtime.beginStopping();
      },
      onDiagnostic: (event) => diagnostics.push({ ...event }),
      checkpointMilliseconds: 60_000,
    });
    runtime.useRiskContinuity(continuity);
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
        providerTimestamp: T0.toISOString(),
        receivedTimestamp: T0.toISOString(),
        marketState: "OPEN",
      });
    /** Process death: nothing is flushed or closed; only the session lock disappears. */
    const crash = async () => {
      continuity.stopCheckpoints();
      marketData.stopAccepting();
      await marketData.stop();
      await ownership.release();
    };
    return {
      emit,
      liveRisk,
      marketData,
      runtime,
      continuity,
      crash,
      diagnostics,
      authorityLost: () => authorityLost,
    };
  }

  async function ready(e: ReturnType<typeof engine>) {
    await e.runtime.start();
    await e.emit(HEALTHY);
    await e.runtime.refreshReadiness();
    expect(e.runtime.status().phase).toBe("READY");
  }

  it("closes a proven tenure clean and holds nothing after a clean restart", async () => {
    await seedCleanHistory();
    const exposed = await seedAccount("OPEN");
    const first = engine();
    await ready(first);
    await first.emit(HEALTHY);
    await first.runtime.stop();
    expect(first.continuity.status().state).toBe("CLOSED_CLEAN");
    const second = engine();
    try {
      await ready(second);
      expect(second.continuity.status()).toMatchObject({
        state: "OPEN",
        predecessorState: "CLEAN",
        heldAccountsAtOpen: 0,
      });
      expect(await holdsOf(exposed)).toEqual([]);
      expect(second.liveRisk.newExposureRestriction(exposed)).toBeNull();
    } finally {
      await second.runtime.stop();
    }
    expect((await epochs()).map((row) => row.status)).toEqual([
      "CLOSED_CLEAN",
      "CLOSED_CLEAN",
      "CLOSED_CLEAN",
    ]);
  });

  it("holds every potentially affected account after an immediate unclean shutdown", async () => {
    await seedCleanHistory();
    const open = await seedAccount("OPEN");
    const closedInside = await seedAccount("CLOSED_IN_INTERVAL");
    const closedLongAgo = await seedAccount("CLOSED_LONG_AGO");
    const flat = await seedAccount("FLAT");
    const first = engine();
    await ready(first);
    await first.crash();
    // Zero grace: five seconds of outage is not automatically safe.
    await setDatabaseRiskClock(db, new Date(T0.getTime() + 5_000));
    expect(await settledRefusal(closedInside)).toBe("ACCOUNT_RISK_CONTINUITY_UNPROVEN");
    const second = engine();
    try {
      await ready(second);
      expect(second.continuity.status()).toMatchObject({
        predecessorState: "UNCLEAN",
        heldAccountsAtOpen: 2,
      });
      const [, contained, current] = await epochs();
      expect(contained).toMatchObject({
        status: "UNCLEAN_RECONCILED",
        held_account_count: 2,
        reconciled_by_epoch_id: current!.id,
      });
      for (const accountId of [open, closedInside]) {
        expect(await holdsOf(accountId)).toMatchObject([
          {
            hold_kind: "RISK_INTERVAL_UNCERTAIN",
            status: "PENDING_RECONCILIATION",
            continuity_epoch_id: contained!.id,
            evidence: { policy: "CTO-PV1-004_ZERO_GRACE", uncertainEpochId: contained!.id },
          },
        ]);
        expect(second.liveRisk.newExposureRestriction(accountId)).toBe("ACCOUNT_RISK_HOLD");
        expect(await settledRefusal(accountId)).toBe("ACCOUNT_RISK_HOLD_PENDING");
      }
      expect((await holdsOf(closedInside))[0]!.evidence).toMatchObject({
        membership: { openExposure: false, closedInInterval: true },
      });
      // Provably unrelated accounts keep trading.
      for (const accountId of [closedLongAgo, flat]) {
        expect(await holdsOf(accountId)).toEqual([]);
        expect(() => second.runtime.assertAccountReadyForNewExposure(accountId)).not.toThrow();
        expect(await settledRefusal(accountId)).toBe("SETTLED");
      }
      // Risk reduction remains available for a held account.
      await expect(
        second.runtime.executeAccountCommand(open, () => Promise.resolve("reduce")),
      ).resolves.toBe("reduce");
      expect(second.runtime.readiness().tradingAdmission).toBe("PARTIAL");
      expect(second.liveRisk.statistics().riskHoldAccounts).toBe(2);
    } finally {
      await second.runtime.stop();
    }
  });

  it("cannot return a risk-ready account after database loss and a crash following a complete breach (PV-FINAL-P0-002)", async () => {
    await seedCleanHistory();
    const accountId = await seedAccount("OPEN");
    const durable = new PostgresRiskObligationPersistence(db.client);
    const obligations: RiskObligationPersistencePort = {
      capture: () => Promise.reject(new Error("database authority lost")),
      listOpen: () => durable.listOpen(),
      resolve: (value, resolution) => durable.resolve(value, resolution),
      supersede: (value, reason, at) => durable.supersede(value, reason, at),
    };
    let release!: () => void;
    let recoveries = 0;
    const first = engine({
      obligations,
      dailyRiskRecovery: {
        recover: () =>
          ++recoveries === 1
            ? Promise.resolve()
            : new Promise<void>((resolve) => (release = resolve)),
      },
    });
    await ready(first);
    const reconciliation = first.runtime.reconcileDailyBoundary();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await expect(first.emit(ADVERSE)).rejects.toBeInstanceOf(RiskEvidencePersistenceError);
    expect(first.continuity.status()).toMatchObject({
      state: "UNPROVEN",
      unprovenSince: T0.toISOString(),
    });
    expect(first.liveRisk.statistics()).toMatchObject({ unpersistedBreachClaims: 1 });
    // Immediate process death: the evidence existed only in memory.
    await first.crash();
    release();
    await reconciliation.catch(() => undefined);
    expect(
      (
        await db.client.query(
          "SELECT count(*)::int AS n FROM idempotency_records WHERE scope='ENGINE_RISK_OBLIGATION'",
          [],
        )
      ).rows,
    ).toEqual([{ n: 0 }]);

    const restarted = engine();
    try {
      await ready(restarted);
      // A favorable quote after restart cannot make the account risk-ready again.
      await restarted.emit(HEALTHY);
      await restarted.runtime.refreshReadiness();
      await restarted.liveRisk.reconcileHolds();
      expect(await breaches(accountId)).toBe(0);
      expect(await holdsOf(accountId)).toMatchObject([
        { hold_kind: "RISK_INTERVAL_UNCERTAIN", status: "PENDING_RECONCILIATION" },
      ]);
      expect(() => restarted.runtime.assertAccountReadyForNewExposure(accountId)).toThrow(
        expect.objectContaining({ reason: "ACCOUNT_RISK_HOLD" }) as unknown,
      );
      expect(await settledRefusal(accountId)).toBe("ACCOUNT_RISK_HOLD_PENDING");
    } finally {
      await restarted.runtime.stop();
    }
    // A second clean restart neither clears nor duplicates it.
    const again = engine();
    try {
      await ready(again);
      expect(await holdsOf(accountId)).toHaveLength(1);
      expect(again.liveRisk.newExposureRestriction(accountId)).toBe("ACCOUNT_RISK_HOLD");
    } finally {
      await again.runtime.stop();
    }
  });

  it("never closes a tenure clean after a failed observation, even when evidence is later secured", async () => {
    await seedCleanHistory();
    const accountId = await seedAccount("OPEN");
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
    let release!: () => void;
    let recoveries = 0;
    const first = engine({
      obligations,
      dailyRiskRecovery: {
        recover: () =>
          ++recoveries === 1
            ? Promise.resolve()
            : new Promise<void>((resolve) => (release = resolve)),
      },
    });
    await ready(first);
    const reconciliation = first.runtime.reconcileDailyBoundary();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await expect(first.emit(ADVERSE)).rejects.toBeInstanceOf(RiskEvidencePersistenceError);
    first.runtime.beginStopping();
    release();
    await reconciliation.catch(() => undefined);
    authority.lost = false;
    await expect(first.liveRisk.secureUnpersistedEvidence()).resolves.toEqual([]);
    await first.runtime.stop();
    // Reaching STOPPED is not proof: the failed observation keeps the tenure open.
    expect(first.continuity.status().state).toBe("LEFT_OPEN");
    expect((await epochs()).map((row) => row.status)).toEqual(["CLOSED_CLEAN", "OPEN"]);

    const restarted = engine();
    try {
      await ready(restarted);
      // The secured breach is claimed exactly once; the continuity hold it made moot resolves.
      expect(await breaches(accountId)).toBe(1);
      expect(await holdsOf(accountId)).toMatchObject([
        { status: "RESOLVED_CLAIMED", resolution_kind: "AUTOMATIC_EXISTING_BREACH" },
      ]);
      await restarted.liveRisk.reconcileHolds();
      expect(await breaches(accountId)).toBe(1);
    } finally {
      await restarted.runtime.stop();
    }
  });

  it("keeps every hold across repeated unclean restarts without duplicating them", async () => {
    await seedCleanHistory();
    const accountId = await seedAccount("OPEN");
    const first = engine();
    await ready(first);
    await first.crash();
    const second = engine();
    await ready(second);
    await second.crash();
    const third = engine();
    try {
      await ready(third);
      const rows = await epochs();
      expect(rows.map((row) => row.status)).toEqual([
        "CLOSED_CLEAN",
        "UNCLEAN_RECONCILED",
        "UNCLEAN_RECONCILED",
        "OPEN",
      ]);
      expect(rows[1]!.reconciled_by_epoch_id).toBe(rows[2]!.id);
      expect(rows[2]!.reconciled_by_epoch_id).toBe(rows[3]!.id);
      const holds = await holdsOf(accountId);
      expect(holds.map((hold) => `${hold.continuity_epoch_id}:${hold.status}`).sort()).toEqual(
        [`${rows[1]!.id}:PENDING_RECONCILIATION`, `${rows[2]!.id}:PENDING_RECONCILIATION`].sort(),
      );
      expect(third.liveRisk.newExposureRestriction(accountId)).toBe("ACCOUNT_RISK_HOLD");
    } finally {
      await third.runtime.stop();
    }
  });

  it("refuses checkpoints and a clean close from a stale owner whose tenure was contained", async () => {
    await seedCleanHistory();
    await seedAccount("OPEN");
    const stale = engine();
    await ready(stale);
    // The stale owner's session lock vanished; its process lives on.
    await stale.crash();
    const successor = engine();
    try {
      await ready(successor);
      await stale.continuity.checkpoint();
      expect(stale.continuity.status().state).toBe("LOST");
      expect(stale.authorityLost()).toBe(true);
      await stale.continuity.close();
      const rows = await epochs();
      expect(rows.map((row) => row.status)).toEqual(["CLOSED_CLEAN", "UNCLEAN_RECONCILED", "OPEN"]);
      expect(successor.continuity.epochId).toBe(rows[2]!.id);
      expect(stale.continuity.epochId).toBe(rows[1]!.id);
    } finally {
      await successor.runtime.stop();
    }
  });

  it("holds every ever-exposed account when no continuity history exists", async () => {
    const open = await seedAccount("OPEN");
    const closedLongAgo = await seedAccount("CLOSED_LONG_AGO");
    const flat = await seedAccount("FLAT");
    const first = engine();
    try {
      await ready(first);
      expect(first.continuity.status()).toMatchObject({
        predecessorState: "NONE_BOOTSTRAP",
        heldAccountsAtOpen: 2,
      });
      expect(await epochs()).toMatchObject([
        { status: "OPEN", predecessor_state: "NONE_BOOTSTRAP", bootstrap_held_account_count: 2 },
      ]);
      for (const accountId of [open, closedLongAgo])
        expect(await holdsOf(accountId)).toMatchObject([
          { hold_kind: "RISK_INTERVAL_UNCERTAIN", evidence: { bootstrap: true } },
        ]);
      expect(await holdsOf(flat)).toEqual([]);
    } finally {
      await first.runtime.stop();
    }
  });

  it("fails startup closed, before any market data, when continuity cannot be established", async () => {
    await seedCleanHistory();
    await seedAccount("OPEN");
    const failing = engine({
      continuity: {
        open: () => Promise.reject(new Error("continuity unavailable")),
        checkpoint: () => Promise.resolve(true),
        closeClean: () => Promise.resolve(true),
      },
    });
    await expect(failing.runtime.start()).rejects.toThrow("continuity unavailable");
    expect(failing.runtime.status()).toMatchObject({ phase: "FAILED", ready: false });
    expect(failing.marketData.status()).toMatchObject({ accepting: false });
    // Ownership was released: a healthy successor starts, and nothing was held or opened.
    const successor = engine();
    try {
      await ready(successor);
      expect(successor.continuity.status().predecessorState).toBe("CLEAN");
    } finally {
      await successor.runtime.stop();
    }
  });

  it("fails startup closed when the continuity history is inconsistent", async () => {
    const id = randomUUID();
    await db.client.query(
      `INSERT INTO engine_risk_continuity_epochs(id,engine_instance_id,status,predecessor_state,
         opened_at,evidence_complete_through,checkpointed_at,bootstrap_held_account_count)
       VALUES($1,'engine-history','OPEN','NONE_BOOTSTRAP',$2,$2,$2,0)`,
      [id, LONG_AGO],
    );
    // Contained by itself: no newer tenure exists to have contained it.
    await db.client.query(
      `UPDATE engine_risk_continuity_epochs SET status='UNCLEAN_RECONCILED',reconciled_by_epoch_id=id,
         reconciled_at=$2,uncertain_from=evidence_complete_through,uncertain_until=$2,
         containment_scope='EXPOSED_ACCOUNTS',held_account_count=0,version=version+1 WHERE id=$1`,
      [id, LONG_AGO],
    );
    const first = engine();
    await expect(first.runtime.start()).rejects.toThrow(
      "ENGINE_RISK_CONTINUITY_HISTORY_INCONSISTENT",
    );
    expect(first.runtime.status().phase).toBe("FAILED");
    expect(await epochs()).toHaveLength(1);
  });
});
